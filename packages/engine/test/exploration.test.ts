import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Artifact, Format, Route, Settings, Workspace } from '@idk/contracts'
import { actions, formats, jobSchema } from '@idk/contracts'
import {
  activeRound,
  byId,
  confirmCandidate,
  createRound,
  defaultSettings,
  directions,
  editVersion,
  empty,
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
import { createPrompt, readOutput, repeatedDirection } from '../src/prompt.ts'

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
      const { prompt } = createPrompt(raw, material)
      assert.doesNotMatch(prompt, /PAST_/)
      assert.equal(prompt.includes('KEEP_ME'), action === 'keep')
      assert.match(prompt, /WRITE_NEW/)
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
    const prompt = createPrompt(g, material).prompt
    assert.doesNotMatch(prompt, /PAST_GUESS|PAST_DECISION|PAST_ROOT|PAST_FILE|<div>/)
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
    const { prompt } = createPrompt(p, material)
    assert.doesNotMatch(prompt, /이미 본 결과/)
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
