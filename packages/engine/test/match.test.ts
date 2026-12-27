import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  answerPair,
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
import type { PairReview } from '@idk/contracts'

test('pair rotations cover every combination once, keep sides balanced and reject invalid lists', () => {
  const ids = 'abcdef'.split('')
  for (let i = 2; i <= 6; i++) {
    const sample = ids.slice(0, i)
    const order = newReview(sample).ids
    assert.deepEqual([...order].sort(), sample)
    const pairs = pairOrder(order)
    const count = (i * (i - 1)) / 2
    assert.equal(pairs.length, count)
    assert.equal(new Set(pairs.map((pair) => [...pair].sort().join(''))).size, count)
    for (const id of sample) {
      const left = pairs.filter((p) => p[0] === id).length
      const right = pairs.filter((p) => p[1] === id).length
      assert.equal(left + right, i - 1)
      assert.ok(Math.abs(left - right) <= 1)
    }
  }
  for (const list of [[], ['a'], ['a', 'a'], ['', 'b'], [...ids, 'g']]) assert.throws(() => pairOrder(list))
})
test('pair votes keep draws, skips and rejecting both independent of a decision', () => {
  const start: PairReview = { ids: ['a', 'b', 'c'], answers: [] }
  const first = answerPair(start, 'both', '  type size  ')
  const next = answerPair(first, 'neither', '')
  const last = answerPair(next, 'skip', ' '.repeat(501))
  assert.equal(first.answers[0].note, 'type size')
  assert.equal(start.answers.length, 0)
  const rows = reviewScores(last)
  assert.equal(rows.filter((r) => r.leading).length, 2)
  assert.equal(
    rows.reduce((sum, r) => sum + r.seen, 0),
    4,
  )
  assert.throws(() => answerPair(last, 'right', ''))
  assert.ok(!reviewScores(answerPair(start, 'neither', '')).some((r) => r.leading))
  assert.ok(stillCurrent(last, ['b', 'c', 'a']))
  assert.ok(!stillCurrent(last, ['b', 'c']))
  assert.ok(!stillCurrent({ ...last, ids: ['b', 'b', 'a'] }, start.ids))
})
test('a vote never updates constraints, follows a revision or crosses into the next model request', () => {
  const base = empty({
    ...defaultSettings(),
    route: { provider: 'compatible', via: 'server', model: 'fixture' },
  })
  const { round, state } = createRound(base, { action: 'new', format: 'document', text: 'write', jobs: [] })
  const a = round.candidates[0]
  const content = {
    title: 'one',
    summary: 'abstract',
    markdown: 'Markdown',
    parts: [],
    files: {},
    sources: [],
  }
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
