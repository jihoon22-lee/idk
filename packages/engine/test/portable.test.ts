import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { strToU8, zipSync } from 'fflate'
import type { Artifact, Job, Workspace } from '@idk/contracts'
import {
  answerPair,
  confirmCandidate,
  createRound,
  defaultSettings,
  editVersion,
  empty,
  mark,
  newReview,
  pin,
  recordReview,
} from '../src/index.ts'
import {
  readProjectBundle,
  readProjectFile,
  writeProjectBundle,
  writeProjectFile,
  fileLimit,
} from '../src/portable.ts'

const content: Artifact = {
  title: 'A',
  summary: '요약',
  markdown: '## 비교',
  sources: [{ url: 'https://example.com', title: '첫 자료' }],
  files: { 'index.html': '<p>hello</p>' },
  parts: [],
  table: { columns: ['선택', '비용'], rows: [['A', '4']], weights: [2] },
}
function fixture() {
  const { round, state } = createRound(
    empty({
      ...defaultSettings(),
      route: { provider: 'compatible', via: 'server', model: 'DO_NOT_SEND_MODEL' },
    }),
    { action: 'new', format: 'document', text: '어떤 결과가 좋을까?', jobs: [] },
  )
  const [a, b, c] = round.candidates
  let s: Workspace = mark(state, b.id, { content: { ...content, title: 'B' } })
  s = mark(s, c.id, { content: { ...content, title: 'C' }, buildTicket: 'DO_NOT_SEND_BUILD' })
  s = pin(s, { label: '제목', value: '고정한 부분', candidateId: b.id })
  s = recordReview(s, round, answerPair(newReview([a.id, b.id, c.id]), 'both', '내 비교 메모'))
  s = confirmCandidate(s, b, b.content ?? content, '확정한 이유')
  s = {
    ...s,
    context: ['DO_NOT_SEND_PREFERENCE'],
    settings: { ...s.settings, source: { kind: 'local', ref: 'DO_NOT_SEND_ROOT' }, autoPersonalize: true },
    hypothesis: 'DO_NOT_SEND_GUESS',
    draft: 'DO_NOT_SEND_DRAFT',
    rounds: s.rounds.map((r) => ({
      ...r,
      urls: ['https://example.com/DO_NOT_SEND_URL'],
      chat: [
        {
          question: 'DO_NOT_SEND_CHAT',
          at: new Date().toISOString(),
          parents: [],
          ticket: 'DO_NOT_SEND_TICKET',
        },
      ],
    })),
  }
  return { project: { title: '이동하는 결과', state: s }, results: new Map([[a.ticket!, content]]), b }
}
test('project exchange preserves evidence and relationships but never runnable permissions, settings or jobs', () => {
  const { project, results, b } = fixture()
  const newer = editVersion(project.state, b, { ...content, title: '수정본' })
  const body = writeProjectFile({ ...project, state: newer }, 'all', results)
  assert.equal(JSON.parse(body).version, 1)
  assert.ok(!body.includes('DO_NOT_SEND'))
  assert.ok(!body.includes('ticket'))
  const { state } = readProjectFile(body)
  assert.equal(state.rounds.length, 2)
  assert.deepEqual(state.rounds[1].parents, [b.id])
  assert.deepEqual(state.rounds[0].candidates[0].content, content)
  assert.equal(state.rounds[0].pairReview!.answers[0].note, '내 비교 메모')
  assert.ok(state.decisions[0].includes('확정한 이유'))
  assert.equal(state.pins[0].value, '고정한 부분')
  assert.deepEqual(state.settings, defaultSettings())
  assert.deepEqual(state.context, [])
  assert.ok(!state.unconfirmed)
  const current = readProjectFile(writeProjectFile({ ...project, state: newer }, 'current'))
  assert.equal(current.state.rounds.length, 1)
  assert.deepEqual(current.state.rounds[0].parents, [])
  assert.equal(current.state.pins[0].candidateId, undefined)
  assert.equal(current.state.pins[0].value, '고정한 부분')
  const single = readProjectFile(writeProjectFile(project, 'all', results))
  assert.deepEqual(single.state.completed, project.state.completed)
  assert.deepEqual(single.state.selection, [b.id])
})
test('import validates bounds, version, graph, tables and citation data before creating a workspace', () => {
  const { project, results } = fixture()
  const original = writeProjectFile(project, 'all', results)
  for (const body of ['{}', 'broken', ' '.repeat(fileLimit + 1), '{"version":1,"kind":"idk.project"}'])
    assert.throws(() => readProjectFile(body))
  const base = JSON.parse(original)
  const round = base.rounds[0],
    candidate = round.candidates[0]
  const seen = [...round.pairReview.ids]
  for (const replacement of [
    { ...base, version: 3 },
    { ...base, settings: { route: 'other' } },
    { ...base, rounds: [round, round] },
    { ...base, rounds: [{ ...round, parents: [candidate.id] }] },
    { ...base, rounds: [{ ...round, pairReview: { ids: [seen[0], seen[0]], answers: [] } }] },
    { ...base, rounds: [{ ...round, candidates: [candidate, candidate] }] },
    { ...base, rounds: [{ ...round, candidates: [{ ...candidate, buildTicket: 'old' }] }] },
    { ...base, selection: [crypto.randomUUID()] },
  ])
    assert.throws(() => readProjectFile(JSON.stringify(replacement)))
  for (const patch of [
    { sources: [{ url: 'file:///local', title: 'a' }] },
    { files: { '../path': 'x' } },
    { files: { '/path': 'x' } },
    { files: { 'a/b': 'x\0' } },
    { table: { columns: ['A', 'B'], rows: [['short']] } },
  ]) {
    const copy = JSON.parse(original)
    Object.assign(copy.rounds[0].candidates[0].content, patch)
    assert.throws(() => readProjectFile(JSON.stringify(copy)))
  }
})
test('empty or unavailable results do not become fabricated successes', () => {
  assert.throws(() => writeProjectFile({ state: empty(), title: 'empty' }, 'all'))
  const { project } = fixture()
  const { state } = readProjectFile(writeProjectFile(project, 'all'))
  const missing = state.rounds[0].candidates[0]
  assert.equal(missing.content, undefined)
  assert.ok(!missing.ticket)
  assert.ok(missing.submitError)
  assert.ok(!state.rounds[0].pairReview)
})

test('the shipped idk study restores its decisions, both ancestors and local-only previews', async () => {
  const text = await readFile(new URL('../../../examples/idk-home.idk.json', import.meta.url), 'utf8')
  const project = readProjectFile(text)
  const { rounds, active, pins } = project.state
  assert.equal(rounds.length, 5)
  assert.equal(rounds.flatMap((r) => r.candidates).length, 7)
  assert.equal(rounds[0].candidates.filter((c) => c.rejected).length, 1)
  assert.deepEqual(new Set(rounds[1].parents), new Set(rounds[0].candidates.slice(0, 2).map((c) => c.id)))
  assert.equal(rounds[1].action, 'mix')
  assert.equal(rounds[3].action, 'implement')
  assert.ok(rounds[3].decisions.length >= 2)
  assert.equal(rounds[4].id, active)
  assert.ok(pins[0].element?.html.includes('어떤 경험'))
  assert.ok(rounds[4].candidates[0].content?.files['index.html']?.includes('편하게 한 줄'))
  assert.doesNotMatch(
    text,
    /\/home\/|\/tmp\/|127\.0\.0\.1|@example\.test|"(buildTicket|uploads|projectFiles|settings|sourceConsent|ticket)":/,
  )
  assert.deepEqual(readProjectFile(writeProjectFile(project, 'all')), project)
})

test('export succeeds without crashing when a selected candidate is missing content from results', () => {
  const { project } = fixture()
  const round = project.state.rounds[0]
  const [a, b] = round.candidates
  // Select candidate `a`, whose content lives only in `results` (not inline), while `b` has inline content.
  const selectedMissing = confirmCandidate(project.state, a, content, '결과 없는 후보 선택')
  const body = writeProjectFile({ title: project.title, state: selectedMissing }, 'all', new Map())
  const restored = readProjectFile(body)
  const importedA = restored.state.rounds[0].candidates.find((c) => c.id === a.id)!
  const importedB = restored.state.rounds[0].candidates.find((c) => c.id === b.id)!
  assert.equal(importedA.content, undefined)
  assert.equal(importedA.selected, undefined)
  assert.equal(importedA.decision, undefined)
  assert.ok(importedA.submitError)
  assert.equal(importedB.content?.title, 'B')
  assert.equal(restored.state.completed, undefined)
  assert.deepEqual(restored.state.selection, [])
})

test('import enforces unified safePathSchema, tableSchema and citationSchema strict checks', () => {
  const { project, results } = fixture()
  const original = writeProjectFile(project, 'all', results)
  for (const patch of [
    { files: { 'C:/windows/path.ts': 'x' } },
    { sources: [{ url: 'https://user:pass@example.com', title: 'cred' }] },
    { sources: [{ url: 'https://example.com', title: 'ok', extra: 1 }] },
    { table: { columns: ['A', 'B'], rows: [] } },
    { table: { columns: ['A', 'B'], rows: [['1', '2']], extra: true } },
  ]) {
    const copy = JSON.parse(original)
    Object.assign(copy.rounds[0].candidates[0].content, patch)
    assert.throws(() => readProjectFile(JSON.stringify(copy)))
  }
})

test('v2 portable bundle deduplicates data:image assets, reserves existing tokens, and compresses cleanly', () => {
  const bigImg = 'data:image/png;base64,' + 'ABCD1234'.repeat(500)
  const expectedKey = 'idk-asset:' + createHash('sha256').update(bigImg).digest('hex').slice(0, 24)
  const shortImg = 'data:image/png;base64,iVBORw0KGgo='
  const { project, results } = fixture()
  const [, b, c] = project.state.rounds[0].candidates
  let s = project.state
  // Put pre-existing matching token in user text to verify zero collision
  const richContent: Artifact = {
    ...content,
    title: '미디어 포함',
    summary: `미리보기 ${bigImg}`,
    markdown: `기존 토큰 보존: ${expectedKey}\n![img](${bigImg})\n![small](${shortImg})`,
    files: { 'index.html': `<img src="${bigImg}">` },
    parts: [{ label: '배너', value: bigImg }],
    media: [{ src: bigImg, alt: '생성 이미지' }],
    slides: [{ id: 'sl-1', title: '표지', body: '내용', visual: bigImg }],
  }
  s = mark(s, b.id, { content: richContent })
  s = mark(s, c.id, { content: { ...content, title: 'C', markdown: `같은 이미지 ${bigImg}` } })
  s = pin(s, {
    label: '화면 요소',
    value: 'img',
    element: { selector: 'img', html: `<img src="${bigImg}">`, file: 'index.html' },
  })
  // Attach synthetic build job for evidence test (with secrets/paths/emails in decision/detail)
  s = {
    ...s,
    decisions: ['유지 결정 · user@example.com · /home/alice/secret · sk-secretkey1234567890'],
  }
  const buildJob: Job = {
    id: crypto.randomUUID(),
    projectId: crypto.randomUUID(),
    status: 'succeeded',
    payload: { ticket: 'DO_NOT_SEND_BUILD', kind: 'build' },
    result: {
      build: {
        buildId: crypto.randomUUID(),
        checks: [
          { name: 'build', status: 'passed', detail: '/home/alice/private-log' },
          { name: 'test', status: 'failed', detail: 'SECRET_TOKEN' },
        ],
        diff: '',
        changedPaths: [],
        canApply: false,
        location: 'local',
      },
    },
    logs: ['DO_NOT_SEND_LOG'],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    cancelRequested: false,
  }

  const v2Text = writeProjectFile({ title: project.title, state: s }, 'all', results, {
    version: 2,
    includeEvidence: true,
    jobs: [buildJob],
  })
  const parsed = JSON.parse(v2Text)
  assert.equal(parsed.version, 2)
  assert.equal(Object.keys(parsed.assets).length, 1)
  // Collision avoided because expectedKey existed in user text!
  assert.equal(Object.keys(parsed.assets)[0], `${expectedKey}-1`)
  assert.equal(parsed.assets[`${expectedKey}-1`], bigImg)
  assert.ok(v2Text.includes(shortImg))
  // Evidence present and strictly stripped of secrets, paths, emails, tickets, details
  assert.equal(parsed.evidence.timeline.length, 1)
  assert.equal(parsed.evidence.checksSummary.length, 1)
  assert.equal(parsed.evidence.checksSummary[0].candidateId, c.id)
  assert.equal(parsed.evidence.checksSummary[0].passed, 1)
  assert.equal(parsed.evidence.checksSummary[0].failed, 1)
  const evidenceJson = JSON.stringify(parsed.evidence)
  assert.doesNotMatch(
    evidenceJson,
    /DO_NOT_SEND|user@example\.com|\/home\/alice|sk-secretkey|SECRET_TOKEN|detail|ticket/,
  )

  // Round-trip restores exact image URIs AND preserves literal pre-existing token!
  const restored = readProjectFile(v2Text)
  const restoredB = restored.state.rounds[0].candidates.find((x) => x.id === b.id)!.content!
  assert.equal(restoredB.markdown, richContent.markdown)
  assert.equal(restoredB.summary, richContent.summary)
  assert.equal(restoredB.files['index.html'], richContent.files['index.html'])
  assert.equal(restoredB.media?.[0].src, bigImg)
  assert.equal(restoredB.slides?.[0].visual, bigImg)
  assert.equal(restoredB.parts[0].value, bigImg)
  assert.equal(restored.state.pins.at(-1)?.element?.html, `<img src="${bigImg}">`)

  // Compressed ZIP bundle round-trip
  const bundle = writeProjectBundle({ title: project.title, state: s }, 'all', results, {
    compressed: true,
    includeEvidence: true,
    jobs: [buildJob],
  })
  assert.equal(bundle.filename, '이동하는 결과.idk.zip')
  assert.equal(bundle.mime, 'application/zip')
  assert.deepEqual([...bundle.bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04])
  assert.equal(bundle.stats.dedupedAssets, 1)
  assert.ok(bundle.stats.finalBytes < bundle.stats.rawBytes)

  const fromZip = readProjectBundle(bundle.bytes)
  assert.deepEqual(fromZip, restored)
  assert.ok(fromZip.evidence)
  assert.equal(fromZip.evidence.checksSummary.length, 1)

  // Uncompressed JSON Uint8Array and string bundle round-trip
  const plainBundle = writeProjectBundle({ title: project.title, state: s }, 'all', results, {
    compressed: false,
    version: 2,
  })
  assert.equal(plainBundle.filename, '이동하는 결과.idk.json')
  assert.equal(plainBundle.mime, 'application/json')
  assert.deepEqual(readProjectBundle(plainBundle.bytes), { title: restored.title, state: restored.state })
  assert.deepEqual(readProjectBundle(v2Text), restored)
})

test('v2 import blocks unsafe asset URIs, expansion bombs, and zip bombs', () => {
  const { project, results } = fixture()
  const v2 = JSON.parse(writeProjectFile(project, 'all', results, { version: 2 }))
  const key = 'idk-asset:' + 'a'.repeat(24)

  // Unsafe non-image data URI rejected
  assert.throws(() =>
    readProjectFile(
      JSON.stringify({
        ...v2,
        assets: { [key]: 'data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=' },
      }),
    ),
  )

  // Expansion bomb rejected before exceeding fileLimit
  const oneMbImg = 'data:image/png;base64,' + 'A'.repeat(1_000_000)
  const bomb = structuredClone(v2)
  bomb.assets = { [key]: oneMbImg }
  bomb.rounds[0].candidates[0].content.files = Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [`f${i}.html`, key]),
  )
  assert.throws(() => readProjectFile(JSON.stringify(bomb)), /6MB/)

  // Zip bomb rejected by readProjectBundle
  const hugeJson = strToU8('{"pad":"' + 'a'.repeat(fileLimit + 1000) + '"}')
  const zipBomb = zipSync({ 'project.json': hugeJson }, { level: 9 })
  assert.ok(zipBomb.byteLength < 100_000)
  assert.throws(() => readProjectBundle(zipBomb), /6MB/)

  // Zip without project.json rejected
  const wrongZip = zipSync({ 'other.txt': strToU8('hello') })
  assert.throws(() => readProjectBundle(wrongZip), /project\.json/)

  // Overlapping STORED ZIP bomb with spoofed originalSize=0 rejected by readProjectBundle
  const payload = new Uint8Array(256 * 1024).fill(0x20)
  const name = strToU8('project.json')
  const lfh = new Uint8Array(30 + name.length)
  const lv = new DataView(lfh.buffer)
  lv.setUint32(0, 0x04034b50, true)
  lv.setUint16(4, 20, true)
  lv.setUint16(8, 0, true)
  lv.setUint32(18, payload.length, true)
  lv.setUint32(22, 0, true)
  lv.setUint16(26, name.length, true)
  lfh.set(name, 30)
  const cdOff = lfh.length + payload.length
  const cdh = new Uint8Array(46 + name.length)
  const cv = new DataView(cdh.buffer)
  cv.setUint32(0, 0x02014b50, true)
  cv.setUint16(4, 20, true)
  cv.setUint16(6, 20, true)
  cv.setUint16(10, 0, true)
  cv.setUint32(20, payload.length, true)
  cv.setUint32(24, 0, true)
  cv.setUint16(28, name.length, true)
  cv.setUint32(42, 0, true)
  cdh.set(name, 46)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, 1, true)
  ev.setUint16(10, 1, true)
  ev.setUint32(12, cdh.length, true)
  ev.setUint32(16, cdOff, true)
  const spoofed = new Uint8Array(cdOff + cdh.length + eocd.length)
  spoofed.set(lfh, 0)
  spoofed.set(payload, lfh.length)
  spoofed.set(cdh, cdOff)
  spoofed.set(eocd, cdOff + cdh.length)
  assert.throws(() => readProjectBundle(spoofed))
})

test('portable v2 supports extended 16-candidate pairReview with up to 120 answers', () => {
  const base = empty({
    ...defaultSettings(),
    route: { provider: 'compatible', via: 'server', model: 'fixture' },
  })
  const first = createRound(base, { action: 'new', format: 'document', text: 'round 1', jobs: [] })
  let s = first.state
  const ids: string[] = []
  for (const c of first.round.candidates) {
    s = mark(s, c.id, { content })
    ids.push(c.id)
  }
  // Create 2 more rounds to reach 9 candidates total across rounds
  for (let r = 0; r < 2; r++) {
    const next = createRound(s, { action: 'other', format: 'document', text: `round ${r + 2}`, jobs: [] })
    s = next.state
    for (const c of next.round.candidates) {
      s = mark(s, c.id, { content })
      ids.push(c.id)
    }
  }
  assert.equal(ids.length, 9)
  let review = newReview(ids, { criteria: ['품질'] })
  for (let i = 0; i < 16; i++) review = answerPair(review, 'left', `note-${i}`, { criterion: '품질' })
  s = recordReview(s, s.rounds.at(-1)!, review)

  const bundle = writeProjectBundle({ title: '대규모 토너먼트', state: s }, 'all', new Map(), {
    compressed: true,
  })
  const restored = readProjectBundle(bundle.bytes)
  assert.equal(restored.state.rounds.at(-1)!.pairReview?.ids.length, 9)
  assert.equal(restored.state.rounds.at(-1)!.pairReview?.answers.length, 16)
})
