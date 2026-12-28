import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import type { Artifact, Workspace } from '@idk/contracts'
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
import { readProjectFile, writeProjectFile, fileLimit } from '../src/portable.ts'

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
    { ...base, version: 2 },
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
