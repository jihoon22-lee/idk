import { test } from 'node:test'
import assert from 'node:assert/strict'
import { empty } from '@idk/engine'
import { UndoStore } from '../src/undo.ts'

test('UndoStore enforces bounds, isolates projects, and preserves committed execution bindings', () => {
  const store = new UndoStore()
  const base = empty()
  const roundId = 'r1'
  const candId = 'c1'
  const withCandidate = {
    ...base,
    active: roundId,
    rounds: [
      {
        id: roundId,
        createdAt: new Date().toISOString(),
        action: 'new' as const,
        goal: '테스트',
        change: '',
        format: 'prototype' as const,
        strategy: 'single' as const,
        parents: [],
        context: [],
        blind: false,
        uploads: [],
        urls: [],
        search: false,
        pins: [],
        decisions: [],
        excluded: [],
        assumptions: [],
        candidates: [{ id: candId, label: 'A', angle: '기본' }],
        selected: [candId],
        rejected: [],
      },
    ],
  }

  store.push('proj-1', { state: withCandidate, title: '초안 1', label: '편집' })
  store.push('proj-2', { state: base, title: '다른 프로젝트' })

  const edited = {
    ...withCandidate,
    rounds: withCandidate.rounds.map((r) => ({ ...r, goal: '수정됨' })),
  }

  // Commit a buildTicket on candId and preserve across undo snapshots.
  store.preserveExecutionBinding('proj-1', candId, 'buildTicket', 'ticket-build-1')
  store.preserveExecutionBinding('proj-1', candId, 'appliedTicket', 'ticket-apply-1')

  const undone = store.undo('proj-1', { state: edited, title: '초안 2' })
  assert.ok(undone)
  assert.equal(undone.state.rounds[0]?.goal, '테스트')
  assert.equal(undone.state.rounds[0]?.candidates[0]?.buildTicket, 'ticket-build-1')
  assert.equal(undone.state.rounds[0]?.candidates[0]?.appliedTicket, 'ticket-apply-1')

  // Isolated project untouched
  assert.equal(store.canUndo('proj-2'), true)
  assert.equal(store.canRedo('proj-1'), true)

  // Max entries bound (40)
  for (let i = 0; i < 55; i++) {
    store.push('proj-bound', { state: base, title: `v${i}` })
  }
  let count = 0
  while (store.undo('proj-bound', { state: base, title: 'cur' })) count++
  assert.equal(count, 40)
})
