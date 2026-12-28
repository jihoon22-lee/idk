import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Job } from '@idk/contracts'
import { mergeJobs, mergeUpdate, watch, type RunDelta, type RunUpdate } from '../src/api.ts'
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

class FakeEventSource {
  static instances: FakeEventSource[] = []
  readyState = 1
  closed = false
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  private listeners = new Map<string, Set<(e: Event) => void>>()

  constructor(public readonly url: string) {
    FakeEventSource.instances.push(this)
  }

  addEventListener(type: string, listener: (e: Event) => void) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  emit(type: string, data?: unknown) {
    const event = { type, data } as unknown as Event
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  emitMessage(data: string) {
    this.onmessage?.({ data } as MessageEvent)
  }

  close() {
    this.closed = true
    this.readyState = 2
  }
}

function installFakeEventSource(t: { after: (fn: () => void) => void }) {
  const previous = globalThis.EventSource
  FakeEventSource.instances = []
  ;(globalThis as unknown as { EventSource: typeof EventSource }).EventSource =
    FakeEventSource as unknown as typeof EventSource
  t.after(() => {
    ;(globalThis as unknown as { EventSource: typeof EventSource }).EventSource = previous
    FakeEventSource.instances = []
  })
}

test('watch preserves 2-argument compatibility and updates health on alive and run frames', (t) => {
  installFakeEventSource(t)
  const received: RunUpdate[] = []
  const handle = watch('run/1', (run) => received.push(run))
  const source = FakeEventSource.instances[0]
  assert.equal(source.url, '/api/runs/run%2F1/events?view=progress')
  assert.equal(handle.healthy(), false)

  source.emit('alive')
  assert.equal(handle.healthy(), true)

  const progressFrame: RunUpdate = { ...update, id: 'run/1' }
  source.emitMessage(JSON.stringify(progressFrame))
  assert.equal(received.length, 1)
  assert.equal(source.closed, false)
  assert.equal(handle.healthy(), true)

  // Valid delta frames also keep 2-arg watch connections healthy.
  source.emit('delta', JSON.stringify({ id: 'run/1', seq: 1, text: 'hello' }))
  assert.equal(handle.healthy(), true)

  const done: Job = { ...job, id: 'run/1', status: 'succeeded', updatedAt: '2' }
  source.emitMessage(JSON.stringify(done))
  assert.equal(received.length, 2)
  assert.equal(source.closed, true)
  assert.equal(handle.healthy(), false)
})

test('watch delivers event: delta frames and marks connection healthy', (t) => {
  installFakeEventSource(t)
  const runs: RunUpdate[] = []
  const deltas: RunDelta[] = []
  const handle = watch(
    'run-stream',
    (run) => runs.push(run),
    (delta) => deltas.push(delta),
  )
  const source = FakeEventSource.instances[0]
  assert.equal(handle.healthy(), false)

  source.emit('delta', JSON.stringify({ id: 'run-stream', seq: 0, reasoning: 'thinking...' }))
  assert.equal(handle.healthy(), true)
  assert.deepEqual(deltas, [{ id: 'run-stream', seq: 0, reasoning: 'thinking...' }])

  source.emit('delta', JSON.stringify({ id: 'run-stream', seq: 1, text: 'Hello ' }))
  source.emit('delta', JSON.stringify({ id: 'run-stream', seq: 2, text: 'world', reasoning: 'done' }))
  assert.deepEqual(deltas, [
    { id: 'run-stream', seq: 0, reasoning: 'thinking...' },
    { id: 'run-stream', seq: 1, text: 'Hello ' },
    { id: 'run-stream', seq: 2, text: 'world', reasoning: 'done' },
  ])
  assert.equal(runs.length, 0)

  handle.close()
  assert.equal(source.closed, true)
  assert.equal(handle.healthy(), false)
  source.emit('delta', JSON.stringify({ id: 'run-stream', seq: 3, text: 'after close' }))
  assert.equal(deltas.length, 3)
})

test('watch ignores malformed event: delta frames without throwing or marking healthy', (t) => {
  installFakeEventSource(t)
  const deltas: RunDelta[] = []
  const handle = watch(
    'run-safe',
    () => {},
    (delta) => deltas.push(delta),
  )
  const source = FakeEventSource.instances[0]

  const malformed = [
    '{not json',
    'null',
    '[]',
    JSON.stringify({ id: 'wrong-id', seq: 1, text: 'nope' }),
    JSON.stringify({ id: 'run-safe', seq: '1', text: 'bad seq' }),
    JSON.stringify({ id: 'run-safe', seq: -1, text: 'negative seq' }),
    JSON.stringify({ id: 'run-safe', text: 'missing seq' }),
    JSON.stringify({ id: 'run-safe', seq: 1, text: 42 }),
    JSON.stringify({ id: 'run-safe', seq: 1, reasoning: { nested: true } }),
    JSON.stringify({ id: 'run-safe', seq: 1 }),
  ]
  for (const frame of malformed) {
    assert.doesNotThrow(() => source.emit('delta', frame))
  }
  assert.doesNotThrow(() => source.emit('delta', 12345))
  assert.equal(deltas.length, 0)
  assert.equal(handle.healthy(), false)

  // A subsequent valid frame still succeeds normally.
  source.emit('delta', JSON.stringify({ id: 'run-safe', seq: 1, text: 'valid' }))
  assert.deepEqual(deltas, [{ id: 'run-safe', seq: 1, text: 'valid' }])
  assert.equal(handle.healthy(), true)
  handle.close()
})
