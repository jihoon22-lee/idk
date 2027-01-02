import { ticketOf } from '@idk/contracts'
import type { Candidate, Job, PairChoice, PairResponse, PairReview, Round, Workspace } from '@idk/contracts'

const MIN_CANDIDATES = 2
const MAX_CANDIDATES = 16
const MAX_CRITERIA = 12
const VALID_CHOICES = new Set<PairChoice>(['left', 'right', 'both', 'neither', 'skip'])

export type PairScore = {
  id: string
  chosen: number
  seen: number
  wins: number
  ties: number
  losses: number
  neither: number
  skips: number
  rating: number
  leading: boolean
  /** 95% credible interval width on the 0..100 rating scale (hidden during blind voting). */
  ciWidth?: number
  /** Expected Shannon information gain against the strongest remaining unplayed opponent. */
  infoGain?: number
}

export type ChampionCandidate = {
  id: string
  roundId: string
  roundIndex: number
  title: string
}

function validateIds(ids: string[]) {
  if (
    !Array.isArray(ids) ||
    ids.length < MIN_CANDIDATES ||
    ids.length > MAX_CANDIDATES ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || !id)
  )
    throw new Error('비교할 서로 다른 후보를 2~16개 골라 주세요.')
}

function pairKey(a: string, b: string) {
  return a < b ? a + '\0' + b : b + '\0' + a
}

function isAdaptiveReview(review: PairReview): boolean {
  return review.adaptive ?? review.ids.length > 6
}

function resolveAnswerPair(
  review: PairReview,
  answer: PairResponse,
  index: number,
  fallbackPairs?: Array<[string, string]>,
): [string, string] | undefined {
  if (answer.leftId && answer.rightId) return [answer.leftId, answer.rightId]
  const pairs = fallbackPairs ?? pairOrder(review.ids)
  return pairs[index]
}

export function pairOrder(ids: string[]): Array<[string, string]> {
  validateIds(ids)
  const rest = ids.slice(1)
  if (ids.length % 2 === 1) rest.push('')
  const pairs: Array<[string, string]> = []
  // Round robin circle schedule. For 2..6 returns exact balanced round-robin pairs;
  // for 7..16 begins with balanced round-1 pairs and continues cleanly without rematches.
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

export function newReview(ids: string[], opts?: { criteria?: string[]; adaptive?: boolean }): PairReview {
  validateIds(ids)
  const order = [...ids]
  for (let i = order.length - 1; i > 0; i--) {
    const idx = (crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % (i + 1)
    const a = order[i]!
    const b = order[idx]!
    order[i] = b
    order[idx] = a
  }
  let criteria: string[] | undefined
  if (opts?.criteria !== undefined) {
    const cleaned = [...new Set(opts.criteria.map((c) => c.trim()).filter(Boolean))]
    if (cleaned.length > MAX_CRITERIA || cleaned.some((c) => c.length > 200))
      throw new Error('비교 기준은 최대 12개, 각 200자 이내로 지정해 주세요.')
    if (cleaned.length) criteria = cleaned
  }
  const adaptive = opts?.adaptive ?? order.length > 6
  return {
    ids: order,
    answers: [],
    adaptive,
    ...(criteria ? { criteria } : {}),
  }
}

export function stillCurrent(review: PairReview, ids: string[]): boolean {
  if (
    !Array.isArray(ids) ||
    ids.length < MIN_CANDIDATES ||
    ids.length > MAX_CANDIDATES ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || !id)
  )
    return false
  if (
    !review ||
    !Array.isArray(review.ids) ||
    review.ids.length !== ids.length ||
    new Set(review.ids).size !== review.ids.length ||
    !ids.every((x) => review.ids.includes(x))
  )
    return false
  if (!Array.isArray(review.answers) || review.answers.length > (ids.length * (ids.length - 1)) / 2)
    return false
  if (review.adaptive !== undefined && typeof review.adaptive !== 'boolean') return false
  if (
    review.criteria !== undefined &&
    (!Array.isArray(review.criteria) ||
      review.criteria.length > MAX_CRITERIA ||
      review.criteria.some((c) => typeof c !== 'string' || c.length > 200))
  )
    return false
  const idSet = new Set(review.ids)
  return review.answers.every((v) => {
    if (!v || typeof v.note !== 'string' || !VALID_CHOICES.has(v.choice)) return false
    if (v.leftId !== undefined || v.rightId !== undefined) {
      if (
        typeof v.leftId !== 'string' ||
        typeof v.rightId !== 'string' ||
        v.leftId === v.rightId ||
        !idSet.has(v.leftId) ||
        !idSet.has(v.rightId)
      )
        return false
    }
    if (v.criterion !== undefined && (typeof v.criterion !== 'string' || v.criterion.length > 200))
      return false
    return true
  })
}

export function expectedPairCount(review: PairReview): number {
  const n = review.ids.length
  if (n < MIN_CANDIDATES) return 0
  const full = (n * (n - 1)) / 2
  if (!isAdaptiveReview(review)) return full
  return Math.min(full, Math.ceil(n * Math.ceil(Math.log2(n)) * 0.75))
}

function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x)
    return 1 / (1 + z)
  }
  const z = Math.exp(x)
  return z / (1 + z)
}

function binaryEntropy(p: number): number {
  const clamped = Math.max(1e-9, Math.min(1 - 1e-9, p))
  return -clamped * Math.log(clamped) - (1 - clamped) * Math.log(1 - clamped)
}

/** Invert an n×n symmetric positive-definite matrix using Gaussian elimination with partial pivoting. */
function invertMatrix(matrix: Float64Array[]): Float64Array[] | undefined {
  const n = matrix.length
  const aug = Array.from({ length: n }, (_, i) => {
    const row = new Float64Array(2 * n)
    for (let j = 0; j < n; j++) row[j] = matrix[i]![j]!
    row[n + i] = 1
    return row
  })
  for (let col = 0; col < n; col++) {
    let pivot = col
    let best = Math.abs(aug[col]![col]!)
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(aug[row]![col]!)
      if (val > best) {
        best = val
        pivot = row
      }
    }
    if (!Number.isFinite(best) || best < 1e-12) return undefined
    if (pivot !== col) {
      const tmp = aug[col]!
      aug[col] = aug[pivot]!
      aug[pivot] = tmp
    }
    const diag = aug[col]![col]!
    for (let j = col; j < 2 * n; j++) aug[col]![j] = aug[col]![j]! / diag
    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = aug[row]![col]!
      if (factor === 0) continue
      for (let j = col; j < 2 * n; j++) {
        aug[row]![j] = aug[row]![j]! - factor * aug[col]![j]!
      }
    }
  }
  return aug.map((row) => row.slice(n))
}

/** Compute expected information gain (BALD / Laplace approximation) for comparing i vs j. */
export function expectedInfoGain(thetaI: number, thetaJ: number, predictiveVar: number): number {
  const v = Math.max(1e-6, Number.isFinite(predictiveVar) ? predictiveVar : 1)
  const diff = thetaI - thetaJ
  const prob = sigmoid(diff)
  const margProb = sigmoid(diff / Math.sqrt(1 + (Math.PI / 8) * v))
  const c = Math.sqrt((Math.PI * Math.log(2)) / 2)
  const condEntropy = (c * prob * (1 - prob)) / Math.sqrt(Math.max(1e-4, 1 + 0.5 * v))
  const gain = binaryEntropy(margProb) - Math.min(binaryEntropy(margProb), condEntropy)
  return Number.isFinite(gain) && gain > 0 ? gain : 0
}

type RatingPosterior = {
  ratings: Map<string, number>
  ciWidths: Map<string, number>
  theta: Float64Array
  covariance: Float64Array[] | undefined
}

/** Iterative Bradley-Terry MM estimator + Laplace Fisher information covariance (n <= 16). */
function bradleyTerryPosterior(
  ids: string[],
  comparisons: Array<{ left: string; right: string; choice: PairChoice }>,
): RatingPosterior {
  const n = ids.length
  const idx = new Map(ids.map((id, i) => [id, i]))
  const alpha = 0.5
  const wins = new Float64Array(n).fill(alpha)
  const anchorGames = new Float64Array(n).fill(2 * alpha)
  const games = Array.from({ length: n }, () => new Float64Array(n))

  for (const { left, right, choice } of comparisons) {
    if (choice === 'skip') continue
    const i = idx.get(left)
    const j = idx.get(right)
    if (i === undefined || j === undefined || i === j) continue
    const rowI = games[i]!
    const rowJ = games[j]!
    if (choice === 'left') {
      wins[i] = wins[i]! + 1
      rowI[j] = rowI[j]! + 1
      rowJ[i] = rowJ[i]! + 1
    } else if (choice === 'right') {
      wins[j] = wins[j]! + 1
      rowI[j] = rowI[j]! + 1
      rowJ[i] = rowJ[i]! + 1
    } else if (choice === 'both') {
      wins[i] = wins[i]! + 0.75
      wins[j] = wins[j]! + 0.75
      rowI[j] = rowI[j]! + 1
      rowJ[i] = rowJ[i]! + 1
      anchorGames[i] = anchorGames[i]! + 0.25
      anchorGames[j] = anchorGames[j]! + 0.25
    } else if (choice === 'neither') {
      anchorGames[i] = anchorGames[i]! + 0.25
      anchorGames[j] = anchorGames[j]! + 0.25
    }
  }

  const strength = new Float64Array(n).fill(1)
  const next = new Float64Array(n)
  for (let iter = 0; iter < 50; iter++) {
    let maxDelta = 0
    for (let i = 0; i < n; i++) {
      const si = strength[i]!
      let denom = anchorGames[i]! / (si + 1)
      const rowI = games[i]!
      for (let j = 0; j < n; j++) {
        const gij = rowI[j]!
        if (i !== j && gij > 0) denom += gij / (si + strength[j]!)
      }
      const updated = denom > 0 ? wins[i]! / denom : 1
      const nextVal = Number.isFinite(updated) && updated > 0 ? updated : 1
      next[i] = nextVal
      maxDelta = Math.max(maxDelta, Math.abs(nextVal - si))
    }
    strength.set(next)
    if (maxDelta < 1e-9) break
  }

  const theta = new Float64Array(n)
  const hessian = Array.from({ length: n }, () => new Float64Array(n))
  const lambda = 0.5
  for (let i = 0; i < n; i++) {
    const si = Math.max(1e-6, strength[i]!)
    theta[i] = Math.log(si)
    const pAnchor = sigmoid(theta[i]!)
    hessian[i]![i] = lambda + anchorGames[i]! * pAnchor * (1 - pAnchor)
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const gij = games[i]![j]!
      if (gij <= 0) continue
      const pij = sigmoid(theta[i]! - theta[j]!)
      const info = gij * pij * (1 - pij)
      hessian[i]![i] = hessian[i]![i]! + info
      hessian[j]![j] = hessian[j]![j]! + info
      hessian[i]![j] = hessian[i]![j]! - info
      hessian[j]![i] = hessian[j]![i]! - info
    }
  }
  const covariance = invertMatrix(hessian)

  const ratings = new Map<string, number>()
  const ciWidths = new Map<string, number>()
  for (let i = 0; i < n; i++) {
    const id = ids[i]!
    const si = strength[i]!
    const score = (100 * si) / (1 + si)
    ratings.set(id, Math.round(Math.max(0, Math.min(100, score)) * 10) / 10)
    const varI = covariance ? Math.max(0, covariance[i]![i]!) : 1
    const sd = Math.sqrt(varI)
    const lo = 100 * sigmoid(theta[i]! - 1.96 * sd)
    const hi = 100 * sigmoid(theta[i]! + 1.96 * sd)
    const width = Math.round(Math.max(0, Math.min(100, hi - lo)) * 10) / 10
    ciWidths.set(id, Number.isFinite(width) ? width : 50)
  }
  return { ratings, ciWidths, theta, covariance }
}

export function nextPair(review: PairReview): [string, string] | undefined {
  if (review.ids.length < MIN_CANDIDATES || review.ids.length > MAX_CANDIDATES) return undefined
  const adaptive = isAdaptiveReview(review)
  if (adaptive && review.answers.length >= expectedPairCount(review)) return undefined

  const needsFallback = !adaptive || review.answers.some((a) => !a.leftId || !a.rightId)
  const fallbackPairs = needsFallback ? pairOrder(review.ids) : undefined

  const played = new Set<string>()
  const appearances = new Map(review.ids.map((id) => [id, 0]))
  const leftCounts = new Map(review.ids.map((id) => [id, 0]))
  const rightCounts = new Map(review.ids.map((id) => [id, 0]))
  const comparisons: Array<{ left: string; right: string; choice: PairChoice }> = []

  review.answers.forEach((ans, index) => {
    const pair = resolveAnswerPair(review, ans, index, fallbackPairs)
    if (!pair) return
    const [left, right] = pair
    played.add(pairKey(left, right))
    if (appearances.has(left)) {
      appearances.set(left, appearances.get(left)! + 1)
      leftCounts.set(left, leftCounts.get(left)! + 1)
    }
    if (appearances.has(right)) {
      appearances.set(right, appearances.get(right)! + 1)
      rightCounts.set(right, rightCounts.get(right)! + 1)
    }
    comparisons.push({ left, right, choice: ans.choice })
  })

  if (!adaptive) {
    for (const pair of fallbackPairs!) {
      if (!played.has(pairKey(pair[0], pair[1]))) return pair
    }
    return undefined
  }

  const posterior = bradleyTerryPosterior(review.ids, comparisons)
  const { theta, covariance } = posterior
  const balance = (id: string) => leftCounts.get(id)! - rightCounts.get(id)!

  let best: [string, string] | undefined
  let bestScore: [number, number, number, number] | undefined

  const isBetter = (cand: [number, number, number, number], curr: [number, number, number, number]) => {
    for (let k = 0; k < 4; k++) {
      if (cand[k] !== curr[k]) return cand[k]! < curr[k]!
    }
    return false
  }

  for (let i = 0; i < review.ids.length; i++) {
    const a = review.ids[i]!
    for (let j = i + 1; j < review.ids.length; j++) {
      const b = review.ids[j]!
      if (played.has(pairKey(a, b))) continue
      const appA = appearances.get(a)!
      const appB = appearances.get(b)!
      const maxApp = Math.max(appA, appB)
      const sumApp = appA + appB
      const balA = balance(a)
      const balB = balance(b)
      // Prefer placing the more right-heavy candidate on the left; penalize pairs that would push either side past ±1.
      const [left, right] =
        balA < balB
          ? [a, b]
          : balA > balB
            ? [b, a]
            : (review.answers.length + i + j) % 2 === 0
              ? [a, b]
              : [b, a]
      const nextLeftImbalance = Math.abs(balance(left) + 1)
      const nextRightImbalance = Math.abs(balance(right) - 1)
      const sidePenalty = Math.max(nextLeftImbalance, nextRightImbalance) > 1 ? 1 : 0
      const vIJ = covariance
        ? Math.max(1e-6, covariance[i]![i]! + covariance[j]![j]! - 2 * covariance[i]![j]!)
        : 1
      const gain = expectedInfoGain(theta[i]!, theta[j]!, vIJ)
      const tuple: [number, number, number, number] = [
        sidePenalty,
        maxApp,
        -Math.round(gain * 1_000_000),
        sumApp,
      ]
      if (!bestScore || isBetter(tuple, bestScore)) {
        bestScore = tuple
        best = [left, right]
      }
    }
  }
  return best
}

export function answerPair(
  review: PairReview,
  choice: PairChoice,
  note: string,
  opts?: { leftId?: string; rightId?: string; criterion?: string; replaceIndex?: number },
): PairReview {
  validateIds(review.ids)
  if (!VALID_CHOICES.has(choice)) throw new Error('올바르지 않은 비교 선택입니다.')
  const cleanNote = note.trim().slice(0, 500)
  const hasCriterionOpt = opts !== undefined && Object.hasOwn(opts, 'criterion')
  const cleanCriterion = opts?.criterion?.trim().slice(0, 200) || undefined
  const idSet = new Set(review.ids)

  if (opts?.replaceIndex !== undefined) {
    const idx = opts.replaceIndex
    if (!Number.isInteger(idx) || idx < 0 || idx >= review.answers.length)
      throw new Error('수정할 비교 항목을 찾을 수 없습니다.')
    const existing = review.answers[idx]!
    const pair =
      opts.leftId && opts.rightId
        ? ([opts.leftId, opts.rightId] as [string, string])
        : resolveAnswerPair(review, existing, idx)
    if (!pair || pair[0] === pair[1] || !idSet.has(pair[0]) || !idSet.has(pair[1]))
      throw new Error('비교 대상이 올바르지 않습니다.')
    const criterion = hasCriterionOpt ? cleanCriterion : existing.criterion
    const updated: PairResponse = {
      choice,
      note: cleanNote,
      leftId: pair[0],
      rightId: pair[1],
      ...(criterion ? { criterion } : {}),
    }
    return {
      ...review,
      answers: review.answers.map((ans, i) => (i === idx ? updated : ans)),
    }
  }

  let pair: [string, string] | undefined
  if (opts?.leftId !== undefined || opts?.rightId !== undefined) {
    if (
      !opts.leftId ||
      !opts.rightId ||
      opts.leftId === opts.rightId ||
      !idSet.has(opts.leftId) ||
      !idSet.has(opts.rightId)
    )
      throw new Error('비교 대상이 올바르지 않습니다.')
    const maxTotal = (review.ids.length * (review.ids.length - 1)) / 2
    if (review.answers.length >= maxTotal) throw new Error('이미 모두 비교했습니다.')
    pair = [opts.leftId, opts.rightId]
  } else {
    pair = nextPair(review)
    if (!pair) throw new Error('이미 모두 비교했습니다.')
  }

  const next: PairResponse = {
    choice,
    note: cleanNote,
    leftId: pair[0],
    rightId: pair[1],
    ...(cleanCriterion ? { criterion: cleanCriterion } : {}),
  }
  return { ...review, answers: [...review.answers, next] }
}

export function joinCandidate(review: PairReview, candidateId: string): PairReview {
  validateIds(review.ids)
  if (typeof candidateId !== 'string' || !candidateId)
    throw new Error('추가할 후보 식별자가 올바르지 않습니다.')
  if (review.ids.includes(candidateId)) return review
  if (review.ids.length >= MAX_CANDIDATES) throw new Error('비교할 후보는 최대 16개까지 추가할 수 있습니다.')

  const needsMigration = review.answers.some((a) => !a.leftId || !a.rightId)
  const oldPairs = needsMigration ? pairOrder(review.ids) : undefined
  const answers: PairResponse[] = review.answers.map((ans, index) => {
    if (ans.leftId && ans.rightId) return { ...ans }
    const pair = oldPairs?.[index]
    if (!pair) throw new Error('기존 비교 기록의 대상을 확인할 수 없습니다.')
    return { ...ans, leftId: pair[0], rightId: pair[1] }
  })

  const ids = [...review.ids, candidateId]
  const adaptive = review.adaptive || ids.length > 6
  return {
    ...review,
    ids,
    answers,
    adaptive,
  }
}

export function recordReview(s: Workspace, round: Round, review: PairReview): Workspace {
  if (s.active !== round.id) throw new Error('다른 탐색으로 이동했습니다.')
  const r = s.rounds.find((item) => item.id === round.id)
  if (!r) throw new Error('비교 대상이 변경됐습니다. 후보를 다시 확인하세요.')
  validateIds(review.ids)
  const candidatesById = new Map<string, Candidate>()
  for (const item of s.rounds) {
    for (const c of item.candidates) candidatesById.set(c.id, c)
  }
  if (
    review.ids.some((id) => {
      const c = candidatesById.get(id)
      return !c || c.rejected
    })
  )
    throw new Error('비교 대상이 변경됐습니다. 후보를 다시 확인하세요.')
  return {
    ...s,
    rounds: s.rounds.map((item) => (item.id === r.id ? { ...item, pairReview: review } : item)),
  }
}

export function reviewScores(review: PairReview, criterion?: string): PairScore[] {
  const rows = new Map<string, Omit<PairScore, 'rating' | 'leading'>>(
    review.ids.map((id) => [
      id,
      { id, chosen: 0, seen: 0, wins: 0, ties: 0, losses: 0, neither: 0, skips: 0 },
    ]),
  )
  const needsFallback = review.answers.some((a) => !a.leftId || !a.rightId)
  const fallbackPairs = needsFallback && review.ids.length >= 2 ? pairOrder(review.ids) : undefined
  const comparisons: Array<{ left: string; right: string; choice: PairChoice }> = []

  review.answers.forEach((ans, index) => {
    const pair = resolveAnswerPair(review, ans, index, fallbackPairs)
    if (!pair) return
    if (criterion !== undefined && ans.criterion !== criterion) return
    const [left, right] = pair
    const a = rows.get(left)
    const b = rows.get(right)
    if (!a || !b) return
    comparisons.push({ left, right, choice: ans.choice })
    if (ans.choice === 'skip') {
      a.skips++
      b.skips++
      return
    }
    a.seen++
    b.seen++
    if (ans.choice === 'left') {
      a.chosen++
      a.wins++
      b.losses++
    } else if (ans.choice === 'right') {
      b.chosen++
      b.wins++
      a.losses++
    } else if (ans.choice === 'both') {
      a.chosen++
      b.chosen++
      a.ties++
      b.ties++
    } else if (ans.choice === 'neither') {
      a.neither++
      b.neither++
    }
  })

  const posterior = bradleyTerryPosterior(review.ids, comparisons)
  const { ratings, ciWidths, theta, covariance } = posterior
  const idIndex = new Map(review.ids.map((id, i) => [id, i]))
  const playedSet = new Set<string>()
  review.answers.forEach((ans, index) => {
    const pair = resolveAnswerPair(review, ans, index, fallbackPairs)
    if (pair) playedSet.add(pairKey(pair[0], pair[1]))
  })

  const adaptive = isAdaptiveReview(review)
  const list = Array.from(rows.values(), (row) => {
    const i = idIndex.get(row.id) ?? 0
    let maxGain = 0
    for (let j = 0; j < review.ids.length; j++) {
      if (j === i || playedSet.has(pairKey(row.id, review.ids[j]!))) continue
      const vIJ = covariance
        ? Math.max(1e-6, covariance[i]![i]! + covariance[j]![j]! - 2 * covariance[i]![j]!)
        : 1
      const g = expectedInfoGain(theta[i]!, theta[j]!, vIJ)
      if (g > maxGain) maxGain = g
    }
    return {
      ...row,
      rating: ratings.get(row.id) ?? 50,
      ciWidth: ciWidths.get(row.id) ?? 50,
      infoGain: Math.round(maxGain * 1000) / 1000,
    }
  })
  const bestChosen = Math.max(0, ...list.map((r) => r.chosen))
  const bestRating = Math.max(0, ...list.filter((r) => r.chosen > 0).map((r) => r.rating))

  return list
    .sort((a, b) =>
      adaptive ? b.rating - a.rating || b.chosen - a.chosen : b.chosen - a.chosen || b.rating - a.rating,
    )
    .map((row) => ({
      ...row,
      leading: adaptive
        ? row.chosen > 0 && row.rating === bestRating
        : row.chosen > 0 && row.chosen === bestChosen,
    }))
}

/** Find strict 3-cycles A > B > C > A from decisive left/right choices (informational only). */
export function detectCycles(review: PairReview): Array<[string, string, string]> {
  if (review.ids.length < 3 || review.answers.length < 3) return []
  const needsFallback = review.answers.some((a) => !a.leftId || !a.rightId)
  const fallbackPairs = needsFallback && review.ids.length >= 2 ? pairOrder(review.ids) : undefined
  const headToHead = new Map<string, number>()

  review.answers.forEach((ans, index) => {
    if (ans.choice !== 'left' && ans.choice !== 'right') return
    const pair = resolveAnswerPair(review, ans, index, fallbackPairs)
    if (!pair) return
    const [winner, loser] = ans.choice === 'left' ? [pair[0], pair[1]] : [pair[1], pair[0]]
    if (winner === loser) return
    const key = winner + '\0' + loser
    headToHead.set(key, (headToHead.get(key) ?? 0) + 1)
  })

  const beats = (a: string, b: string) =>
    (headToHead.get(a + '\0' + b) ?? 0) > (headToHead.get(b + '\0' + a) ?? 0)

  const cycles: Array<[string, string, string]> = []
  const ids = review.ids
  for (let i = 0; i < ids.length; i++) {
    const a = ids[i]!
    for (let j = i + 1; j < ids.length; j++) {
      const b = ids[j]!
      for (let k = i + 1; k < ids.length; k++) {
        if (k === j) continue
        const c = ids[k]!
        if (beats(a, b) && beats(b, c) && beats(c, a)) {
          cycles.push([a, b, c])
        }
      }
    }
  }
  return cycles
}

/** Collect top/selected/leading candidates across rounds for cross-round champion tournament. */
export function championCandidates(s: Workspace, jobs: Job[]): ChampionCandidate[] {
  const jobByTicket = new Map<string, Job>()
  for (const job of jobs) {
    const ticket = ticketOf(job)
    if (ticket && !jobByTicket.has(ticket)) jobByTicket.set(ticket, job)
  }
  const hasContent = (c: Candidate) =>
    Boolean(c.content ?? (c.ticket ? jobByTicket.get(c.ticket)?.result?.artifact : undefined))
  const titleOfCandidate = (c: Candidate) => {
    const job = c.ticket ? jobByTicket.get(c.ticket) : undefined
    return c.content?.title ?? job?.result?.artifact?.title ?? job?.caption ?? c.angle
  }
  const usefulIds = new Set((s.evaluations ?? []).filter((e) => e.useful).map((e) => e.candidateId))
  const selectedIds = new Set(s.selection)
  const completedId = s.completed?.candidateId

  const champions: ChampionCandidate[] = []
  const seen = new Set<string>()
  const push = (c: Candidate, roundId: string, roundIndex: number) => {
    if (champions.length >= MAX_CANDIDATES || seen.has(c.id)) return
    seen.add(c.id)
    champions.push({ id: c.id, roundId, roundIndex, title: titleOfCandidate(c) })
  }

  for (let roundIndex = 0; roundIndex < s.rounds.length; roundIndex++) {
    const r = s.rounds[roundIndex]!
    if (r.action === 'discuss' || r.action === 'propose') continue
    const eligible = r.candidates.filter((c) => !c.rejected && hasContent(c))
    const firstEligible = eligible[0]
    if (!firstEligible) continue

    const leadingIds = new Set<string>()
    if (r.pairReview && r.pairReview.answers.length > 0) {
      for (const score of reviewScores(r.pairReview)) {
        if (score.leading) leadingIds.add(score.id)
      }
    }

    const explicit = eligible.filter(
      (c) =>
        c.selected ||
        leadingIds.has(c.id) ||
        c.id === completedId ||
        (r.id === s.active && selectedIds.has(c.id)) ||
        usefulIds.has(c.id),
    )

    if (explicit.length) {
      for (const c of explicit) push(c, r.id, roundIndex)
    } else {
      push(firstEligible, r.id, roundIndex)
    }
  }

  return champions
}
