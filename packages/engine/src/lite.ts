import type { Action, Candidate, Format, Payload, Round, Settings, Workspace } from '@idk/contracts/lite'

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
    ['app', /a2ui|mcp\s*app|인터랙티브\s*앱|선언적\s*(?:앱|위젯|ui)/i],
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
export const forgets = (action: Action) => ['reset', 'rethink', 'keep'].includes(action)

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

export function pendingImpact(s: Workspace, id: string | string[]): string[] {
  // Acyclic, append-only creation order permits a single forward pass.
  const seen = new Set(Array.isArray(id) ? id : [id])
  const impacted: string[] = []
  for (const r of s.rounds)
    if (r.parents.some((parentId) => seen.has(parentId))) {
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

export function versionedPayload(p: Payload) {
  return { payload: p, idempotencyKey: p.ticket }
}
