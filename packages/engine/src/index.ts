import { actions, formats, ticketOf, jobSchema } from '@idk/contracts'
import type {
  Action,
  Artifact,
  Attachment,
  Candidate,
  Constraint,
  Dispatch,
  Format,
  Generation,
  Job,
  Payload,
  Role,
  Round,
  Settings,
  Workspace,
} from '@idk/contracts'
export type { Action, Artifact, Candidate, Constraint, Format, Round, Settings, Workspace }
export const uid = () => crypto.randomUUID()
export const now = () => new Date().toISOString()
export const defaultSettings = (): Settings => ({
  via: 'server',
  location: 'local',
  strategy: 'varied',
  count: 3,
  roles: {},
  alternatives: [],
  blind: false,
  timeoutSec: 240,
  autoPersonalize: false,
})
export function empty(settings = defaultSettings()): Workspace {
  return {
    version: 1,
    settings,
    active: '',
    rounds: [],
    pins: [],
    excluded: [],
    decisions: [],
    selection: [],
    draft: '',
    context: [],
  }
}
export function suggestFormat(prompt: string): Format {
  const patterns: [Format, RegExp][] = [
    [
      'diagram',
      /다이어그램|플로우차트|흐름도|순서도|아키텍처\s*도|구조도|시퀀스|마인드맵|상태도|\b(?:mermaid|flowchart|diagram)\b|er\s*diagram/i,
    ],
    [
      'slide',
      /슬라이드|발표\s*자료|프레젠테이션|피치\s*덱|피치덱|장표|\b(?:pptx?|slides?|presentation|pitch\s*deck)\b/i,
    ],
    [
      'image',
      /(?:이미지|사진|그림)\s*(?:생성|만들|그려|제작|시안)|일러스트|포스터|배너|썸네일|로고\s*(?:디자인|만들|시안)|아이콘\s*(?:디자인|만들|생성)|\b(?:illustration|poster|thumbnail)\b|generate\s+(?:an?\s+)?image/i,
    ],
    [
      'prototype',
      /디자인|프로토타입|랜딩|화면|레이아웃|대시보드|목업|앱\s*만들|\b(?:ui|ux)\b|prototype|design|landing page|dashboard/i,
    ],
    ['research', /조사|출처|근거|검색|research|source|뉴스|근황|동향/i],
    ['code', /코드|스크립트|구현|함수|파이썬|개발|리팩터|program|coding|function|python|bug|typescript/i],
    ['decision', /비교|결정|추천|대안|고르|선택|어느|장단점|비용|compare|decid|versus|\bvs\b/i],
    ['data', /시각화|표로|차트|통계|데이터|그래프|추세|분석|csv|chart|visualiz/i],
    [
      'document',
      /(?<![가-힣])글(?:쓰기|감|귀|자|을|은|이|도|\s|$)|문서|문구|카피|소개문|소개|이메일|메일|편지|블로그|칼럼|기사|에세이|보고서|초안|공지|write|essay|email|draft/i,
    ],
    ['plan', /제품|서비스|기획|로드맵|계획|명세|시나리오|기능|plan|specification|prd/i],
  ]
  return patterns.find(([, pattern]) => pattern.test(prompt))?.[0] ?? 'idea'
}
export const activeRound = (s: Workspace) => s.rounds.find((r) => r.id === s.active) ?? s.rounds.at(-1)
// Workbench lists are immutable snapshots. Reuse lookups during graph, history and comparison renders.
const tickets = new WeakMap<Job[], { length: number; map: Map<string, Job> }>()
export function runFor(jobs: Job[], ticket?: string) {
  if (!ticket) return
  let entry = tickets.get(jobs)
  if (!entry || entry.length !== jobs.length) {
    const map = new Map<string, Job>()
    for (const j of jobs) {
      const id = ticketOf(j)
      if (id && !map.has(id)) map.set(id, j)
    }
    entry = { length: jobs.length, map }
    tickets.set(jobs, entry)
  }
  return entry.map.get(ticket)
}
export const contentOf = (c: Candidate, jobs: Job[]) => c.content ?? runFor(jobs, c.ticket)?.result?.artifact
export const titleOf = (c: Candidate, jobs: Job[]) =>
  contentOf(c, jobs)?.title ?? runFor(jobs, c.ticket)?.caption
const roundIndex = new WeakMap<Round[], Map<string, Candidate>>()
export function byId(s: Workspace, id?: string) {
  if (!id) return
  let map = roundIndex.get(s.rounds)
  if (!map) {
    map = new Map()
    for (const r of s.rounds) for (const c of r.candidates) map.set(c.id, c)
    roundIndex.set(s.rounds, map)
  }
  return map.get(id)
}
export function visibleTickets(s: Workspace, round = activeRound(s)) {
  const wanted = new Set<string>()
  const add = (ticket?: string) => {
    if (ticket) wanted.add(ticket)
  }
  if (!round) return wanted
  for (const c of round.candidates) {
    add(c.ticket)
    add(c.buildTicket)
    add(c.appliedTicket)
  }
  for (const m of round.chat ?? []) add(m.ticket)
  for (const id of new Set([...s.selection, ...round.parents])) add(byId(s, id)?.ticket)
  return wanted
}
export function availableSelections(s: Workspace, jobs: Job[]) {
  return s.selection.flatMap((id) => {
    const c = byId(s, id)
    const artifact = c && contentOf(c, jobs)
    return c && !c.rejected && artifact ? [{ id, artifact }] : []
  })
}

const angles: Record<Format, string[]> = {
  idea: [
    '사용자가 지금 하는 일에서 가장 큰 불편 한 가지 제거',
    '출발 가정을 뒤집은 낯선 선택',
    '반복할수록 가치가 쌓이는 방식',
  ],
  plan: [
    '첫 60초에 가치를 보여주는 최소 흐름',
    '반복 사용자가 빠르게 끝내는 작업 중심 흐름',
    '근본 원인을 다른 각도로 해결하는 제품',
  ],
  prototype: [
    '한 번에 한 결정만 하는 집중형 화면',
    '모든 상태를 한눈에 비교하고 즉시 조작하는 작업대',
    '기존 화면 문법을 바꾸는 직접 조작 중심의 대안',
  ],
  document: [
    '구체적인 한 장면으로 시작하는 짧고 친근한 글',
    '핵심 결론과 근거가 먼저 보이는 명료한 글',
    '예상 밖의 관점을 끝에 연결하는 이야기',
  ],
  decision: [
    '가장 중요하게 고려할 기준과 그에 따른 선택',
    '유지 부담과 기회 비용을 고려한 선택',
    '기본 전제와 반대 사례를 검토한 선택',
  ],
  research: [
    '직접 확인한 원자료와 핵심 사실',
    '관점이 엇갈리는 지점과 이유',
    '아직 확인할 수 없는 주장과 검증 방법',
  ],
  data: ['추세와 변화의 크기', '집단별 차이와 이상치', '구성과 비율, 분모가 달라지는 지점'],
  code: [
    '현재 구조에서 변경이 가장 작은 구현',
    '테스트와 유지보수에 유리한 독립적인 구현',
    '사용 단계와 자원 소비를 줄인 구현',
  ],
  image: [
    '피사체와 핵심 메시지를 중앙에 강조하는 미니멀 구도',
    '이야기와 분위기가 드러나는 에디토리얼·장면 중심 구도',
    '대담한 색감과 기하학 대비로 시선을 끄는 그래픽 스타일',
  ],
  diagram: [
    '핵심 흐름과 단계만 한눈에 보이는 간결한 흐름도',
    '주체별 역할과 상호작용이 드러나는 시퀀스·구획 구조도',
    '예외 경로와 의사결정 분기까지 포함한 상세 구조도',
  ],
  slide: [
    '핵심 결론을 첫 장에 배치하는 임원 보고형 구성',
    '문제 제기에서 해결과 근거로 이어지는 스토리텔링 구성',
    '수치와 비교표를 중심으로 설득하는 데이터 중심 구성',
  ],
}
export const roleNames: Record<Role, string> = {
  planner: '기획자',
  designer: '디자이너',
  developer: '개발자',
  reviewer: '검토자',
}
export function directions(settings: Settings, format: Format, action?: Action, offset = 0) {
  const count = settings.strategy === 'single' ? 1 : Math.max(1, Math.min(settings.count, 6))
  const base: Role =
    format === 'prototype' || format === 'image' || format === 'slide'
      ? 'designer'
      : format === 'code' || format === 'diagram'
        ? 'developer'
        : 'planner'
  const roles: Role[] = ['planner', 'designer', 'developer', 'reviewer']
  return Array.from({ length: count }, (_, i) => {
    const role: Role =
      settings.strategy === 'team'
        ? roles[i % 4]
        : settings.strategy === 'opposing' && i === 1
          ? 'reviewer'
          : base
    let angle = [
      ...angles[format],
      '제한된 시간·예산에서의 현실적인 해법',
      '접근성을 우선한 해법',
      '아주 다른 비유에서 출발한 해법',
    ][i]
    if (settings.strategy === 'single') angle = '요청의 핵심을 정확히 반영한 하나의 완성안'
    if (settings.strategy === 'team') angle = roleNames[role] + ' 관점에서 ' + angle
    if (settings.strategy === 'models') angle = '같은 조건으로 독립적인 최선의 결과를 제시'
    if (settings.strategy === 'opposing')
      angle =
        i === 0
          ? '사용자의 전제를 채택한 최선의 방향'
          : i === 1
            ? '가장 강한 반론에 근거한 정반대의 대안'
            : '다른 문제 정의. ' + angle
    if (settings.strategy === 'converge')
      angle = [
        '정보량만 변경하고 동작·스타일 유지',
        '조작 단계만 변경하고 정보량 유지',
        '어조만 변경하고 내용·구성 유지',
        '비용만 최소화',
        '예외 상황만 개선',
        '한 요소만 섬세하게 개선',
      ][i]
    if (action === 'other' || action === 'rethink') {
      const approaches =
        action === 'rethink'
          ? [
              '이 문제에서 당연하게 여기는 기본 전제를 하나 뒤집어 처음부터 다시 설계',
              '가장 마지막에 이뤄지는 행동부터 거꾸로 문제 구조를 재정의',
              '사용자가 직접 결정하는 일과 자동으로 처리하는 일의 경계를 반대로 설정',
              '사용자의 시간이나 입력을 절반 이하로 줄이는 최소 구조로 재정의',
              '주요 대상이 아닌 처음 접하는 사람의 관점에서 문제 자체를 다시 정의',
              '전혀 다른 분야에서 검증된 원리를 가져와 문제를 새롭게 해석',
              '당연하다고 여겼던 중간 단계를 통째로 없애는 방식으로 재구성',
              '가장 자주 발생하는 실패 상황을 출발점으로 핵심 구조를 설계',
              '한꺼번에 끝내야 한다는 전제를 깨고 중단·재개가 자연스러운 구조로 재설계',
              '필수라고 여겼던 자원이 전혀 없을 때도 성립하는 방식으로 재정의',
              '결과물을 먼저 제시하고 배경과 절차를 뒤로 미루는 구조로 전환',
              '기존 도구와 습관을 바꾸지 않고 문제의 목표만 다르게 설정',
            ]
          : [
              '이미 본 결과의 공통 전제를 하나 찾아 없애고 다시 설계',
              '가장 마지막에 이뤄지는 행동부터 거꾸로 구성',
              '사용자가 직접 결정하는 일과 자동으로 처리하는 일을 반대로 배치',
              '사용자의 시간이나 입력을 절반으로 줄이는 가장 작은 대안',
              '주요 사용자가 아닌 처음 온 사람의 관점에서 방법을 다시 정의',
              '다른 분야에서 검증할 수 있는 구체적인 방법을 옮겨 보기',
              '문제를 해결하려던 단계를 통째로 없애는 대안',
              '자주 생기는 실패 상황을 출발점으로 핵심 경험 재설계',
              '한꺼번에 끝내던 일을 중단했다 이어서 하기 쉽게 재구성',
              '필수라고 여겼던 자원을 구할 수 없을 때도 작동하는 대안',
              '결과물을 먼저 보여주고 필요할 때에만 배경을 제공하는 방식',
              '기존 도구와 습관을 최대한 유지하며 결과를 바꾸는 방법',
            ]
      // An offset belongs to the current branch. A different batch size should
      // never spend the next request on a direction that batch just viewed.
      const slot = offset + (settings.strategy === 'models' ? 0 : i)
      const axis = approaches[slot % approaches.length]
      const lenses = angles[format]
      const turn = Math.floor(slot / approaches.length)
      const lens = turn ? ' · ' + lenses[(turn - 1 + (slot % approaches.length)) % lenses.length] : ''
      const alt = (action === 'rethink' ? '먼저 새로운 문제를 정의하고 ' : '') + axis + lens
      if (settings.strategy === 'team') angle = roleNames[role] + ' 관점에서 ' + alt
      else if (settings.strategy === 'opposing')
        angle =
          i === 0
            ? '사용자의 전제를 채택한 최선의 방향 · ' + alt
            : i === 1
              ? '가장 강한 반론에 근거한 정반대의 대안 · ' + alt
              : '다른 문제 정의 · ' + alt
      else if (settings.strategy === 'converge') angle = angle + ' · ' + alt
      else angle = alt
    }
    const route =
      settings.strategy === 'models'
        ? [settings.route, ...settings.alternatives][i]
        : (settings.roles[role] ?? settings.route)
    return { role, angle, route }
  })
}
export const forgets = (action: Action) => ['reset', 'rethink', 'keep'].includes(action)
export function createRound(
  s: Workspace,
  args: {
    action: Action
    format: Format
    text: string
    jobs: Job[]
    uploads?: Attachment[]
    urls?: string[]
    search?: boolean
    keepIds?: string[]
    preferences?: string[]
    settings?: Settings
    sourceConsent?: boolean
    parentIds?: string[]
    angles?: string[]
  },
): { state: Workspace; round: Round; payloads: Generation[] } {
  const { action, format, jobs } = args
  const clear = forgets(action)
  const curr = activeRound(s)
  const config = args.settings ?? s.settings
  const discussion = action === 'discuss'
  const settings =
    discussion || action === 'propose'
      ? { ...config, strategy: 'single' as const, count: 1, blind: false }
      : config
  const prev = clear || action === 'new' || action === 'propose' ? undefined : curr
  if (discussion && (!prev || !args.text.trim())) throw new Error('질문과 탐색 주제를 확인하세요.')
  const goal = prev?.goal ?? args.text.trim()
  const change = prev ? args.text.trim() : ''
  const pins = action === 'reset' ? [] : clear ? s.pins.filter((p) => args.keepIds?.includes(p.id)) : s.pins
  if (!goal && !pins.length) throw new Error('새로 시작할 요청을 입력하거나 남길 요소를 선택해 주세요.')
  const candidates = prev?.candidates ?? []
  const excludeCurrent =
    action === 'other'
      ? candidates.flatMap((c) => {
          const a = contentOf(c, jobs)
          return a ? [a.title + ' — ' + a.summary.slice(0, 500)] : []
        })
      : []
  const excluded = clear
    ? []
    : Array.from(new Set([...s.excluded.filter((item) => !excludeCurrent.includes(item)), ...excludeCurrent]))
  const payloadExcluded = excluded.slice(-80)
  const decisions = clear ? [] : s.decisions
  const context = clear || !settings.autoPersonalize ? [] : Array.from(new Set(args.preferences ?? []))
  const projectFiles = !clear && args.sourceConsent ? s.sourceContext : undefined
  const explicit = [...new Set(args.parentIds ?? s.selection)]
  const ids =
    clear || action === 'new' || action === 'other'
      ? []
      : explicit.length || action === 'mix'
        ? explicit
        : candidates
            .filter((c) => !c.rejected && contentOf(c, jobs))
            .slice(0, 1)
            .map((c) => c.id)
  const parents = availableSelections({ ...s, selection: ids }, jobs).map(({ id, artifact: a }) => ({
    id,
    title: a.title,
    summary: a.summary,
    markdown: a.markdown,
    files: a.files,
    ...(a.table ? { table: a.table } : {}),
    sources: a.sources,
    ...(a.media?.length ? { media: a.media } : {}),
    ...(a.diagram ? { diagram: a.diagram } : {}),
    ...(a.slides?.length ? { slides: a.slides } : {}),
  }))
  if (
    action === 'mix' &&
    new Set([...parents.map((p) => p.id), ...pins.map((p) => p.candidateId).filter(Boolean)]).size < 2
  )
    throw new Error('조합할 후보를 두 개 이상 선택해 주세요.')
  if (['branch', 'implement', 'repair'].includes(action) && !parents.length)
    throw new Error('바탕으로 삼을 후보를 선택해 주세요.')
  const offset = prev?.nextAlternative ?? 0
  const ds = directions(settings, format, action, offset)
  if (args.angles) {
    for (const [index, d] of ds.entries()) {
      const angle = args.angles[index]?.trim()
      if (angle) d.angle = angle
    }
  }
  if (settings.blind && ds.length > 1) {
    for (let i = ds.length - 1; i > 0; i--) {
      const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1)
      const tmp = ds[i]
      ds[i] = ds[j]
      ds[j] = tmp
    }
  }
  const ancestry = parents.map((p) => p.id)
  if (action === 'mix' || action === 'keep') {
    for (const pin of pins)
      if (pin.candidateId && !ancestry.includes(pin.candidateId)) ancestry.push(pin.candidateId)
  }
  const round: Round = {
    id: uid(),
    createdAt: now(),
    action,
    goal,
    change,
    format,
    strategy: settings.strategy,
    ...(action === 'other'
      ? { nextAlternative: offset + (settings.strategy === 'models' ? 1 : ds.length) }
      : offset
        ? { nextAlternative: offset }
        : {}),
    parents: ancestry,
    candidates: ds.map((d) => ({ id: uid(), ticket: uid(), angle: d.angle, route: d.route })),
    pins,
    excluded,
    decisions,
    context,
    blind: settings.blind,
    uploads: clear ? [] : (args.uploads ?? []),
    urls: clear ? [] : (args.urls ?? []),
    search: args.search ?? false,
    projectFiles,
  }
  const conversation = discussion
    ? prev?.chat?.slice(-4).flatMap((m) => {
        const answer = runFor(jobs, m.ticket)?.result?.artifact?.markdown
        return answer ? [{ question: m.question.slice(0, 6000), answer: answer.slice(0, 8000) }] : []
      })
    : undefined
  const payloads = ds.map(({ route, angle, role }, index): Generation => {
    if (!route?.provider || !route.model) throw new Error('사용할 실행기와 모델을 연결해 주세요.')
    return {
      ...baseJob(settings, discussion ? prev!.id : round.id, round.candidates[index].ticket!, route.via),
      kind: 'generate',
      route,
      conversation,
      goal,
      change,
      action,
      format,
      strategy: settings.strategy,
      angle,
      role,
      count: ds.length,
      pins,
      excluded: payloadExcluded,
      decisions,
      context,
      parents,
      uploads: round.uploads.map((u) => u.id),
      urls: round.urls,
      search: round.search,
      projectFiles,
      sourceConsent: !!projectFiles,
    }
  })
  for (const input of payloads) {
    const valid = jobSchema.safeParse(input)
    if (!valid.success)
      throw new Error(
        '실행할 수 없는 요청입니다. 항목의 값 또는 개수를 확인하세요. (' +
          valid.error.issues[0].path.join(' · ') +
          ')',
      )
    if (new TextEncoder().encode(JSON.stringify(input)).length > 5_800_000)
      throw new Error('선택한 후보의 용량을 줄이세요. 한 요청은 5.8MB까지 가능합니다.')
  }
  if (discussion && prev) {
    const chat = [
      ...(prev.chat ?? []),
      { ticket: payloads[0].ticket, question: change, parents: ancestry, at: now() },
    ]
    const updated = { ...prev, chat }
    return {
      round: updated,
      payloads,
      state: {
        ...s,
        unconfirmed: [...(s.unconfirmed ?? []), dispatch(payloads)],
        rounds: s.rounds.map((r) => (r.id === prev.id ? updated : r)),
      },
    }
  }
  return {
    round,
    payloads,
    state: {
      ...s,
      settings: { ...settings, ...(clear ? { source: undefined, autoPersonalize: false } : {}) },
      sourceContext: clear ? undefined : s.sourceContext,
      active: round.id,
      completed: undefined,
      unconfirmed: [...(s.unconfirmed ?? []), dispatch(payloads)],
      rounds: [...s.rounds, round],
      pins,
      excluded,
      decisions,
      context,
      selection: [],
      draft: '',
      hypothesis: undefined,
    },
  }
}

// Store one consented request per batch until the server acknowledges its tickets.
// Candidate contents are immutable. Retain parent ids here instead of copying whole projects.
export function dispatch(payloads: Generation[]): Dispatch {
  const { parents, ticket: _t, angle: _a, role: _r, route: _m, via: _v, ...request } = payloads[0]
  return {
    request,
    parentIds: parents.map((p) => p.id),
    targets: payloads.map(({ ticket, route, via, role, angle }) => ({ ticket, route, via, role, angle })),
  }
}
export function dispatchFor(s: Workspace, jobs: Job[], ticket: string) {
  const d = s.unconfirmed?.find((x) => x.targets.some((t) => t.ticket === ticket))
  if (!d) throw new Error('원래 요청을 확인할 수 없습니다. 새 계획을 작성해 주세요.')
  const parent = d.parentIds.map((id) => {
    const c = byId(s, id)
    const a = c && contentOf(c, jobs)
    if (!a) throw new Error('원본 후보를 확인할 수 없습니다.')
    return {
      id,
      title: a.title,
      summary: a.summary,
      markdown: a.markdown,
      files: a.files,
      ...(a.table ? { table: a.table } : {}),
      sources: a.sources,
      ...(a.media?.length ? { media: a.media } : {}),
      ...(a.diagram ? { diagram: a.diagram } : {}),
      ...(a.slides?.length ? { slides: a.slides } : {}),
    }
  })
  const p = jobSchema.parse({ ...d.request, ...d.targets.find((t) => t.ticket === ticket), parents: parent })
  if (p.kind !== 'generate') throw new Error('이 작업은 복구할 수 없습니다.')
  return p
}
export function acknowledge(
  s: Workspace,
  accepted: string[],
  errors: Record<string, string> = {},
): Workspace {
  const ids = new Set(accepted)
  const unconfirmed = s.unconfirmed?.flatMap((d) => {
    const targets = d.targets.filter((t) => !ids.has(t.ticket))
    return targets.length ? [{ ...d, targets }] : []
  })
  return {
    ...s,
    unconfirmed,
    rounds: s.rounds.map((r) => ({
      ...r,
      candidates: r.candidates.map((c) => {
        if (!c.ticket || (!ids.has(c.ticket) && !errors[c.ticket])) return c
        return { ...c, submitError: ids.has(c.ticket) ? undefined : errors[c.ticket] }
      }),
    })),
  }
}
export function baseJob(settings: Settings, explorationId: string, ticket: string, via = settings.via) {
  const budget = settings.budget ? { ...settings.budget, explorationId } : undefined
  return {
    version: 1 as const,
    ticket,
    explorationId,
    via,
    limits: {
      timeoutSec: settings.timeoutSec,
      maxTokens: settings.maxTokens,
      maxCostUsd: settings.budget?.maxCostUsd
        ? settings.budget.maxCostUsd / Math.max(settings.count, 1)
        : undefined,
    },
    budget,
  }
}

export const DEFAULT_IMAGE_TOKENS = 1_200

/**
 * Calibrated token estimator differentiating ASCII/Latin (~0.25 tokens/char)
 * from CJK and other non-ASCII scripts (~0.75 tokens/char).
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let latinChars = 0
  let nonAsciiChars = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x024f) latinChars++
    else nonAsciiChars++
  }
  return Math.ceil(latinChars * 0.25 + nonAsciiChars * 0.75)
}

function decodeBase64Prefix(data: string, maxBytes: number): Uint8Array | undefined {
  try {
    const maxChars = Math.ceil(maxBytes / 3) * 4
    const slice = data.slice(0, maxChars)
    const aligned = slice.slice(0, slice.length - (slice.length % 4))
    if (!aligned) return undefined
    const bin = atob(aligned)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes
  } catch {
    return undefined
  }
}

function asciiAt(bytes: Uint8Array, start: number, end: number): string {
  let out = ''
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i])
  return out
}

function rasterDimensions(data: string, mimeType: string): { width: number; height: number } | undefined {
  const bytes = decodeBase64Prefix(data, 65_536)
  if (!bytes || bytes.length < 10) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (mimeType === 'image/png' && bytes.length >= 24 && view.getUint32(0, false) === 0x89504e47) {
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    if (width > 0 && height > 0) return { width, height }
  }
  if (mimeType === 'image/gif' && bytes.length >= 10 && asciiAt(bytes, 0, 3) === 'GIF') {
    const width = view.getUint16(6, true)
    const height = view.getUint16(8, true)
    if (width > 0 && height > 0) return { width, height }
  }
  if (
    mimeType === 'image/webp' &&
    bytes.length >= 30 &&
    asciiAt(bytes, 0, 4) === 'RIFF' &&
    asciiAt(bytes, 8, 12) === 'WEBP'
  ) {
    const chunk = asciiAt(bytes, 12, 16)
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = view.getUint16(26, true) & 0x3fff
      const height = view.getUint16(28, true) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = view.getUint32(21, true)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    }
  }
  if (mimeType === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) break
      const marker = bytes[offset + 1]
      if (marker === 0xd9 || marker === 0xda) break
      const len = view.getUint16(offset + 2, false)
      if (len < 2) break
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = view.getUint16(offset + 5, false)
        const width = view.getUint16(offset + 7, false)
        if (width > 0 && height > 0) return { width, height }
        break
      }
      offset += 2 + len
    }
  }
  return undefined
}

export function estimateImageTokens(
  images: number | ReadonlyArray<{ data: string; mimeType: string }>,
): number {
  if (typeof images === 'number') {
    return Math.max(0, Math.floor(images)) * DEFAULT_IMAGE_TOKENS
  }
  let total = 0
  for (const img of images) {
    const dims = rasterDimensions(img.data, img.mimeType)
    if (!dims) {
      total += DEFAULT_IMAGE_TOKENS
      continue
    }
    const scale = Math.min(1, 1568 / Math.max(dims.width, dims.height))
    const w = Math.max(1, Math.round(dims.width * scale))
    const h = Math.max(1, Math.round(dims.height * scale))
    const areaTokens = Math.ceil((w * h) / 750)
    const tileTokens = Math.ceil(w / 512) * Math.ceil(h / 512) * 170 + 85
    total += Math.max(258, Math.min(2_400, Math.max(areaTokens, tileTokens)))
  }
  return total
}

export function estimateTokens(gen: Generation): number {
  const { version: _v, limits: _l, estimate: _e, ...body } = gen
  return estimateTextTokens(JSON.stringify(body))
}
export function setFocus(s: Workspace, id: string): Workspace {
  const r = s.rounds.find((v) => v.id === id)
  if (!r) return s
  return {
    ...s,
    active: id,
    selection: [],
    draft: '',
    hypothesis: undefined,
    pins: r.pins,
    decisions: r.decisions,
    excluded: r.excluded,
    context: r.context,
    sourceContext: r.projectFiles,
    settings: { ...s.settings, source: r.projectFiles?.source, autoPersonalize: false },
  }
}
export function patchWorkspace(s: Workspace, change: Partial<Workspace>): Workspace {
  let state = { ...s, ...change }
  const { pins, decisions, context, excluded } = state
  const sync = ['pins', 'decisions', 'context', 'excluded'].some((key) => key in change)
  if (sync) {
    const changed =
      JSON.stringify([pins, decisions, context, excluded]) !==
      JSON.stringify([s.pins, s.decisions, s.context, s.excluded])
    if (changed)
      state = flagRelated(
        state,
        activeRound(s)?.candidates.map((c) => c.id) ?? [],
        '앞선 탐색의 조건이 변경됐습니다.',
      )
    state.rounds = state.rounds.map((r) =>
      r.id === state.active ? { ...r, pins, decisions, context, excluded } : r,
    )
  }
  return state
}
export function mark(s: Workspace, id: string, change: Partial<Candidate>): Workspace {
  return {
    ...s,
    rounds: s.rounds.map((r) =>
      !r.candidates.some((c) => c.id === id)
        ? r
        : { ...r, candidates: r.candidates.map((c) => (c.id === id ? { ...c, ...change } : c)) },
    ),
  }
}
export function reject(s: Workspace, id: string, jobs: Job[], reason = ''): Workspace {
  const c = byId(s, id)
  const a = c && contentOf(c, jobs)
  if (!a) return s
  const entry = [a.title, a.summary.slice(0, 700), reason.slice(0, 2000)].filter(Boolean).join(' — ')
  return patchWorkspace(
    mark(s, id, { rejected: true, reason: entry, notes: reason, selected: false, decision: undefined }),
    {
      completed: s.completed?.candidateId === id ? undefined : s.completed,
      decisions: s.decisions.filter((d) => d !== c.decision),
      selection: s.selection.filter((k) => k !== id),
      excluded: [...new Set([...s.excluded, entry])],
      hypothesis: '다음 제안에서는 같은 전제를 유지할지부터 다시 확인해 보세요.',
    },
  )
}
export function editVersion(
  s: Workspace,
  from: Candidate,
  artifact: Artifact,
  change = '직접 수정',
  format?: Format,
) {
  const prev = s.rounds.find((r) => r.candidates.some((c) => c.id === from.id))
  if (!prev) throw new Error('원본을 찾지 못했습니다.')
  const id = uid()
  const round: Round = {
    ...prev,
    id,
    review: undefined,
    chat: undefined,
    followUp: undefined,
    pairReview: undefined,
    action: 'edit',
    change,
    createdAt: now(),
    parents: [from.id],
    format: format ?? prev.format,
    candidates: [{ id: uid(), angle: change, content: artifact, route: from.route }],
    pins: s.pins,
    decisions: s.decisions,
    excluded: s.excluded,
    context: s.context,
  }
  const adjusted = flagRelated(s, [from.id], '바탕으로 삼은 결과의 새 버전이 있습니다.')
  return {
    ...adjusted,
    active: id,
    completed: undefined,
    rounds: [...adjusted.rounds, round],
    selection: [],
    draft: '',
  }
}
export function pin(s: Workspace, p: Omit<Constraint, 'id'>): Workspace {
  const exists = s.pins.find((v) => v.value === p.value && v.element?.selector === p.element?.selector)
  if (!exists && s.pins.length >= 50) throw new Error('고정은 최대 50개까지 가능합니다.')
  return patchWorkspace(s, {
    pins: exists ? s.pins.filter((v) => v !== exists) : [...s.pins, { ...p, id: uid() }],
  })
}
export function markdownFor(a: Artifact) {
  return [
    '# ' + a.title,
    a.summary,
    a.markdown,
    ...a.parts.map((p) => '## ' + p.label + '\n\n' + p.value),
    ...(a.table
      ? [
          '| ' +
            a.table.columns.join(' | ') +
            ' |\n|' +
            a.table.columns.map(() => ' --- ').join('|') +
            '|\n' +
            a.table.rows.map((r) => '| ' + r.join(' | ') + ' |').join('\n'),
        ]
      : []),
    ...(a.diagram ? ['```' + a.diagram.kind + '\n' + a.diagram.code + '\n```'] : []),
    ...(a.slides?.length
      ? a.slides.map(
          (slide, idx) =>
            `## ${idx + 1}. ${slide.title}\n\n${slide.body}` +
            (slide.notes ? `\n\n> 발표자 노트: ${slide.notes}` : ''),
        )
      : []),
    ...(a.media?.length
      ? a.media.map((m) => `![${m.alt}](${m.src})` + (m.prompt ? `\n\n> 프롬프트: ${m.prompt}` : ''))
      : []),
    ...a.sources.map((c) => '- ' + c.title + ' <' + c.url + '>'),
  ]
    .filter(Boolean)
    .join('\n\n')
}
export function handoff(s: Workspace, a: Artifact) {
  const round = activeRound(s)
  return [
    round && [formats[round.format], actions[round.action]].join(' · '),
    round?.goal,
    round?.change,
    markdownFor(a),
    ...[
      ['유지할 조건', s.pins.map((p) => p.label + ' — ' + p.value)],
      ['확정한 결정', s.decisions],
      ['제외한 방향', s.excluded],
    ].map(([k, v]) => (v.length ? '## ' + k + '\n' + (v as string[]).map((t) => '- ' + t).join('\n') : '')),
  ]
    .filter(Boolean)
    .join('\n\n')
}
export function pendingImpact(s: Workspace, id: string | string[]): string[] {
  // Acyclic, append-only creation order permits a single forward pass.
  const seen = new Set(Array.isArray(id) ? id : [id])
  const impacted: string[] = []
  for (const r of s.rounds)
    if (r.parents.some((id) => seen.has(id))) {
      impacted.push(r.id)
      for (const c of r.candidates) seen.add(c.id)
    }
  return impacted
}
export function flagRelated(s: Workspace, id: string[], reason: string): Workspace {
  const stale = new Set(pendingImpact(s, id))
  return stale.size
    ? { ...s, rounds: s.rounds.map((r) => (stale.has(r.id) ? { ...r, review: reason } : r)) }
    : s
}
export function confirmCandidate(s: Workspace, c: Candidate, a: Artifact, reason: string): Workspace {
  const message = [a.title, a.summary, reason.trim()].filter(Boolean).join(' — ').slice(0, 7600)
  const round = activeRound(s)
  if (!round || !round.candidates.some((v) => v.id === c.id && !v.rejected))
    throw new Error('선택한 결과를 다시 확인하세요.')
  const replaced = new Set(round.candidates.map((v) => v.decision).filter(Boolean))
  const next = patchWorkspace(s, {
    selection: [c.id],
    decisions: [...new Set([...s.decisions.filter((d) => !replaced.has(d)), message])],
    completed: { candidateId: c.id, at: now() },
  })
  return {
    ...next,
    rounds: next.rounds.map((r) =>
      r.id === round.id
        ? {
            ...r,
            candidates: r.candidates.map((v) =>
              v.id === c.id
                ? { ...v, notes: reason, selected: true, decision: message }
                : { ...v, selected: false, decision: undefined },
            ),
          }
        : r,
    ),
  }
}
export function versionedPayload(p: Payload) {
  return { payload: p, idempotencyKey: p.ticket }
}

export {
  pairOrder,
  answerPair,
  newReview,
  reviewScores,
  stillCurrent,
  recordReview,
  expectedPairCount,
  nextPair,
  joinCandidate,
  detectCycles,
  championCandidates,
} from './match.ts'
