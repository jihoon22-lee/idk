import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Job } from '@idk/contracts'
import { mergeJobs, mergeUpdate, type RunUpdate } from '../src/api.ts'
const job: Job = {
  id: 'run',
  projectId: 'p',
  payload: { ticket: 't', files: { 'page.html': 'source' } },
  status: 'queued',
  logs: [],
  createdAt: '0',
  updatedAt: '0',
  cancelRequested: false,
}
const update: RunUpdate = {
  progress: true,
  projectId: job.projectId,
  id: job.id,
  status: 'running',
  updatedAt: '1',
  createdAt: '0',
  logs: ['starting'],
  cancelRequested: false,
}
test('live updates retain hydrated requests and never re-open terminal states', () => {
  const list = [job]
  const running = mergeUpdate(list, update)
  assert.deepEqual(running[0], { ...job, status: 'running', logs: ['starting'], updatedAt: '1' })
  assert.equal(running[0].payload, job.payload)
  assert.equal(mergeUpdate(running, { ...update, updatedAt: '0' }), running)
  assert.equal(mergeUpdate(list, { ...update, projectId: 'other' }), list)
  assert.equal(mergeUpdate(list, { ...update, id: 'removed' }), list)
  const finished: Job = { ...job, status: 'succeeded', updatedAt: '2', result: { usage: { input: 7 } } }
  const ready = mergeUpdate(running, finished)
  assert.deepEqual(ready, [finished])
  assert.equal(mergeUpdate(ready, { ...update, updatedAt: '3' }), ready)
  assert.equal(mergeJobs(ready, [{ ...finished, payload: {}, deferred: true }]), ready)
})
test('an index entry being hydrated while a progress event arrives can still load its original payload', () => {
  const index = [{ ...job, payload: { ticket: 't' }, deferred: true }]
  const running = mergeUpdate(index, update)
  const full = mergeJobs(running, [{ ...job, status: 'running', updatedAt: '1', logs: ['starting'] }])
  assert.equal(full[0].payload, job.payload)
  assert.equal(full[0].deferred, undefined)
  assert.equal(
    mergeUpdate(full, { ...update, cancelRequested: true, updatedAt: '2' })[0].cancelRequested,
    true,
  )
})

test('network reordering keeps progress and cancellation when a slower full request finishes', () => {
  const queued = { ...job, deferred: true, payload: { ticket: 't' } }
  const progress = mergeUpdate([queued], { ...update, cancelRequested: true })
  const ready = mergeJobs(progress, [job])
  assert.equal(ready[0].payload, job.payload)
  assert.equal(ready[0].deferred, undefined)
  assert.equal(ready[0].status, 'running')
  assert.deepEqual(ready[0].logs, ['starting'])
  assert.equal(ready[0].cancelRequested, true)
  assert.equal(ready[0].updatedAt, '1')
  assert.equal(mergeUpdate(ready, update), ready)
  assert.equal(mergeJobs(ready, [{ ...job, updatedAt: '1' }]), ready)
  assert.equal(
    mergeJobs(ready, [{ ...job, status: 'succeeded', projectId: 'another', updatedAt: '2' }]),
    ready,
  )
  const final: Job = { ...job, status: 'cancelled', updatedAt: '1', cancelRequested: true }
  assert.deepEqual(mergeJobs(ready, [final]), [final])
})
test('a fresh compact active index advances the status while keeping the loaded request and logs', () => {
  const compact: Job = {
    ...job,
    payload: { ticket: 't' },
    status: 'running',
    updatedAt: '2',
    cancelRequested: true,
    deferred: true,
  }
  const loaded = { ...job, logs: ['in queue'] }
  const [next] = mergeJobs([loaded], [compact])
  assert.equal(next.payload, job.payload)
  assert.equal(next.status, 'running')
  assert.equal(next.deferred, undefined)
  assert.equal(next.cancelRequested, true)
  assert.deepEqual(next.logs, loaded.logs)
})
