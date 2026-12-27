import test from 'node:test'
import assert from 'node:assert/strict'
import { applyEdits, editsBetween } from '../src/delta.ts'

test('immutable partial saves round-trip structural edits, undefined fields and appends', () => {
  const original = {
    title: '오래된 문서',
    list: [{ flag: false }, { text: '안녕' }],
    pins: [1, 2, 3],
    untouched: 'large'.repeat(10000),
  }
  const next = {
    ...original,
    title: '최종',
    list: [{ flag: true }, { text: undefined }, { text: '새 내용' }],
    pins: [3],
  }
  const edits = editsBetween(original, next)
  assert.ok(JSON.stringify(edits).length < 500)
  const changed = applyEdits(original, JSON.parse(JSON.stringify(edits)))
  assert.deepEqual(changed, JSON.parse(JSON.stringify(next)))
  assert.equal(original.list[1].text, '안녕')
  assert.deepEqual(editsBetween(next, next), [])
  const wide = { marks: Array.from({ length: 400 }, (_, i) => i) }
  const replaced = editsBetween({ marks: [] }, wide)
  assert.equal(replaced.length, 1)
  assert.deepEqual(applyEdits({ marks: [] }, replaced), wide)
})

test('invalid paths never partially modify the base snapshot', () => {
  const base = { items: [1] }
  for (const path of [
    ['__proto__', 'value'],
    ['items', -1],
    ['items', 'length'],
    ['items', 9],
    ['missing', 'entry'],
    ['constructor'],
    Array(21).fill(0),
  ]) {
    assert.throws(() =>
      applyEdits(base, [
        { op: 'set', path: ['items', 0], value: 5 },
        { op: 'set', path, value: 'invalid' },
      ]),
    )
    assert.deepEqual(base, { items: [1] })
  }
  assert.throws(() => applyEdits(base, [{ op: 'remove', path: ['items', 0] }]))
})
