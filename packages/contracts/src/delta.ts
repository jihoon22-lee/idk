type Segment = string | number
export type Edit =
  | { path: Segment[]; op: 'set'; value: unknown }
  | { path: Segment[]; op: 'remove' }
  | { path: Segment[]; op: 'splice'; index: number; deleteCount: number; items?: unknown[] }

export const allowedKey = (key: string) =>
  key.length <= 500 && !['constructor', 'prototype', '__proto__'].includes(key)
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const maxChanges = 192

function sameShallowValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || !a || !b || typeof a !== 'object') return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

/** Compute a small update between immutable, JSON-serializable workspace snapshots.
 * Array growth is append-only; single contiguous removals emit a compact splice op. */
export function editsBetween(base: unknown, next: unknown): Edit[] {
  const edits: Edit[] = []
  function visit(a: unknown, b: unknown, path: Segment[]) {
    if (a === b || edits.length > maxChanges) return
    if (path.length < 20 && Array.isArray(a) && Array.isArray(b)) {
      if (a.length <= b.length) {
        for (let i = 0; i < b.length && edits.length <= maxChanges; i++) visit(a[i], b[i], [...path, i])
      } else {
        // Detect a contiguous deletion (common prefix + common suffix === b.length)
        let prefix = 0
        while (prefix < b.length && sameShallowValue(a[prefix], b[prefix])) prefix++
        let suffix = 0
        while (
          suffix < b.length - prefix &&
          sameShallowValue(a[a.length - 1 - suffix], b[b.length - 1 - suffix])
        ) {
          suffix++
        }
        if (prefix + suffix === b.length) {
          edits.push({ op: 'splice', path, index: prefix, deleteCount: a.length - b.length })
        } else {
          edits.push({ op: 'set', path, value: b })
        }
      }
    } else if (path.length < 20 && isRecord(a) && isRecord(b)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)])
      if ([...keys].some((k) => !allowedKey(k))) edits.push({ op: 'set', path, value: b })
      else
        for (const k of keys) {
          if (edits.length > maxChanges) break
          const prior = Object.hasOwn(a, k) ? a[k] : undefined
          const value = Object.hasOwn(b, k) ? b[k] : undefined
          if (value === undefined) {
            if (prior !== undefined) edits.push({ path: [...path, k], op: 'remove' })
          } else visit(prior, value, [...path, k])
        }
    } else edits.push({ op: 'set', path, value: b })
  }
  visit(base, next, [])
  return edits.length > maxChanges ? [{ op: 'set', path: [], value: next }] : edits
}

function validPart(value: unknown, key: Segment) {
  return Array.isArray(value)
    ? typeof key === 'number' && Number.isSafeInteger(key) && key >= 0 && key <= value.length
    : isRecord(value) && typeof key === 'string' && allowedKey(key)
}

/** The apply side receives JSON, never evaluates paths as code or follows inherited properties. */
export function applyEdits<T extends object>(state: T, changes: Edit[]): T {
  const fail = () => new Error('Invalid workspace update')
  if (changes.length > maxChanges) throw fail()
  let doc = structuredClone(state)
  for (const edit of changes) {
    if (edit.path.length > 20 || (edit.op === 'set' && edit.value === undefined)) throw fail()
    if (!edit.path.length) {
      if (changes.length !== 1 || edit.op !== 'set' || !isRecord(edit.value)) throw fail()
      doc = structuredClone(edit.value) as T
      continue
    }
    let node: unknown = doc
    for (const key of edit.path.slice(0, -1)) {
      if (!validPart(node, key) || !Object.hasOwn(node as object, key)) throw fail()
      node = (node as Record<Segment, unknown>)[key]
    }
    const key = edit.path.at(-1)!
    if (!validPart(node, key)) throw fail()
    const parent = node as Record<Segment, unknown>
    if (edit.op === 'remove') {
      if (Array.isArray(node) || !Object.hasOwn(parent, key)) throw fail()
      delete parent[key]
    } else if (edit.op === 'splice') {
      if (!Object.hasOwn(parent, key) || !Array.isArray(parent[key])) throw fail()
      const target = parent[key] as unknown[]
      if (
        !Number.isSafeInteger(edit.index) ||
        edit.index < 0 ||
        edit.index > target.length ||
        !Number.isSafeInteger(edit.deleteCount) ||
        edit.deleteCount < 0 ||
        edit.index + edit.deleteCount > target.length ||
        (edit.items !== undefined && !Array.isArray(edit.items))
      ) {
        throw fail()
      }
      const inserted = edit.items ? structuredClone(edit.items) : []
      target.splice(edit.index, edit.deleteCount, ...inserted)
    } else parent[key] = structuredClone(edit.value)
  }
  return doc
}
