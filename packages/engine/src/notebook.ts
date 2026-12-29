import {
  actions,
  formats,
  type Round,
  type Job,
  type Workspace,
  type Project,
  type FollowUp,
} from '@idk/contracts'
import { titleOf, runFor } from './index.ts'
import { pairOrder, reviewScores, stillCurrent } from './match.ts'

export function recordFollowUp(s: Workspace, roundId: string, next: FollowUp): Workspace {
  const note = next.note.trim()
  const items = next.items.map((v) => ({ ...v, label: v.label.trim() })).filter((v) => v.label)
  if (
    !s.rounds.some((r) => r.id === roundId) ||
    note.length > 4000 ||
    items.length > 30 ||
    items.some((i) => i.label.length > 300)
  )
    throw new Error('탐색과 작업 노트를 확인하세요.')
  const followUp = note || items.length ? { note, items } : undefined
  return { ...s, rounds: s.rounds.map((r) => (r.id === roundId ? { ...r, followUp } : r)) }
}
const stages = {
  succeeded: '완료',
  failed: '실패',
  queued: '대기 중',
  running: '실행 중',
  cancelled: '취소됨',
  unknown: '미확인',
}
const results = { passed: '통과', failed: '실패', skipped: '건너뜀', unknown: '미확인' }
const votes = { left: '1번', right: '2번', both: '둘 다', neither: '둘 다 아님', skip: '보류' }
const escapeLine = (text: string) =>
  text
    .replace(/[ \t]+/g, ' ')
    .trim()
    .replace(/[\\\x60*_[\]<>|~]/g, '\\$&')
    .replace(/^([#-])/, '\\$1')
const line = (text: string) => escapeLine(text.replace(/\s+/g, ' '))
const block = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(escapeLine)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
const letter = (index: number) => String.fromCharCode(65 + index)

/** A personal record, never used as model context. Omit source paths, payloads and check logs. */
export function notebook(p: Pick<Project, 'state' | 'title'>, r: Round, jobs: Job[]) {
  const s = p.state
  const active = r.id === s.active
  const conditions = active ? s : r
  const position = s.rounds.findIndex((v) => v.id === r.id) + 1
  const review = r.pairReview
  const allById = new Map<string, { label: string; title: string; roundPos: number; key: string }>()
  for (let ri = 0; ri < s.rounds.length; ri++) {
    const round = s.rounds[ri]
    for (let ci = 0; ci < round.candidates.length; ci++) {
      const c = round.candidates[ci]
      if (c.rejected) continue
      const k = letter(ci)
      allById.set(c.id, {
        key: round.id === r.id ? k : `${ri + 1}차 ${k}`,
        label: round.id === r.id ? k : `${ri + 1}차 ${k}`,
        title: titleOf(c, jobs) ?? c.angle,
        roundPos: ri + 1,
      })
    }
  }
  const currentIds = r.candidates.filter((c) => !c.rejected).map((c) => c.id)
  const roundCandidateIds = new Set(r.candidates.map((c) => c.id))
  const isCrossRound = Boolean(review?.ids.some((id) => !roundCandidateIds.has(id)))
  const validReview =
    review &&
    (isCrossRound
      ? review.ids.length >= 2 && review.ids.every((id) => allById.has(id))
      : stillCurrent(review, currentIds))
  const scores = validReview && review ? reviewScores(review) : []
  const rows = r.candidates.map((c, i) => {
    const name = titleOf(c, jobs) ?? c.angle
    const feedback = s.evaluations?.findLast((v) => v.candidateId === c.id)
    const score = scores.find((v) => v.id === c.id)
    const build = runFor(jobs, c.buildTicket)
    const applied = runFor(jobs, c.appliedTicket)
    const job = runFor(jobs, c.ticket)
    const label = c.rejected
      ? '제외'
      : c.selected && c.decision && conditions.decisions.includes(c.decision)
        ? '확정'
        : active && s.selection.includes(c.id)
          ? '선택'
          : !c.content && job?.status !== 'succeeded'
            ? job
              ? stages[job.status]
              : '결과 없음'
            : '후보'
    return { id: c.id, name, key: letter(i), label, feedback, score, build, applied, reason: c.notes }
  })
  const lines = [
    '# ' + line(p.title) + ' · 작업 노트',
    position + '차 탐색 · ' + formats[r.format] + ' · ' + actions[r.action],
    block(r.goal),
    r.change ? block(r.change) : '',
    r.review ? '재검토 필요 · ' + line(r.review) : '',
  ]
  function section(title: string, items: string[]) {
    if (items.length) lines.push('## ' + title, items.map((v) => '- ' + line(v)).join('\n'))
  }
  if (r.followUp) {
    lines.push('## 다음에 이어서 할 일', block(r.followUp.note))
    if (r.followUp.items.length)
      lines.push(
        '### 직접 확인한 목록',
        r.followUp.items.map((v) => '- [' + (v.done ? 'x' : ' ') + '] ' + line(v.label)).join('\n'),
      )
  }
  section('확정한 결정', conditions.decisions)
  section(
    '고정한 요소',
    conditions.pins.map((pin) => pin.label + ' — ' + pin.value),
  )
  section('제외한 방향', conditions.excluded)
  lines.push('## 살펴본 결과')
  for (const item of rows) {
    const { score, feedback, build, applied } = item
    lines.push('### ' + item.key + ' · ' + line(item.name) + ' (' + item.label + ')')
    if (item.reason) lines.push('이유 · ' + block(item.reason))
    if (score) {
      const ratingNote = score.rating !== undefined ? ` · BT 평점 ${Math.round(score.rating)}` : ''
      lines.push('둘씩 고르기 · 비교 ' + score.seen + '회 중 ' + score.chosen + '회 선택' + ratingNote)
    }
    if (feedback)
      lines.push(
        [
          '사용자 평가',
          feedback.useful ? '쓸 만한 결과' : '',
          feedback.unexpected ? '새로운 발견' : '',
          block(feedback.note),
        ]
          .filter(Boolean)
          .join(' · '),
      )
    if (build) {
      lines.push('빌드 · ' + stages[build.status])
      const checks = build.result?.build?.checks
      if (checks?.length)
        lines.push(checks.map((c) => '- ' + line(c.name) + ' · ' + results[c.status]).join('\n'))
      else lines.push('세부 검증 근거 없음')
    }
    if (applied) lines.push('원본 반영 · ' + stages[applied.status])
  }
  if (scores.length && review) {
    const pairs = pairOrder(review.ids)
    const key = (id: string) => rows.find((item) => item.id === id)?.key ?? allById.get(id)?.label ?? '—'
    section(
      '비교 기록',
      review.answers.flatMap((v, i) => {
        const pair: [string, string] | undefined = v.leftId && v.rightId ? [v.leftId, v.rightId] : pairs[i]
        if (!pair) return []
        const [a, b] = pair.map(key)
        const answer = v.choice === 'left' ? a : v.choice === 'right' ? b : votes[v.choice]
        const prefix = v.criterion ? `[${v.criterion}] ` : ''
        return [[prefix + a + ' / ' + b + ' → ' + answer, v.note].filter(Boolean).join(' · ')]
      }),
    )
  }
  return { rows, position, markdown: lines.filter(Boolean).join('\n\n') + '\n' }
}
