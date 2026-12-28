import { strict as assert } from 'node:assert'
import { test } from 'node:test'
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
  readOutput,
  repeatedDirection,
} from '../src/prompt.ts'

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
