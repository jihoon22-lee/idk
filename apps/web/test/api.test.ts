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
