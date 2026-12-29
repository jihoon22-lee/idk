import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '@idk/engine/lite'
import {
  activeRoundOf,
  isGuestProjectId,
  reconcileProjectRevision,
  upsertProjectSummary,
} from '../src/state/sync.ts'

test('state/sync helpers reconcile revisions, guest ids, active rounds, and summaries', () => {
  assert.equal(isGuestProjectId('guest/sample-1'), true)
  assert.equal(isGuestProjectId('00000000-0000-4000-8000-000000000001'), false)
  assert.equal(isGuestProjectId(undefined), false)

  const base = {
    id: 'p1',
    title: '초안',
    revision: 3,
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: empty(),
  }
  // Stale revision is ignored
  const stale = reconcileProjectRevision(base, {
    id: 'p1',
    revision: 2,
    updatedAt: '2026-01-01T00:01:00.000Z',
    title: '구버전',
  })
  assert.equal(stale, base)

  // Newer revision advances state metadata
  const newer = reconcileProjectRevision(base, {
    id: 'p1',
    revision: 4,
    updatedAt: '2026-01-01T00:02:00.000Z',
    title: '최신안',
  })
  assert.equal(newer?.revision, 4)
  assert.equal(newer?.title, '최신안')

  const list = upsertProjectSummary(
    [
      { id: 'p1', title: '초안', revision: 1, updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'p2', title: '두번째', revision: 1, updatedAt: '2026-01-02T00:00:00.000Z' },
    ],
    { id: 'p1', title: '갱신됨', revision: 2, updatedAt: '2026-01-03T00:00:00.000Z' },
  )
  assert.equal(list[0]?.id, 'p1')
  assert.equal(list[0]?.title, '갱신됨')
  assert.equal(activeRoundOf(empty()), undefined)
})
