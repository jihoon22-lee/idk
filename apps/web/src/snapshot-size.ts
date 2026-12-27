// Project state is a persistent tree of plain JSON objects. Cache sizes by identity,
// never by file contents. Unreachable rounds and their entries are collected together.
const sizes = new WeakMap<object, number>()
const encode = new TextEncoder()
const scalar = (value: unknown) => encode.encode(JSON.stringify(value) ?? 'null').byteLength
export function snapshotBytes(value: unknown): number {
  if (!value || typeof value !== 'object') return scalar(value)
  const size = sizes.get(value)
  if (size != null) return size
  let total = 2
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) total += (i ? 1 : 0) + snapshotBytes(value[i])
  } else if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) {
    let separator = 0
    for (const [key, v] of Object.entries(value)) {
      if (v === undefined) continue
      total += separator + scalar(key) + 1 + snapshotBytes(v)
      separator = 1
    }
  } else return scalar(value)
  sizes.set(value, total)
  return total
}
