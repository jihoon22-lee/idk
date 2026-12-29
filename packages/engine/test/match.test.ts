import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  answerPair,
  confirmCandidate,
  createRound,
  defaultSettings,
  editVersion,
  empty,
  mark,
  newReview,
  pairOrder,
  recordReview,
  reviewScores,
  stillCurrent,
} from '../src/index.ts'
import { championCandidates, detectCycles, expectedPairCount, joinCandidate, nextPair } from '../src/match.ts'
import type { Artifact, PairReview } from '@idk/contracts'

const sampleArtifact = (title: string): Artifact => ({
  title,
  summary: 'abstract',
  markdown: 'Markdown',
  parts: [],
  files: {},
  sources: [],
})

test('pair rotations cover 2..16 candidates with balanced sides and reject invalid lists', () => {
  const ids = Array.from({ length: 16 }, (_, i) => `c${i + 1}`)
  for (let i = 2; i <= 16; i++) {
    const sample = ids.slice(0, i)
    const review = newReview(sample)
    assert.equal(review.adaptive, i > 6)
    const order = review.ids
    assert.deepEqual([...order].sort(), [...sample].sort())
    const pairs = pairOrder(order)
    const count = (i * (i - 1)) / 2
    assert.equal(pairs.length, count)
    assert.equal(new Set(pairs.map((pair) => [...pair].sort().join('\0'))).size, count)
    for (const id of sample) {
      const left = pairs.filter((p) => p[0] === id).length
      const right = pairs.filter((p) => p[1] === id).length
      assert.equal(left + right, i - 1)
      assert.ok(Math.abs(left - right) <= 1)
    }
  }
  for (const list of [[], ['a'], ['a', 'a'], ['', 'b'], [...ids, 'c17']]) assert.throws(() => pairOrder(list))
})

test('pair votes keep draws, skips and rejecting both independent of a decision', () => {
  const start: PairReview = { ids: ['a', 'b', 'c'], answers: [] }
  const first = answerPair(start, 'both', '  type size  ')
  const next = answerPair(first, 'neither', '')
  const last = answerPair(next, 'skip', ' '.repeat(501))
  assert.equal(first.answers[0].note, 'type size')
  assert.ok(first.answers[0].leftId && first.answers[0].rightId)
  assert.equal(start.answers.length, 0)
  const rows = reviewScores(last)
  assert.equal(rows.filter((r) => r.leading).length, 2)
  assert.equal(
    rows.reduce((sum, r) => sum + r.seen, 0),
    4,
  )
  assert.equal(
    rows.reduce((sum, r) => sum + r.skips, 0),
    2,
  )
  assert.throws(() => answerPair(last, 'right', ''))
  assert.ok(!reviewScores(answerPair(start, 'neither', '')).some((r) => r.leading))
  assert.ok(stillCurrent(last, ['b', 'c', 'a']))
  assert.ok(!stillCurrent(last, ['b', 'c']))
  assert.ok(!stillCurrent({ ...last, ids: ['b', 'b', 'a'] }, start.ids))
})

test('v1 positional answers remain backward-compatible and joinCandidate preserves all decisions', () => {
  const v1: PairReview = {
    ids: ['a', 'b', 'c'],
    answers: [{ choice: 'left', note: 'first win' }],
  }
  const [origLeft, origRight] = pairOrder(v1.ids)[0]
  const beforeScores = reviewScores(v1)
  assert.equal(beforeScores.find((r) => r.id === origLeft)?.wins, 1)
  assert.equal(beforeScores.find((r) => r.id === origRight)?.losses, 1)

  const joined = joinCandidate(v1, 'd')
  assert.deepEqual(joined.ids, ['a', 'b', 'c', 'd'])
  assert.equal(joined.answers[0].leftId, origLeft)
  assert.equal(joined.answers[0].rightId, origRight)
  // Original v1 review was not mutated
  assert.equal(v1.ids.length, 3)
  assert.equal(v1.answers[0].leftId, undefined)

  const afterScores = reviewScores(joined)
  assert.equal(afterScores.find((r) => r.id === origLeft)?.wins, 1)
  assert.equal(afterScores.find((r) => r.id === origRight)?.losses, 1)
  assert.equal(afterScores.find((r) => r.id === 'd')?.seen, 0)
  assert.equal(afterScores.find((r) => r.id === 'd')?.rating, 50)

  // Next pair never repeats the already answered pair
  const seenKeys = new Set([[origLeft, origRight].sort().join('\0')])
  let cur = joined
  while (true) {
    const p = nextPair(cur)
    if (!p) break
    const key = [...p].sort().join('\0')
    assert.ok(!seenKeys.has(key), 'must not repeat answered pair after joinCandidate')
    seenKeys.add(key)
    cur = answerPair(cur, 'left', '')
  }
  assert.equal(cur.answers.length, 6)

  // Joining up to 16 succeeds, 17th fails
  let big = newReview(Array.from({ length: 6 }, (_, i) => `k${i}`))
  assert.equal(big.adaptive, false)
  big = joinCandidate(big, 'k6')
  assert.equal(big.adaptive, true)
  for (let i = 7; i < 16; i++) big = joinCandidate(big, `k${i}`)
  assert.equal(big.ids.length, 16)
  assert.throws(() => joinCandidate(big, 'k16'), /16/)
})

test('adaptive Swiss / Bradley-Terry pairing works for 7..16 candidates with balanced sides & accurate ranking', () => {
  for (const n of [7, 8, 10, 12, 16]) {
    const ids = Array.from({ length: n }, (_, i) => `item-${i}`)
    let review = newReview(ids, { criteria: ['명료함', '완성도'] })
    assert.equal(review.adaptive, true)
    assert.deepEqual(review.criteria, ['명료함', '완성도'])
    const expected = Math.min((n * (n - 1)) / 2, Math.ceil(n * Math.ceil(Math.log2(n)) * 0.75))
    assert.equal(expectedPairCount(review), expected)

    const played = new Set<string>()
    const leftCount = new Map(ids.map((id) => [id, 0]))
    const rightCount = new Map(ids.map((id) => [id, 0]))
    const rankOf = (id: string) => Number(id.split('-')[1])

    while (true) {
      const pair = nextPair(review)
      if (!pair) break
      const [left, right] = pair
      const key = [left, right].sort().join('\0')
      assert.ok(!played.has(key), `duplicate pair in adaptive n=${n}`)
      played.add(key)
      leftCount.set(left, leftCount.get(left)! + 1)
      rightCount.set(right, rightCount.get(right)! + 1)
      // Lower index = stronger candidate
      const choice = rankOf(left) < rankOf(right) ? 'left' : 'right'
      review = answerPair(review, choice, '', {
        criterion: review.answers.length % 2 === 0 ? '명료함' : '완성도',
      })
    }

    assert.equal(review.answers.length, expected)
    assert.equal(nextPair(review), undefined)
    assert.ok(stillCurrent(review, ids))

    for (const id of ids) {
      assert.ok(
        Math.abs(leftCount.get(id)! - rightCount.get(id)!) <= 1,
        `unbalanced sides for ${id} in n=${n}: L=${leftCount.get(id)} R=${rightCount.get(id)}`,
      )
    }

    const scores = reviewScores(review)
    assert.equal(scores[0].id, 'item-0')
    assert.equal(scores[0].leading, true)
    assert.ok(scores[0].rating > scores[scores.length - 1].rating)
    assert.ok(scores.every((s) => s.rating >= 0 && s.rating <= 100))

    // Criterion filtering returns subset counts
    const clarityScores = reviewScores(review, '명료함')
    const totalClaritySeen = clarityScores.reduce((sum, r) => sum + r.seen, 0)
    const clarityAnswers = review.answers.filter((a) => a.criterion === '명료함').length
    assert.equal(totalClaritySeen, clarityAnswers * 2)
  }
})

test('answerPair replaceIndex edits in-place and detectCycles finds strict 3-cycles without mutating', () => {
  let review: PairReview = { ids: ['a', 'b', 'c', 'd'], answers: [], adaptive: false }
  review = answerPair(review, 'left', 'a>b', { leftId: 'a', rightId: 'b', criterion: '속도' })
  review = answerPair(review, 'left', 'b>c', { leftId: 'b', rightId: 'c', criterion: '속도' })
  review = answerPair(review, 'left', 'c>a', { leftId: 'c', rightId: 'a', criterion: '속도' })

  const before = structuredClone(review)
  const cycles = detectCycles(review)
  assert.deepEqual(review, before)
  assert.equal(cycles.length, 1)
  assert.deepEqual(cycles[0], ['a', 'b', 'c'])

  // Replace c>a with a>c in-place to resolve the cycle
  const fixed = answerPair(review, 'right', 'a>c updated', { replaceIndex: 2 })
  assert.equal(fixed.answers.length, 3)
  assert.equal(fixed.answers[2].leftId, 'c')
  assert.equal(fixed.answers[2].rightId, 'a')
  assert.equal(fixed.answers[2].choice, 'right')
  assert.equal(fixed.answers[2].criterion, '속도')
  assert.equal(fixed.answers[2].note, 'a>c updated')
  assert.deepEqual(detectCycles(fixed), [])
})

test('a vote never updates constraints, follows a revision or crosses into the next model request', () => {
  const base = empty({
    ...defaultSettings(),
    route: { provider: 'compatible', via: 'server', model: 'fixture' },
  })
  const { round, state } = createRound(base, { action: 'new', format: 'document', text: 'write', jobs: [] })
  const a = round.candidates[0]
  const content = sampleArtifact('one')
  const s = mark(state, a.id, { content })
  const review = answerPair(newReview(round.candidates.map((c) => c.id)), 'left', 'PRIVATE-VOTE')
  const recorded = recordReview(s, round, review)
  assert.deepEqual(recorded, { ...s, rounds: [{ ...s.rounds[0], pairReview: review }] })
  assert.throws(() => recordReview(mark(s, a.id, { rejected: true }), round, review))
  const edited = editVersion(recorded, a, content)
  assert.ok(!edited.rounds[1].pairReview)
  assert.throws(() => recordReview(edited, round, review))
  const more = createRound(recorded, {
    action: 'branch',
    text: 'continue',
    format: 'idea',
    jobs: [],
    parentIds: [a.id],
  })
  assert.ok(!JSON.stringify(more.payloads).includes('PRIVATE-VOTE'))
})

test('championCandidates collects cross-round champions and recordReview permits cross-round tournaments', () => {
  const base = empty({
    ...defaultSettings(),
    route: { provider: 'compatible', via: 'server', model: 'fixture' },
  })
  const first = createRound(base, { action: 'new', format: 'document', text: 'topic', jobs: [] })
  let s = first.state
  for (const [i, c] of first.round.candidates.entries()) {
    s = mark(s, c.id, { content: sampleArtifact(`R1-${i}`) })
  }
  s = confirmCandidate(s, first.round.candidates[1], sampleArtifact('R1-1'), 'best in R1')

  const second = createRound(s, { action: 'other', format: 'document', text: 'other angle', jobs: [] })
  s = second.state
  for (const [i, c] of second.round.candidates.entries()) {
    s = mark(s, c.id, { content: sampleArtifact(`R2-${i}`) })
  }
  const r2Winner = second.round.candidates[2]
  const r2Review = answerPair(newReview(second.round.candidates.map((c) => c.id)), 'left', 'pick', {
    leftId: r2Winner.id,
    rightId: second.round.candidates[0].id,
  })
  s = recordReview(s, second.round, r2Review)

  const champs = championCandidates(s, [])
  assert.deepEqual(
    champs.map((c) => ({ id: c.id, roundIndex: c.roundIndex, title: c.title })),
    [
      { id: first.round.candidates[1].id, roundIndex: 0, title: 'R1-1' },
      { id: r2Winner.id, roundIndex: 1, title: 'R2-2' },
    ],
  )

  // Cross-round champion tournament recorded on the active round
  const tournament = answerPair(newReview(champs.map((c) => c.id)), 'left', 'champion pick')
  const updated = recordReview(s, second.round, tournament)
  assert.deepEqual(updated.rounds[1].pairReview, tournament)
})
