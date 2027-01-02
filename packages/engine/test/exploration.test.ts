import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { deflateSync, gzipSync } from 'node:zlib'
import { strToU8, zipSync } from 'fflate'
import type { Artifact, Format, Route, Settings, Workspace } from '@idk/contracts'
import { actions, formats, jobSchema } from '@idk/contracts'
import {
  DEFAULT_IMAGE_TOKENS,
  activeRound,
  byId,
  confirmCandidate,
  createRound,
  defaultSettings,
  directions,
  editVersion,
  empty,
  estimateImageTokens,
  estimateTextTokens,
  estimateTokens,
  handoff,
  mark,
  now,
  patchWorkspace,
  pendingImpact,
  pin,
  reject,
  runFor,
  setFocus,
  suggestFormat,
  uid,
} from '../src/index.ts'
import type { Job } from '@idk/contracts'
import {
  artifactJsonSchema,
  createPrompt,
  extractLargestJsonObject,
  formatFullPrompt,
  parseArtifact,
  readOutput,
  repeatedDirection,
} from '../src/prompt.ts'
import {
  articleText,
  decodeResponseBytes,
  decompressBounded,
  detectCharset,
  readAttachment,
} from '../src/material.ts'
import { decodeXmlEntities, parseDocx, parsePptx } from '../src/parsers/office.ts'
import { parseCsv, parseOds, parseXlsx } from '../src/parsers/spreadsheet.ts'
import { createRuntime } from '../src/node.ts'

const route: Route = { provider: 'compatible', model: 'local-fixture', via: 'server' }
const settings: Settings = { ...defaultSettings(), route }
const material = { sources: [], documents: [], projectFiles: {} }
function candidate(name: string): Artifact {
  return {
    title: name,
    summary: name + ' 요약',
    markdown: '문서 ' + name,
    parts: [],
    files: { 'index.html': '<div>' + name + '</div>' },
    sources: [],
  }
}
function first() {
  const { state, round } = createRound(empty(settings), {
    action: 'new',
    text: 'PAST_GOAL',
    format: 'prototype',
    jobs: [],
  })
  return round.candidates.reduce(
    (s, c, i) => mark(s, c.id, { content: candidate('PAST_CANDIDATE_' + i) }),
    state,
  )
}
function setup() {
  let s = first()
  const [a, b, c] = activeRound(s)!.candidates
  s = pin(s, { label: '요구사항', value: 'KEEP_ME', candidateId: a.id })
  s = pin(s, { label: '제목', value: 'PAST_TITLE', candidateId: b.id })
  s = reject(s, c.id, [], 'PAST_EXCLUSION')
  s = confirmCandidate(s, b, b.content!, 'PAST_DECISION')
  s = patchWorkspace(s, {
    context: ['PAST_PERSONAL'],
    draft: 'PAST_NOTE',
    hypothesis: 'PAST_GUESS',
    settings: { ...settings, source: { kind: 'local', ref: 'PAST_ROOT' }, autoPersonalize: true },
    sourceContext: {
      source: { kind: 'local', ref: 'PAST_ROOT' },
      digest: 'PAST_DIGEST',
      paths: ['PAST_FILE'],
    },
  })
  return { s, a, b, c }
}
test('a plan proposes the requested format and distinct roles, viewpoints, and model routes', () => {
  const requests: Record<Format, string> = {
    idea: '첫 생각',
    document: '공지 글',
    prototype: '포트폴리오 화면',
    decision: '대안 비교',
    data: '차트',
    plan: '제품 명세',
    code: '새 함수 구현',
    research: '출처 조사',
    image: '포스터 이미지 생성',
    diagram: '시스템 흐름도 다이어그램',
    slide: '투자 발표 슬라이드',
    app: '선언적 앱 A2UI 위젯',
  }
  for (const k of Object.keys(formats) as Format[]) {
    assert.equal(suggestFormat(requests[k]), k)
    assert.equal(new Set(directions(settings, k).map((d) => d.angle)).size, 3)
  }
  const team = directions(
    { ...settings, strategy: 'team', count: 4, roles: { reviewer: { ...route, model: 'review' } } },
    'idea',
  )
  assert.deepEqual(
    team.map((d) => d.role),
    ['planner', 'designer', 'developer', 'reviewer'],
  )
  assert.equal(team[3].route?.model, 'review')
  assert.equal(directions({ ...settings, strategy: 'single' }, 'idea').length, 1)
  assert.match(directions({ ...settings, strategy: 'opposing' }, 'idea')[1].angle, /반론/)
  assert.equal(
    directions({ ...settings, strategy: 'models', alternatives: [{ ...route, model: 'b' }] }, 'data')[1].route
      ?.model,
    'b',
  )
  assert.notEqual(
    directions({ ...settings, strategy: 'converge' }, 'idea')[0].angle,
    directions(settings, 'idea')[0].angle,
  )
})
for (const action of ['reset', 'keep', 'rethink'] as const) {
  test(actions[action] + ' retains only explicitly designated context and preserves old versions', () => {
    const { s, b } = setup()
    const snapshot = JSON.stringify(s)
    const fresh = createRound(s, {
      action,
      format: 'document',
      text: 'WRITE_NEW',
      jobs: [],
      preferences: ['PAST_PREFERENCE'],
      keepIds: action === 'keep' ? [s.pins[0].id] : [],
      sourceConsent: true,
      uploads: [{ id: 'PAST_IMAGE', name: 'old.png', size: 4, mimeType: 'image/png' }],
      urls: ['https://example.org/PAST_URL'],
    })
    assert.equal(JSON.stringify(s), snapshot)
    assert.deepEqual(fresh.state.selection, [])
    assert.equal(fresh.state.hypothesis, undefined)
    assert.equal(fresh.state.completed, undefined)
    assert.equal(fresh.state.settings.source, undefined)
    assert.equal(fresh.state.settings.autoPersonalize, false)
    assert.equal(fresh.state.sourceContext, undefined)
    assert.equal(fresh.state.rounds.length, 2)
    for (const raw of fresh.payloads) {
      const p = jobSchema.parse(raw)
      assert.equal(p.kind, 'generate')
      assert.ok(!JSON.stringify(p).includes('PAST_'))
      const built = createPrompt(raw, material)
      const full = formatFullPrompt(built)
      assert.doesNotMatch(full, /PAST_/)
      assert.equal(full.includes('KEEP_ME'), action === 'keep')
      assert.match(full, /WRITE_NEW/)
    }
    const old = setFocus(fresh.state, s.active)
    assert.equal(old.pins.length, 2)
    assert.equal(old.decisions.length, 1)
    assert.equal(byId(old, b.id)?.selected, true)
    // A second turn must not rehydrate memories that were discarded two turns ago.
    const next = createRound(fresh.state, {
      action: 'refine',
      text: '개선',
      format: 'document',
      jobs: [],
      preferences: ['PAST_PREFERENCE'],
    })
    assert.doesNotMatch(JSON.stringify(next.payloads), /PAST_/)
  })
}
test('other direction never includes refused content as an example or a hypothesis as a decision', () => {
  const { s, a, b, c } = setup()
  const dropped = reject(reject(s, a.id, []), b.id, [])
  assert.equal(dropped.decisions.length, 0)
  assert.deepEqual(dropped.selection, [])
  assert.equal(dropped.completed, undefined)
  const other = createRound(dropped, { action: 'other', text: '다른 거', jobs: [], format: 'prototype' })
  for (const g of other.payloads) {
    assert.deepEqual(g.parents, [])
    assert.equal(g.projectFiles, undefined)
    assert.equal(g.decisions.length, 0)
    for (const old of [a, b, c]) {
      assert.ok(g.excluded.some((v) => v.includes(old.content!.title)))
      assert.ok(repeatedDirection(g, old.content!))
    }
    assert.equal(repeatedDirection(g, candidate('다른 방향')), false)
    const full = formatFullPrompt(createPrompt(g, material))
    assert.doesNotMatch(full, /PAST_GUESS|PAST_DECISION|PAST_ROOT|PAST_FILE|<div>/)
  }
})
test('only explicitly approved source scopes reach the model, independent of project selection', () => {
  const { s, b } = setup()
  const args = {
    action: 'implement' as const,
    format: 'code' as const,
    text: '코드 작성',
    jobs: [],
    parentIds: [b.id],
  }
  const no = createRound(s, args)
  assert.equal(no.payloads[0].projectFiles, undefined)
  assert.equal(no.payloads[0].sourceConsent, false)
  assert.ok(no.state.sourceContext)
  const yes = createRound(s, { ...args, sourceConsent: true })
  assert.deepEqual(yes.payloads[0].projectFiles?.paths, ['PAST_FILE'])
  assert.equal(yes.payloads[0].sourceConsent, true)
})
test('mix uses selected candidates and visible pinned parts, keeps table values and supports branches', () => {
  const { s, a, b, c } = setup()
  const simple = { ...s, selection: [a.id], pins: [] }
  const args = { action: 'mix' as const, format: 'document' as const, jobs: [], text: '좋은 점을 합쳐줘' }
  assert.throws(() => createRound(simple, args), /두 개/)
  assert.throws(() => createRound(simple, { ...args, action: 'branch', parentIds: [c.id] }), /후보/)
  const withTable = mark(s, a.id, {
    content: { ...a.content!, table: { columns: ['기준', '점수'], rows: [['X', '3']], weights: [2] } },
  })
  const mix = createRound({ ...withTable, selection: [a.id, b.id, b.id, c.id] }, args)
  assert.deepEqual(mix.round.parents, [a.id, b.id])
  assert.deepEqual(mix.payloads[0].parents[0].table?.rows, [['X', '3']])
  const pinsOnly = createRound({ ...s, selection: [] }, args)
  assert.deepEqual(pinsOnly.payloads[0].parents, [])
  assert.deepEqual(pinsOnly.round.parents, [a.id, b.id])
  assert.doesNotMatch(JSON.stringify(pinsOnly.payloads[0].parents), /<div>/)
  const prev = mix.round.candidates[1]
  const revised = editVersion(mix.state, prev, candidate('사용자 편집'))
  const changed = patchWorkspace(setFocus(revised, s.active), { decisions: ['다른 결정'] })
  assert.equal(activeRound(changed)?.review, undefined)
  assert.deepEqual(pendingImpact(changed, b.id), [mix.state.active, revised.active])
  assert.equal(changed.rounds.filter((r) => r.review).length, 2)
  assert.equal(
    revised.rounds.some((r) => r.review),
    false,
  )
  assert.match(handoff(s, b.content!), /PAST_DECISION/)
})
test('invalid, partial, or malformed artifacts cannot be accepted as complete results', () => {
  const base = { title: 'test', summary: 'summary' }
  for (const format of Object.keys(formats) as Format[])
    assert.throws(() => readOutput(JSON.stringify(base), format, []))
  assert.throws(() => readOutput('{"files":', 'prototype', []))
  assert.throws(() => readOutput('{"files":{"../parent.txt":"secret"}}', 'code', []))
  assert.throws(() =>
    readOutput(JSON.stringify({ table: { columns: ['a', 'b'], rows: [['a', 'NaN']] } }), 'decision', []),
  )
  assert.throws(() =>
    readOutput(JSON.stringify({ table: { columns: ['a', 'b'], rows: [['a']] } }), 'data', []),
  )
  const a = readOutput(
    JSON.stringify({ table: { columns: ['a', 'b'], rows: [['abc', 3]] } }),
    'decision',
    [],
  ).artifact
  assert.deepEqual(a.table?.weights, [1])
  assert.equal(a.table?.rows[0][1], '3')
  const html = readOutput('<html lang="ko"><h1>완료</h1></html>', 'prototype', [])
  assert.match(html.artifact.files['index.html'], /완료/)
  const fallback = readOutput('문서 원문', 'document', [])
  assert.equal(fallback.artifact.markdown, '문서 원문')
  assert.ok(fallback.warnings.length)
})
test('research lists only supplied evidence and displays missing references explicitly', () => {
  const good = 'https://example.org/report'
  const parsed = readOutput(
    JSON.stringify({
      title: 'test',
      markdown: '[자료](' + good + ') [추정](https://unknown.invalid/unread)',
      sources: [
        { url: good, title: 'invented title' },
        { url: 'https://unknown.invalid/unread', title: 'unread' },
      ],
    }),
    'research',
    [{ url: good, title: '확인한 제목' }],
  )
  assert.equal(parsed.artifact.sources.length, 1)
  assert.equal(parsed.artifact.sources[0].title, '확인한 제목')
  assert.match(parsed.artifact.markdown, /미확인 링크/)
  assert.doesNotMatch(parsed.artifact.markdown, /unknown.invalid/)
  assert.ok(parsed.warnings.length)
  assert.match(readOutput('근거를 확인하지 못했습니다.', 'research', []).warnings.join(''), /근거 없음/)
})

test('only current, still-approved preferences are injected for this request', () => {
  const { s } = setup()
  const previous = patchWorkspace(s, { context: ['NOW_DELETED'] })
  const args = {
    action: 'refine' as const,
    text: '이어서',
    jobs: [],
    format: 'document' as const,
    preferences: ['APPROVED'],
  }
  const next = createRound(previous, args)
  assert.deepEqual(next.payloads[0].context, ['APPROVED'])
  assert.deepEqual(createRound(previous, { ...args, preferences: [] }).payloads[0].context, [])
  assert.deepEqual(
    createRound(previous, { ...args, settings: { ...s.settings, autoPersonalize: false } }).payloads[0]
      .context,
    [],
  )
})
test('recovery reconstructs the exact payload under its original idempotency ticket', async () => {
  const { dispatchFor, acknowledge } = await import('../src/index.ts')
  const { s, a, b } = setup()
  const mix = createRound(
    { ...s, selection: [a.id, b.id] },
    {
      action: 'mix',
      text: '시안 조합',
      jobs: [],
      format: 'prototype',
      settings: { ...s.settings, blind: true },
    },
  )
  const [one, two, three] = mix.payloads
  const next = acknowledge(mix.state, [one.ticket, three.ticket], { [two.ticket]: '연결 오류' })
  const restored = JSON.parse(JSON.stringify(next)) as Workspace
  const changed = patchWorkspace(restored, {
    pins: [],
    excluded: [],
    settings: { ...settings, maxTokens: 2700 },
  })
  assert.throws(() => dispatchFor(changed, [], one.ticket))
  assert.equal(activeRound(restored)?.candidates[1].submitError, '연결 오류')
  const recovered = dispatchFor(changed, [], two.ticket)
  assert.deepEqual(recovered, jobSchema.parse(JSON.parse(JSON.stringify(two))))
  assert.equal(recovered.ticket, two.ticket)
  assert.deepEqual(acknowledge(restored, [two.ticket]).unconfirmed, JSON.parse(JSON.stringify(s.unconfirmed)))
})

test('a single recommendation is validated and any manual changes are shown to the next model', () => {
  const proposal = {
    format: 'prototype',
    strategy: 'varied',
    angles: ['한눈에 보는 대시보드', '이야기를 담은 여정'],
  }
  const result = readOutput(
    JSON.stringify({ title: '추천', markdown: '근거', proposal }),
    'idea',
    [],
    'propose',
  )
  assert.deepEqual(result.artifact.proposal, proposal)
  for (const malformed of [
    { ...proposal, format: 'unknown' },
    { ...proposal, angles: ['x', 'x'] },
    { ...proposal, angles: [] },
    { ...proposal, strategy: 'single' },
  ])
    assert.throws(() =>
      readOutput(JSON.stringify({ markdown: '근거', proposal: malformed }), 'idea', [], 'propose'),
    )
  const brief = createRound(empty(settings), {
    action: 'propose',
    text: '포트폴리오',
    format: 'idea',
    jobs: [],
  })
  assert.equal(brief.payloads.length, 1)
  const next = createRound(first(), {
    format: 'prototype',
    action: 'refine',
    jobs: [],
    text: '여기서 만들기',
    angles: ['수정한 방향'],
  })
  assert.equal(next.round.candidates[0].angle, '수정한 방향')
  assert.equal(next.payloads[0].angle, '수정한 방향')
})

test('other rotates without reusing a batch, even when the count changes, and resets are independent', () => {
  const original = first()
  const sequence: string[] = []
  let s = original
  for (const count of [3, 6, 2, 1, 5, 4]) {
    const result = createRound(s, {
      action: 'other',
      format: 'prototype',
      text: '다른 거',
      settings: { ...settings, count },
      jobs: [],
    })
    sequence.push(...result.payloads.map((p) => p.angle))
    s = result.state
  }
  assert.equal(new Set(sequence).size, sequence.length)
  const resumed = setFocus(s, original.active)
  const branch = createRound(resumed, {
    action: 'other',
    format: 'prototype',
    text: '다른 거',
    settings,
    jobs: [],
  })
  assert.deepEqual(
    branch.payloads.map((p) => p.angle),
    sequence.slice(0, 3),
  )
  for (const action of ['reset', 'rethink', 'keep'] as const) {
    const cleared = createRound(s, { action, format: 'prototype', text: 'fresh start', settings, jobs: [] })
    assert.equal(cleared.round.nextAlternative, undefined)
    const restarted = createRound(cleared.state, {
      action: 'other',
      text: '다른 거',
      format: 'prototype',
      jobs: [],
    })
    assert.deepEqual(
      restarted.payloads.map((p) => p.angle),
      sequence.slice(0, 3),
    )
  }
  const routes = directions(
    { ...settings, strategy: 'models', count: 2, alternatives: [{ ...route, model: 'second' }] },
    'prototype',
    'other',
    5,
  )
  assert.equal(routes[0].angle, routes[1].angle)
  assert.notEqual(routes[0].route?.model, routes[1].route?.model)
})

test('suggestFormat avoids false positives on substrings like linux/tmux/redux/flux/gui and 구글/싱글/토글', () => {
  for (const word of ['linux', 'tmux', 'redux', 'flux', 'gui', '구글', '싱글', '토글', '글로벌']) {
    assert.equal(suggestFormat(word), 'idea', word)
  }
  assert.equal(suggestFormat('UI 개선'), 'prototype')
  assert.equal(suggestFormat('UX 흐름 정리'), 'prototype')
  assert.equal(suggestFormat('linux 스크립트'), 'code')
  assert.equal(suggestFormat('짧은 글을 써줘'), 'document')
  assert.equal(suggestFormat('글쓰기 연습'), 'document')
  assert.equal(suggestFormat('문서 초안'), 'document')
})

test('rethink never tells the model to inspect stripped prior results', () => {
  const { s } = setup()
  const ds = directions(settings, 'prototype', 'rethink', 0)
  for (const d of ds) {
    assert.doesNotMatch(d.angle, /이미 본 결과|이전 후보|이전 결과/)
    assert.match(d.angle, /먼저 새로운 문제를 정의하고/)
  }
  const fresh = createRound(s, { action: 'rethink', format: 'prototype', text: '새 문제', jobs: [] })
  for (const p of fresh.payloads) {
    const full = formatFullPrompt(createPrompt(p, material))
    assert.doesNotMatch(full, /이미 본 결과/)
    assert.deepEqual(p.parents, [])
    assert.deepEqual(p.excluded, [])
  }
})

test('other preserves team, opposing and converge strategy framing alongside rotated approaches', () => {
  const team = directions({ ...settings, strategy: 'team', count: 4 }, 'idea', 'other', 0)
  assert.match(team[0].angle, /^기획자 관점에서 /)
  assert.match(team[1].angle, /^디자이너 관점에서 /)
  assert.match(team[2].angle, /^개발자 관점에서 /)
  assert.match(team[3].angle, /^검토자 관점에서 /)
  assert.equal(new Set(team.map((d) => d.angle)).size, 4)

  const opposing = directions({ ...settings, strategy: 'opposing', count: 3 }, 'idea', 'other', 0)
  assert.match(opposing[0].angle, /^사용자의 전제를 채택한 최선의 방향 · /)
  assert.match(opposing[1].angle, /^가장 강한 반론에 근거한 정반대의 대안 · /)
  assert.match(opposing[2].angle, /^다른 문제 정의 · /)

  const converge = directions({ ...settings, strategy: 'converge', count: 3 }, 'idea', 'other', 0)
  assert.match(converge[0].angle, /^정보량만 변경하고 동작·스타일 유지 · /)
  assert.match(converge[1].angle, /^조작 단계만 변경하고 정보량 유지 · /)
  assert.match(converge[2].angle, /^어조만 변경하고 내용·구성 유지 · /)
})

test('excluded is capped to the 80 most recent items in Generation payloads while preserving workspace history', () => {
  const base = first()
  const many = Array.from({ length: 90 }, (_, i) => `오래된 제외 방향 ${i}`)
  const s = patchWorkspace(base, { excluded: many })
  const next = createRound(s, { action: 'other', format: 'prototype', text: '다른 거', jobs: [] })
  assert.equal(next.round.excluded.length, 93)
  assert.equal(next.state.excluded.length, 93)
  assert.equal(next.payloads[0].excluded.length, 80)
  assert.equal(next.payloads[0].excluded[0], '오래된 제외 방향 13')
  assert.ok(next.payloads[0].excluded.at(-1)?.includes('PAST_CANDIDATE_2'))
})

test('reset drops all pins even when keepIds is passed, while keep and rethink respect explicit keepIds', () => {
  const { s } = setup()
  const keepId = s.pins[0].id
  const reset = createRound(s, {
    action: 'reset',
    format: 'document',
    text: '완전 새 시작',
    keepIds: [keepId],
    jobs: [],
  })
  assert.deepEqual(reset.round.pins, [])
  assert.deepEqual(reset.payloads[0].pins, [])

  const rethink = createRound(s, {
    action: 'rethink',
    format: 'document',
    text: '전제 변경',
    keepIds: [keepId],
    jobs: [],
  })
  assert.deepEqual(
    rethink.payloads[0].pins.map((p) => p.id),
    [keepId],
  )
})

test('runFor caches lookups without thrashing when jobs contain empty or duplicate tickets', () => {
  let payloadReads = 0
  const makeJob = (ticket?: string): Job => {
    const payload = ticket === undefined ? {} : { ticket }
    return {
      id: uid(),
      projectId: uid(),
      status: 'succeeded',
      logs: [],
      createdAt: now(),
      updatedAt: now(),
      cancelRequested: false,
      get payload() {
        payloadReads++
        return payload
      },
    }
  }
  const jobs = [makeJob('t1'), makeJob('t1'), makeJob(undefined), makeJob('t2')]
  assert.equal(runFor(jobs, 't1'), jobs[0])
  assert.equal(runFor(jobs, 't2'), jobs[3])
  assert.equal(runFor(jobs, 't1'), jobs[0])
  assert.equal(runFor(jobs, 'missing'), undefined)
  assert.equal(payloadReads, 4)
})

test('research strips trailing punctuation from URLs before checking against supplied sources', () => {
  const good = 'https://example.org/report'
  const text = [
    `문장 끝 ${good}.`,
    `쉼표 ${good}, 세미콜론 ${good}; 콜론 ${good}:`,
    `느낌표 ${good}! 물음표 ${good}?`,
    `큰따옴표 "${good}" 작은따옴표 '${good}'`,
    `둥근따옴표 “${good}” ‘${good}’`,
    `미확인 https://unknown.invalid/miss.`,
  ].join(' ')
  const parsed = readOutput(
    JSON.stringify({
      title: '조사',
      markdown: text,
      sources: [{ url: good, title: '원문' }],
    }),
    'research',
    [{ url: good, title: '확인한 제목' }],
  )
  assert.equal(parsed.artifact.markdown.match(/\[미확인 링크\]/g)?.length, 1)
  assert.match(parsed.artifact.markdown, /미확인 \[미확인 링크\]\./)
  assert.ok(parsed.artifact.markdown.includes(`문장 끝 ${good}.`))
  assert.ok(parsed.artifact.markdown.includes(`쉼표 ${good}, 세미콜론 ${good}; 콜론 ${good}:`))
  assert.ok(parsed.artifact.markdown.includes(`느낌표 ${good}! 물음표 ${good}?`))
  assert.ok(parsed.artifact.markdown.includes(`큰따옴표 "${good}" 작은따옴표 '${good}'`))
  assert.ok(parsed.artifact.markdown.includes(`둥근따옴표 “${good}” ‘${good}’`))
})

test('createPrompt places identical shared context in cachePrefix and candidate angle/role at the end in prompt', () => {
  const { s, a } = setup()
  const round = createRound(
    { ...s, selection: [a.id] },
    {
      action: 'refine',
      format: 'prototype',
      text: '버튼 대비를 높여 주세요',
      jobs: [],
      settings: { ...settings, strategy: 'team', count: 3 },
    },
  )
  const prompts = round.payloads.map((p) => createPrompt(p, material))
  assert.equal(prompts.length, 3)
  // system and cachePrefix are byte-for-byte identical across all candidates in the round
  assert.equal(prompts[0].system, prompts[1].system)
  assert.equal(prompts[1].system, prompts[2].system)
  assert.equal(prompts[0].cachePrefix, prompts[1].cachePrefix)
  assert.equal(prompts[1].cachePrefix, prompts[2].cachePrefix)
  // Shared context lives in cachePrefix
  assert.match(prompts[0].cachePrefix, /PAST_GOAL/)
  assert.match(prompts[0].cachePrefix, /버튼 대비를 높여 주세요/)
  assert.match(prompts[0].cachePrefix, /KEEP_ME/)
  assert.match(prompts[0].cachePrefix, /PAST_DECISION/)
  assert.match(prompts[0].cachePrefix, /PAST_EXCLUSION/)
  assert.match(prompts[0].cachePrefix, /=== PARENT: PAST_CANDIDATE_0 ===/)
  // Candidate-specific role + angle live at the end in prompt and differ across candidates
  assert.notEqual(prompts[0].prompt, prompts[1].prompt)
  assert.match(prompts[0].prompt, /역할: 기획자/)
  assert.match(prompts[1].prompt, /역할: 디자이너/)
  assert.match(prompts[2].prompt, /역할: 개발자/)
  assert.doesNotMatch(prompts[0].cachePrefix, /이번 후보에서 탐색할 관점/)
  assert.ok(formatFullPrompt(prompts[0]).endsWith(prompts[0].prompt))
})

test('createPrompt uses delimited parent and file sections without double-escaped JSON strings', () => {
  const multiLineCode = [
    'export function greet(name: string) {',
    '  const msg = "Hello, " + name + "\\nWelcome!";',
    '  return msg;',
    '}',
  ].join('\n')
  const multiLineMd = '# 제목\n\n"따옴표"가 포함된 본문\n- 항목 1\n- 항목 2'
  const base = createRound(empty(settings), {
    action: 'new',
    format: 'code',
    text: '코드를 개선해 줘',
    jobs: [],
  }).payloads[0]
  const gen = {
    ...base,
    parents: [
      {
        id: 'parent-1',
        title: '기존 구현',
        summary: '초기 버전',
        markdown: multiLineMd,
        files: { 'src/greet.ts': multiLineCode, 'src/index.ts': 'export * from "./greet.ts"\n' },
      },
    ],
  }
  const built = createPrompt(gen, {
    sources: [{ url: 'https://example.org/spec', title: '스펙', quote: '원문 인용' }],
    documents: [{ name: 'notes.txt', coverage: '전체', text: '메모 1줄\n메모 2줄' }],
    projectFiles: { 'package.json': '{\n  "name": "demo"\n}' },
  })
  assert.ok(built.cachePrefix.includes('=== PARENT: 기존 구현 ==='))
  assert.ok(built.cachePrefix.includes('--- MARKDOWN ---\n' + multiLineMd + '\n--- END MARKDOWN ---'))
  assert.ok(built.cachePrefix.includes('--- FILE: src/greet.ts ---\n' + multiLineCode + '\n--- END FILE ---'))
  assert.ok(
    built.cachePrefix.includes('--- FILE: package.json ---\n{\n  "name": "demo"\n}\n--- END FILE ---'),
  )
  assert.ok(built.cachePrefix.includes('=== SOURCE: 스펙 ==='))
  assert.ok(built.cachePrefix.includes('=== DOCUMENT: notes.txt ==='))
  // Raw multiline content is preserved directly, not double-escaped as JSON string literals
  assert.ok(!built.cachePrefix.includes('\\"Hello, \\"'))
})

test('artifactJsonSchema returns format- and action-specific structured output schemas', () => {
  const proto = artifactJsonSchema('prototype', 'new')
  assert.equal(proto.name, 'idk_artifact_prototype')
  assert.deepEqual(proto.schema.required, ['title', 'summary', 'markdown', 'parts', 'files'])
  const protoProps = proto.schema.properties as Record<string, Record<string, unknown>>
  assert.deepEqual(protoProps.files.required, ['index.html'])

  const code = artifactJsonSchema('code', 'implement')
  assert.equal(code.name, 'idk_artifact_code')
  const codeProps = code.schema.properties as Record<string, unknown>
  assert.ok('deletePaths' in codeProps)
  assert.ok('files' in codeProps)

  const decision = artifactJsonSchema('decision', 'new')
  assert.deepEqual(decision.schema.required, ['title', 'summary', 'markdown', 'parts', 'table'])
  const decTable = (decision.schema.properties as Record<string, Record<string, unknown>>).table
  assert.ok('weights' in (decTable.properties as Record<string, unknown>))

  const propose = artifactJsonSchema('idea', 'propose')
  assert.equal(propose.name, 'idk_proposal')
  assert.deepEqual(propose.schema.required, ['title', 'summary', 'markdown', 'parts', 'proposal'])
})

test('readOutput and extractLargestJsonObject recover balanced JSON inside prose, fences, escapes and stray braces', () => {
  // 1. Prose before & after JSON, with braces and escaped quotes inside string values
  const embedded = [
    '요청하신 결과입니다. 참고 예시: {"tiny": 1}',
    '```json',
    JSON.stringify({
      title: '대화형 시안',
      summary: '문자열 안의 중괄호 } 와 "따옴표" 처리',
      markdown: '설명 본문',
      parts: [{ label: '핵심', value: '구조' }],
      files: {
        'index.html':
          '<!doctype html><html><style>body { color: #111; }</style><script>const s = "}"; console.log("ok\\\\");</script><h1>완료</h1></html>',
      },
    }),
    '```',
    '추가 수정이 필요하면 말씀해 주세요.',
  ].join('\n')
  const parsed = readOutput(embedded, 'prototype', [])
  assert.equal(parsed.artifact.title, '대화형 시안')
  assert.match(parsed.artifact.files['index.html'], /const s = "\}"/)
  assert.equal(parsed.warnings.length, 0)

  // 2. Stray unclosed '{' in leading prose does not break balanced recovery
  const strayBrace =
    'Here is a { stray brace before JSON:\n' +
    JSON.stringify({
      title: '복구된 문서',
      summary: '요약',
      markdown: '완전한 본문',
      parts: [{ label: '포인트', value: '값' }],
    })
  const recovered = readOutput(strayBrace, 'document', [])
  assert.equal(recovered.artifact.title, '복구된 문서')
  assert.equal(recovered.artifact.markdown, '완전한 본문')

  // 3. Direct extractLargestJsonObject picks largest valid object and skips invalid brace blocks
  const largest = extractLargestJsonObject(
    'noise { not: valid } small {"a": 1} big {"a": 1, "b": "val { } \\"x\\""} tail',
  )
  assert.deepEqual(largest, { a: 1, b: 'val { } "x"' })

  // 4. Raw HTML prototype with embedded JSON in <script> still falls back to HTML cleanly
  const rawHtml =
    '<!doctype html><html><body><h1>직접 HTML</h1><script>window.__CFG = {"mode":"demo"};</script></body></html>'
  const htmlRes = readOutput(rawHtml, 'prototype', [])
  assert.equal(htmlRes.artifact.files['index.html'], rawHtml)

  // 5. Plain markdown document containing an unrelated JSON snippet still falls back to markdown
  const plainMd = '# API 설정 가이드\n\n```json\n{"timeout": 5000, "retries": 3}\n```'
  const mdRes = readOutput(plainMd, 'document', [])
  assert.equal(mdRes.artifact.markdown, plainMd)
  assert.ok(mdRes.warnings.length > 0)
})

test('calibrated token estimation differentiates English, Korean, code, and raster images', () => {
  assert.equal(estimateTextTokens(''), 0)

  // English ASCII: ~0.25 tokens/char
  const english = 'The quick brown fox jumps over the lazy dog. '.repeat(20) // 900 chars
  const enTokens = estimateTextTokens(english)
  assert.equal(enTokens, Math.ceil(english.length * 0.25))
  assert.ok(enTokens < Buffer.byteLength(english) / 3)

  // Korean Hangul: ~0.75 tokens/char (higher per char than English, much lower than 3x UTF-8 bytes)
  const korean = '가나다라마바사아자차'.repeat(90) // 900 Hangul chars (2700 UTF-8 bytes)
  const koTokens = estimateTextTokens(korean)
  assert.equal(koTokens, Math.ceil(korean.length * 0.75))
  assert.ok(koTokens > enTokens * 2.5)
  assert.ok(koTokens < Buffer.byteLength(korean) / 3)

  // Code (ASCII TypeScript): ~0.25 tokens/char
  const code = 'export function sum(xs: number[]): number { return xs.reduce((a, b) => a + b, 0) }\n'.repeat(
    10,
  )
  assert.equal(estimateTextTokens(code), Math.ceil(code.length * 0.25))

  // Image token estimation: numeric count, unknown header fallback, and real PNG dimensions
  assert.equal(estimateImageTokens(0), 0)
  assert.equal(estimateImageTokens(2), 2 * DEFAULT_IMAGE_TOKENS)
  assert.equal(estimateImageTokens([{ data: 'AAAA', mimeType: 'image/png' }]), DEFAULT_IMAGE_TOKENS)

  // Build minimal valid 24-byte PNG headers for 200x200 and 1920x1080
  const makePngHeader = (w: number, h: number) => {
    const buf = Buffer.alloc(24)
    buf.writeUInt32BE(0x89504e47, 0)
    buf.writeUInt32BE(0x0d0a1a0a, 4)
    buf.writeUInt32BE(13, 8)
    buf.write('IHDR', 12, 'ascii')
    buf.writeUInt32BE(w, 16)
    buf.writeUInt32BE(h, 20)
    return buf.toString('base64')
  }
  const smallPngTokens = estimateImageTokens([{ data: makePngHeader(200, 200), mimeType: 'image/png' }])
  const hdPngTokens = estimateImageTokens([{ data: makePngHeader(1920, 1080), mimeType: 'image/png' }])
  assert.ok(smallPngTokens >= 258 && smallPngTokens <= 600)
  assert.ok(hdPngTokens > smallPngTokens && hdPngTokens <= 2400)

  // estimateTokens(generation) uses calibrated tokens, far below raw UTF-8 byte count
  const gen = createRound(empty(settings), {
    action: 'new',
    format: 'document',
    text: '한글 요청과 English context를 함께 테스트합니다. '.repeat(20),
    jobs: [],
  }).payloads[0]
  const rawBytes = Buffer.byteLength(JSON.stringify(gen))
  const calibrated = estimateTokens(gen)
  assert.ok(calibrated > 0 && calibrated < rawBytes * 0.5)
})

test('image, diagram, and slide formats work end-to-end across suggestFormat, directions, createPrompt, schema, and parseArtifact', () => {
  assert.equal(suggestFormat('결제 시스템 플로우차트'), 'diagram')
  assert.equal(suggestFormat('Mermaid sequence diagram for login'), 'diagram')
  assert.equal(suggestFormat('시리즈 A 피치 덱 발표 자료'), 'slide')
  assert.equal(suggestFormat('신제품 런칭 배너 일러스트'), 'image')
  assert.equal(suggestFormat('화면 이미지를 참고해서 프로토타입 만들어 줘'), 'prototype')
  assert.equal(suggestFormat('매출 차트 분석'), 'data')

  for (const fmt of ['image', 'diagram', 'slide'] as const) {
    const dirs = directions(settings, fmt)
    assert.equal(dirs.length, 3)
    assert.equal(new Set(dirs.map((d) => d.angle)).size, 3)
    const gen = createRound(empty(settings), {
      action: 'new',
      format: fmt,
      text: '새 형식 테스트',
      jobs: [],
    }).payloads[0]
    const built = createPrompt(gen, material)
    assert.ok(built.cachePrefix.includes(formats[fmt]))
    const schema = artifactJsonSchema(fmt, 'new')
    assert.equal(schema.name, 'idk_artifact_' + fmt)
    if (fmt === 'diagram') assert.ok((schema.schema.required as string[]).includes('diagram'))
    if (fmt === 'slide') assert.ok((schema.schema.required as string[]).includes('slides'))
  }

  // Diagram parsing: Mermaid fence stripping + SVG sanitization
  const mermaidRes = parseArtifact(
    JSON.stringify({
      title: '결제 흐름',
      summary: '간결한 흐름도',
      markdown: '단계 설명',
      parts: [{ label: '핵심', value: '검증 단계' }],
      diagram: { kind: 'mermaid', code: '```mermaid\nflowchart TD\n  A --> B\n```' },
    }),
    'diagram',
    [],
  )
  assert.deepEqual(mermaidRes.artifact.diagram, { kind: 'mermaid', code: 'flowchart TD\n  A --> B' })

  const svgRes = parseArtifact(
    JSON.stringify({
      title: '구조도',
      summary: 'SVG',
      markdown: '설명',
      parts: [],
      diagram: {
        kind: 'svg',
        code: '<svg viewBox="0 0 100 100" onload="alert(1)"><script>evil()</script><rect width="50" height="50"/></svg>',
      },
    }),
    'diagram',
    [],
  )
  assert.equal(svgRes.artifact.diagram?.kind, 'svg')
  assert.doesNotMatch(svgRes.artifact.diagram?.code ?? '', /<script|onload/i)
  assert.match(svgRes.artifact.diagram?.code ?? '', /<rect/)

  // Raw mermaid fallback for diagram
  const rawMermaid = parseArtifact('flowchart LR\n  Start --> End', 'diagram', [])
  assert.deepEqual(rawMermaid.artifact.diagram, { kind: 'mermaid', code: 'flowchart LR\n  Start --> End' })

  // Slide parsing & visual sanitization
  const slideRes = parseArtifact(
    JSON.stringify({
      title: '분기 보고',
      summary: '5장 구성',
      markdown: '전체 요약',
      parts: [{ label: '표지', value: '핵심 메시지' }],
      slides: [
        { id: 's1', title: '표지', body: '부제', layout: 'cover', notes: '오프닝 멘트' },
        {
          id: 's2',
          title: '지표',
          body: '- 성장률 42%',
          layout: 'metric',
          visual: 'javascript:alert(1)',
        },
      ],
    }),
    'slide',
    [],
  )
  assert.equal(slideRes.artifact.slides?.length, 2)
  assert.equal(slideRes.artifact.slides?.[0].layout, 'cover')
  assert.equal(slideRes.artifact.slides?.[1].visual, undefined)

  // Image parsing: keeps safe data/https/asset URLs, drops unsafe schemes
  const imgRes = parseArtifact(
    JSON.stringify({
      title: '포스터 시안',
      summary: '미니멀 구도',
      markdown: '시각 가이드',
      parts: [{ label: '톤', value: '따뜻한 색감' }],
      media: [
        { src: 'data:image/png;base64,aGVsbG8=', alt: '메인', width: 1024, height: 1024, prompt: 'poster' },
        { src: 'javascript:alert(1)', alt: '악성' },
        { src: 'http://insecure.example/a.png', alt: '비보안' },
      ],
    }),
    'image',
    [],
  )
  assert.equal(imgRes.artifact.media?.length, 1)
  assert.equal(imgRes.artifact.media?.[0].src, 'data:image/png;base64,aGVsbG8=')
})

test('extended material parsers handle UTF-8/EUC-KR CSV, XLSX, ODS, PPTX, enhanced DOCX, and scanned PDFs', async () => {
  // 1. UTF-8 CSV with BOM, RFC-4180 quotes/newlines, numeric & date schema summary
  const csvUtf8 = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(
      '날짜,항목,매출,메모\r\n2026-01-01,"사과, ""특상""",1000,"첫째 줄\n둘째 줄"\r\n2026-01-02,배,2000,정상\r\n2026-01-03,감,3000,완료\r\n',
      'utf8',
    ),
  ])
  const parsedCsv = parseCsv(csvUtf8, 'sales.csv')
  assert.match(parsedCsv, /# sales\.csv \(3행 × 4열\)/)
  assert.match(parsedCsv, /\| 매출 \| number \| 3 \| 최소 1000, 최대 3000, 평균 2000 \|/)
  assert.match(parsedCsv, /\| 날짜 \| date \| 3 \| 2026-01-01 ~ 2026-01-03 \|/)
  assert.match(parsedCsv, /사과, "특상"/)

  // 2. EUC-KR CSV fallback (bytes for "이름,점수\n홍길동,95\n" in EUC-KR)
  const eucKrBytes = Uint8Array.from([
    0xc0, 0xcc, 0xb8, 0xa7, 0x2c, 0xc1, 0xa1, 0xbc, 0xf6, 0x0a, 0xc8, 0xab, 0xb1, 0xe6, 0xb5, 0xbf, 0x2c,
    0x39, 0x35, 0x0a,
  ])
  const parsedEucKr = await readAttachment({
    name: 'korean.csv',
    mimeType: 'text/csv',
    data: Buffer.from(eucKrBytes).toString('base64'),
  })
  assert.match(parsedEucKr.text, /이름/)
  assert.match(parsedEucKr.text, /홍길동/)
  assert.match(parsedEucKr.text, /최소 95, 최대 95, 평균 95/)

  // 3. XLSX with sharedStrings, inlineStr, str, numeric, and sparse column coords
  const xlsxZip = zipSync({
    'xl/sharedStrings.xml': strToU8(
      '<sst><si><t>제품 &amp; 서비스</t></si><si><t>월매출</t></si><si><t>알파</t></si></sst>',
    ),
    'xl/workbook.xml': strToU8(
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="요약시트" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="inlineStr"><is><t>인라인</t></is></c><c r="C2"><v>420</v></c></row>' +
        '</sheetData></worksheet>',
    ),
  })
  const parsedXlsx = await readAttachment({
    name: 'report.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    data: Buffer.from(xlsxZip).toString('base64'),
  })
  assert.match(parsedXlsx.text, /## 요약시트/)
  assert.match(parsedXlsx.text, /제품 & 서비스/)
  assert.match(parsedXlsx.text, /\| 알파 \| 인라인 \| 420 \|/)
  assert.equal(parseXlsx(xlsxZip), parsedXlsx.text)

  // 4. ODS with huge table:number-columns-repeated safely clamped & trailing empty repeats skipped
  const odsZip = zipSync({
    'content.xml': strToU8(
      '<office:document-content><office:body><office:spreadsheet>' +
        '<table:table table:name="예산표">' +
        '<table:table-row><table:table-cell><text:p>항목</text:p></table:table-cell><table:table-cell><text:p>금액</text:p></table:table-cell><table:table-cell table:number-columns-repeated="1024"/></table:table-row>' +
        '<table:table-row><table:table-cell><text:p>서버 &amp; DB</text:p></table:table-cell><table:table-cell office:value="500"><text:p>500</text:p></table:table-cell><table:table-cell table:number-columns-repeated="16384"/></table:table-row>' +
        '</table:table></office:spreadsheet></office:body></office:document-content>',
    ),
  })
  const parsedOds = await readAttachment({
    name: 'budget.ods',
    mimeType: 'application/vnd.oasis.opendocument.spreadsheet',
    data: Buffer.from(odsZip).toString('base64'),
  })
  assert.match(parsedOds.text, /## 예산표/)
  assert.match(parsedOds.text, /\| 서버 & DB \| 500 \|/)
  assert.ok(parseOds(odsZip).length < 500)

  // 5. PPTX sorted numerically (slide1, slide2, slide10) + presenter notes + XML entities
  const pptxZip = zipSync({
    'ppt/slides/slide10.xml': strToU8('<p:sld><a:p><a:t>마지막 10번 &#x1F4A1;</a:t></a:p></p:sld>'),
    'ppt/slides/slide2.xml': strToU8('<p:sld><a:p><a:t>두 번째 슬라이드</a:t></a:p></p:sld>'),
    'ppt/slides/slide1.xml': strToU8('<p:sld><a:p><a:t>표지 &lt;2026&gt;</a:t></a:p></p:sld>'),
    'ppt/notesSlides/notesSlide1.xml': strToU8('<p:notes><a:p><a:t>인사말 메모</a:t></a:p></p:notes>'),
  })
  const parsedPptx = await readAttachment({
    name: 'deck.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    data: Buffer.from(pptxZip).toString('base64'),
  })
  const idx1 = parsedPptx.text.indexOf('## 슬라이드 1\n')
  const idx2 = parsedPptx.text.indexOf('## 슬라이드 2\n')
  const idx10 = parsedPptx.text.indexOf('## 슬라이드 10\n')
  assert.ok(idx1 >= 0 && idx2 > idx1 && idx10 > idx2)
  assert.match(parsedPptx.text, /표지 <2026>/)
  assert.match(parsedPptx.text, /발표자 노트: 인사말 메모/)
  assert.match(parsedPptx.text, /💡/)
  assert.equal(parsePptx(pptxZip), parsedPptx.text)

  // 6. Enhanced DOCX: headers, tables with ' | ', footers, and XML entities
  assert.equal(decodeXmlEntities('&amp;lt; &quot;hi&quot; &#65; &#x1F4A1;'), '&lt; "hi" A 💡')
  const docxZip = zipSync({
    'word/header1.xml': strToU8('<w:hdr><w:p><w:r><w:t>문서 머리글</w:t></w:r></w:p></w:hdr>'),
    'word/document.xml': strToU8(
      '<w:document><w:body>' +
        '<w:p><w:r><w:t>본문 &amp; 개요</w:t></w:r></w:p>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>구분</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>수치</w:t></w:r></w:p></w:tc></w:tr>' +
        '<w:tr><w:tc><w:p><w:r><w:t>A안</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>98%</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
        '</w:body></w:document>',
    ),
    'word/footer1.xml': strToU8('<w:ftr><w:p><w:r><w:t>바닥글 1/1</w:t></w:r></w:p></w:ftr>'),
  })
  const docxText = parseDocx(docxZip)
  assert.match(docxText, /문서 머리글/)
  assert.match(docxText, /본문 & 개요/)
  assert.match(docxText, /구분 \| 수치/)
  assert.match(docxText, /A안 \| 98%/)
  assert.match(docxText, /바닥글 1\/1/)

  // 7. Scanned multi-page PDF detection (2 pages, sparse text < 40 chars/page)
  const makeSparseTwoPagePdf = () => {
    const content = 'BT /F1 12 Tf 20 100 Td (1) Tj ET\n'
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    ]
    let pdf = '%PDF-1.4\n'
    const entries = ['0000000000 65535 f \n']
    for (const [i, object] of objects.entries()) {
      entries.push(String(pdf.length).padStart(10, '0') + ' 00000 n \n')
      pdf += i + 1 + ' 0 obj\n' + object + '\nendobj\n'
    }
    const start = pdf.length
    pdf += 'xref\n0 ' + entries.length + '\n' + entries.join('')
    pdf += 'trailer\n<< /Root 1 0 R /Size ' + entries.length + ' >>\nstartxref\n' + start + '\n%%EOF\n'
    return Buffer.from(pdf, 'ascii').toString('base64')
  }
  const scannedPdf = await readAttachment({
    name: 'scan.pdf',
    mimeType: 'application/pdf',
    data: makeSparseTwoPagePdf(),
  })
  assert.equal(scannedPdf.scanned, true)
  assert.equal(scannedPdf.coverage, '스캔 PDF (텍스트 부족 · 비전 모델 첨부 권장)')
  assert.match(scannedPdf.text, /스캔 PDF/)
})

test('articleText metadata/structured markers, EUC-KR charset detection, and bounded gzip/deflate decompression work safely', async () => {
  const html = [
    '<html><head>',
    '<meta property="og:title" content="OG 제목">',
    '<meta name="description" content="핵심 메타 요약">',
    '</head><body><main>',
    '<h1>대제목</h1><h2>소제목</h2>',
    '<ul><li>항목 하나</li><li>항목 둘</li></ul>',
    '<p>본문 문단</p>',
    '</main></body></html>',
  ].join('')

  // Default articleText falls back to og:title and exposes meta description
  const plain = articleText(html)
  assert.equal(plain.title, 'OG 제목')
  assert.equal(plain.description, '핵심 메타 요약')

  // Structured articleText preserves meta description, heading markers (#, ##) and list markers (- )
  const rich = articleText(html, { structured: true })
  assert.equal(rich.title, 'OG 제목')
  assert.match(rich.text, /핵심 메타 요약/)
  assert.match(rich.text, /# 대제목/)
  assert.match(rich.text, /## 소제목/)
  assert.match(rich.text, /- 항목 하나/)
  assert.match(rich.text, /- 항목 둘/)

  // EUC-KR detection via Content-Type header and via HTML <meta charset>
  // EUC-KR bytes for "한글" = [0xc7, 0xd1, 0xb1, 0xdb]
  const eucKrHtml = Buffer.concat([
    Buffer.from('<meta charset="euc-kr"><p>', 'ascii'),
    Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]),
    Buffer.from('</p>', 'ascii'),
  ])
  assert.equal(detectCharset(eucKrHtml, 'text/html'), 'euc-kr')
  assert.match(decodeResponseBytes(eucKrHtml, 'text/html'), /한글/)
  assert.equal(detectCharset(Buffer.from('plain'), 'text/html; charset=CP949'), 'euc-kr')

  // Bounded gzip & deflate decompression + gzip-bomb rejection
  const payload = Buffer.from('압축 테스트 본문 '.repeat(100), 'utf8')
  const gz = await decompressBounded(Readable.from([gzipSync(payload)]), 'gzip', 100_000)
  assert.equal(gz.toString('utf8'), payload.toString('utf8'))

  const df = await decompressBounded(Readable.from([deflateSync(payload)]), 'deflate', 100_000)
  assert.equal(df.toString('utf8'), payload.toString('utf8'))

  const bomb = gzipSync(Buffer.alloc(100_000, 0x41))
  await assert.rejects(decompressBounded(Readable.from([bomb]), 'gzip', 4096), /너무 깁니다/)
})

test('runtime supports native web search citations, search query composition, and image format execution with fallback', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'idk-phase4-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const runtime = createRuntime(
    {
      HOME: root,
      IDK_EXECUTION_DIR: join(root, 'jobs'),
      OPENAI_API_KEY: 'fixture-key',
      IDK_OPENAI_BASE_URL: 'http://127.0.0.1:1/v1',
      IDK_OPENAI_MODELS: 'gpt-4.1-mini,gpt-image-1',
      IDK_COMPATIBLE_BASE_URL: 'http://127.0.0.1:1/v1',
      IDK_COMPATIBLE_MODELS: 'local-text',
    },
    'personal',
  )

  // Runtime info advertises search=true via OpenAI native webSearch even without IDK_BRAVE_SEARCH_KEY
  assert.equal(runtime.info().search, true)

  const pngB64 = Buffer.from('generated-image-bytes').toString('base64')
  const seenUrls: string[] = []
  const seenBodies: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    const href = String(url)
    seenUrls.push(href)
    const reqBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    seenBodies.push(reqBody)
    if (href.endsWith('/images/generations')) {
      return new Response(
        JSON.stringify({ data: [{ b64_json: pngB64, revised_prompt: '미니멀 포스터 완성' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (href.endsWith('/responses')) {
      const artifact = {
        title: '네이티브 검색 조사',
        summary: '웹 근거 반영',
        markdown: '근거 링크 [공식 문서](https://example.org/native-doc)',
        parts: [{ label: '요약', value: '핵심 사실' }],
        sources: [],
      }
      return new Response(
        JSON.stringify({
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify(artifact),
                  annotations: [
                    {
                      type: 'url_citation',
                      url: 'https://example.org/native-doc',
                      title: '공식 문서',
                    },
                  ],
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    // compatible text fallback for image format
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: '텍스트 이미지 시안',
                summary: '구도 설명',
                markdown: '중앙 피사체 중심의 미니멀 포스터 프롬프트',
                parts: [{ label: '프롬프트', value: 'minimal poster' }],
              }),
            },
            finish_reason: 'stop',
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  })

  const oaiRoute: Route = { provider: 'openai', model: 'gpt-4.1-mini', via: 'server' }
  const runOpts = { signal: new AbortController().signal, log: () => {} }

  // 1. Native webSearch merges citations into artifact.sources and verifies markdown URLs
  const searchGen = createRound(empty({ ...defaultSettings(), route: oaiRoute }), {
    action: 'new',
    format: 'research',
    text: '최신 동향 조사',
    search: true,
    jobs: [],
  }).payloads[0]
  const searchOut = await runtime.run({ user: 'u1', project: 'p1', payload: searchGen, uploads: [] }, runOpts)
  assert.deepEqual(seenBodies[0].tools, [{ type: 'web_search_preview' }])
  assert.equal(searchOut.artifact?.sources.length, 1)
  assert.equal(searchOut.artifact?.sources[0].url, 'https://example.org/native-doc')
  assert.match(searchOut.artifact?.markdown ?? '', /https:\/\/example\.org\/native-doc/)

  // 2. Image format on image-capable OpenAI image model invokes /images/generations and populates artifact.media
  const oaiImageRoute: Route = { provider: 'openai', model: 'gpt-image-1', via: 'server' }
  const imgGen = createRound(empty({ ...defaultSettings(), route: oaiImageRoute }), {
    action: 'new',
    format: 'image',
    text: '커피 브랜드 포스터 이미지 생성',
    jobs: [],
  }).payloads[0]
  const imgOut = await runtime.run({ user: 'u1', project: 'p1', payload: imgGen, uploads: [] }, runOpts)
  assert.ok(seenUrls[1].endsWith('/images/generations'))
  assert.equal(imgOut.artifact?.media?.length, 1)
  assert.equal(imgOut.artifact?.media?.[0].src, `data:image/png;base64,${pngB64}`)

  // 3. Image format on compatible (imageGeneration: false) falls back gracefully to text prompt artifact
  const compRoute: Route = { provider: 'compatible', model: 'local-text', via: 'server' }
  const fallbackGen = createRound(empty({ ...defaultSettings(), route: compRoute }), {
    action: 'new',
    format: 'image',
    text: '포스터 이미지 생성',
    jobs: [],
  }).payloads[0]
  const fallbackOut = await runtime.run(
    { user: 'u1', project: 'p1', payload: fallbackGen, uploads: [] },
    runOpts,
  )
  assert.match(fallbackOut.artifact?.markdown ?? '', /포스터 프롬프트/)
  assert.ok(fallbackOut.warnings?.some((w) => w.includes('직접 이미지 생성을 지원하지 않아')))
})
