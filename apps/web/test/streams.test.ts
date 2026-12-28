import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RunStreamStore } from '../src/state/streams.tsx'

test('RunStreamStore isolates per-run notifications, deduplicates seq, and clears buffers', () => {
  const store = new RunStreamStore()
  let runACount = 0
  let runBCount = 0
  const unsubA = store.subscribe('run-a', () => runACount++)
  const unsubB = store.subscribe('run-b', () => runBCount++)

  store.append({ id: 'run-a', seq: 1, text: 'Hel' })
  assert.equal(runACount, 1)
  assert.equal(runBCount, 0)
  assert.equal(store.get('run-a')?.text, 'Hel')
  assert.equal(store.get('run-b'), undefined)

  // Duplicate / out-of-order seq is ignored.
  store.append({ id: 'run-a', seq: 1, text: 'duplicate' })
  store.append({ id: 'run-a', seq: 0, text: 'older' })
  assert.equal(runACount, 1)
  assert.equal(store.get('run-a')?.text, 'Hel')

  store.append({ id: 'run-a', seq: 2, text: 'lo', reasoning: 'step 1' })
  assert.equal(runACount, 2)
  assert.equal(runBCount, 0)
  assert.equal(store.get('run-a')?.text, 'Hello')
  assert.equal(store.get('run-a')?.reasoning, 'step 1')

  store.append({ id: 'run-b', seq: 1, text: 'B' })
  assert.equal(runACount, 2)
  assert.equal(runBCount, 1)

  store.clear('run-a')
  assert.equal(runACount, 3)
  assert.equal(runBCount, 1)
  assert.equal(store.get('run-a'), undefined)
  assert.equal(store.get('run-b')?.text, 'B')

  unsubA()
  store.clearAll()
  assert.equal(runACount, 3)
  assert.equal(runBCount, 2)
  assert.equal(store.get('run-b'), undefined)
  unsubB()
})
