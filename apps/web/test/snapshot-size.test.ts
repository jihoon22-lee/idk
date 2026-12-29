import assert from 'node:assert/strict'
import { test } from 'node:test'
import { snapshotBytes } from '../src/snapshot-size.ts'
test('snapshot sizing follows exact JSON transport bytes, including Unicode and shared branches', () => {
  const large = Object.freeze({ files: { '한글.ts': '가나다😎\n'.repeat(1000) } })
  const other = Object.create(null)
  other['first\n"'] = '\ud800'
  other['다음'] = undefined
  const base = { id: '1', rounds: [large, other, large], selection: [], passed: false }
  for (const tree of [
    base,
    { ...base, selection: ['a', '😃'] },
    { ...base, rounds: [...base.rounds, { content: large }] },
    // biome-ignore lint/suspicious/noSparseArray: intentionally tests sparse array JSON serialization
    [undefined, , false, null, NaN, 0, '', Infinity],
    new Date(0),
  ]) {
    assert.equal(snapshotBytes(tree), Buffer.byteLength(JSON.stringify(tree)))
    assert.equal(snapshotBytes(tree), Buffer.byteLength(JSON.stringify(tree)))
  }
})
