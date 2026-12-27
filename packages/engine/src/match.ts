import type { Round, Workspace, PairChoice, PairReview, PairResponse } from '@idk/contracts'

export function pairOrder(ids: string[]) {
  if (ids.length < 2 || ids.length > 6 || new Set(ids).size !== ids.length || ids.some((id) => !id))
    throw new Error('비교할 서로 다른 후보를 2~6개 골라 주세요.')
  const rest = ids.slice(1)
  if (ids.length % 2 === 1) rest.push('')
  const pairs: Array<[string, string]> = []
  // Round robin. No rematches, no early elimination and one turn per candidate per pass.
  for (let r = 0; r < rest.length; r++) {
    const circle = [ids[0], ...rest]
    for (let i = 0; i < circle.length / 2; i++) {
      const a = circle[i],
        b = circle[circle.length - 1 - i]
      if (!a || !b) continue
      // Cycle the left slot so every entry appears on each side equally often (±1).
      const distance = (ids.indexOf(b) - ids.indexOf(a) + ids.length) % ids.length
      pairs.push(distance <= ids.length / 2 ? [a, b] : [b, a])
    }
    rest.unshift(rest.pop()!)
  }
  return pairs
}
export function newReview(ids: string[]): PairReview {
  const order = [...ids]
  pairOrder(order)
  for (let i = order.length - 1; i > 0; i--) {
    const idx = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1)
    ;[order[i], order[idx]] = [order[idx], order[i]]
  }
  return { ids: order, answers: [] }
}
export function stillCurrent(review: PairReview, ids: string[]) {
  return (
    Array.isArray(review.ids) &&
    review.ids.length === ids.length &&
    ids.every((x) => review.ids.includes(x)) &&
    Array.isArray(review.answers) &&
    review.answers.length <= (ids.length * (ids.length - 1)) / 2 &&
    review.answers.every(
      (v) => typeof v?.note === 'string' && ['left', 'right', 'both', 'neither', 'skip'].includes(v.choice),
    )
  )
}
export function answerPair(review: PairReview, choice: PairChoice, note: string): PairReview {
  if (review.answers.length >= pairOrder(review.ids).length) throw new Error('이미 모두 비교했습니다.')
  const next: PairResponse = { choice, note: note.trim().slice(0, 500) }
  return { ...review, answers: [...review.answers, next] }
}
export function recordReview(s: Workspace, round: Round, review: PairReview): Workspace {
  if (s.active !== round.id) throw new Error('다른 탐색으로 이동했습니다.')
  const r = s.rounds.find((item) => item.id === round.id)
  if (!r || review.ids.some((id) => !r.candidates.some((c) => c.id === id && !c.rejected)))
    throw new Error('비교 대상이 변경됐습니다. 후보를 다시 확인하세요.')
  return { ...s, rounds: s.rounds.map((item) => (item.id === r.id ? { ...item, pairReview: review } : item)) }
}
export function reviewScores(review: PairReview) {
  const rows = new Map(review.ids.map((id) => [id, { id, chosen: 0, seen: 0 }]))
  const pairs = pairOrder(review.ids)
  review.answers.forEach(({ choice }, index) => {
    if (!pairs[index] || choice === 'skip') return
    const [left, right] = pairs[index]
    const a = rows.get(left)!,
      b = rows.get(right)!
    a.seen++
    b.seen++
    if (choice === 'both' || choice === 'left') a.chosen++
    if (choice === 'both' || choice === 'right') b.chosen++
  })
  const best = Math.max(...Array.from(rows.values(), (r) => r.chosen))
  return Array.from(rows.values())
    .sort((a, b) => b.chosen - a.chosen)
    .map((row) => ({
      ...row,
      leading: row.chosen > 0 && row.chosen === best,
    }))
}
