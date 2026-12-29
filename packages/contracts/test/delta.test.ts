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

test('splice op compacts contiguous array shrinkage, supports insertion, and preserves immutability', () => {
  const base = {
    arr: [
      { id: 'a', v: 1 },
      { id: 'b', v: 2 },
      { id: 'c', v: 3 },
      { id: 'd', v: 4 },
    ],
    other: 'stay',
  }
  const middleRemoved = { ...base, arr: [base.arr[0], base.arr[3]] }
  const middleEdits = editsBetween(base, middleRemoved)
  assert.deepEqual(middleEdits, [{ op: 'splice', path: ['arr'], index: 1, deleteCount: 2 }])
  const appliedMiddle = applyEdits(base, middleEdits)
  assert.deepEqual(appliedMiddle, middleRemoved)
  assert.equal(base.arr.length, 4)

  const headRemoved = { ...base, arr: base.arr.slice(2) }
  assert.deepEqual(editsBetween(base, headRemoved), [
    { op: 'splice', path: ['arr'], index: 0, deleteCount: 2 },
  ])
  assert.deepEqual(applyEdits(base, editsBetween(base, headRemoved)), headRemoved)

  const tailRemoved = { ...base, arr: base.arr.slice(0, 3) }
  assert.deepEqual(editsBetween(base, tailRemoved), [
    { op: 'splice', path: ['arr'], index: 3, deleteCount: 1 },
  ])
  assert.deepEqual(applyEdits(base, editsBetween(base, tailRemoved)), tailRemoved)

  // Non-contiguous removals fall back to set and still round-trip cleanly.
  const scattered = { ...base, arr: [base.arr[1], base.arr[3]] }
  const scatteredEdits = editsBetween(base, scattered)
  assert.equal(scatteredEdits[0].op, 'set')
  assert.deepEqual(applyEdits(base, scatteredEdits), scattered)

  // Direct splice with items inserts deep-cloned items without mutating base or edit payload.
  const inserted = [{ id: 'x', v: 9 }]
  const replaced = applyEdits(base, [
    { op: 'splice', path: ['arr'], index: 1, deleteCount: 2, items: inserted },
  ])
  assert.deepEqual(
    replaced.arr.map((x) => x.id),
    ['a', 'x', 'd'],
  )
  replaced.arr[1].v = 999
  assert.equal(inserted[0].v, 9)
  assert.equal(base.arr[1].v, 2)
})

test('invalid splice bounds and non-array targets throw without mutating base', () => {
  const base = { arr: [1, 2, 3], obj: { a: 1 } }
  const snapshot = structuredClone(base)
  const invalidOps = [
    { op: 'splice' as const, path: ['arr'], index: -1, deleteCount: 1 },
    { op: 'splice' as const, path: ['arr'], index: 4, deleteCount: 0 },
    { op: 'splice' as const, path: ['arr'], index: 2, deleteCount: 2 },
    { op: 'splice' as const, path: ['arr'], index: 0, deleteCount: -1 },
    { op: 'splice' as const, path: ['arr'], index: 1.5, deleteCount: 1 },
    { op: 'splice' as const, path: ['arr'], index: 0, deleteCount: Number.NaN },
    { op: 'splice' as const, path: ['obj'], index: 0, deleteCount: 0 },
    { op: 'splice' as const, path: ['missing'], index: 0, deleteCount: 0 },
    {
      op: 'splice' as const,
      path: ['arr'],
      index: 0,
      deleteCount: 1,
      items: 'not-array' as unknown as unknown[],
    },
  ]
  for (const op of invalidOps) {
    assert.throws(() => applyEdits(base, [op]), /Invalid workspace update/)
    assert.deepEqual(base, snapshot)
  }
})
