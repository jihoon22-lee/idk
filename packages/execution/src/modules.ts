import { init, parse } from 'es-module-lexer/minimal'
import type { Tree } from './files.ts'

await init()

const origin = 'https://preview.invalid'
const limit = 1_600_000

/** Static module references stay distinct, including cycles and shared chunks.
 * Only the bundler's fixed virtual names and base64 payloads enter the map. */
export function moduleMap(tree: Tree) {
  const names = new Map<string, string>()
  const imports: Record<string, string> = Object.create(null)
  let size = 0,
    requests = 0
  function register(key: string, source?: string, depth = 0): string {
    const existing = names.get(key)
    if (existing) return existing
    if (names.size >= 64 || depth > 18) throw new Error('Too many preview modules')
    const path = decodeURIComponent(new URL(key, origin).pathname)
    const bytes = source === undefined ? tree.get(path) : Buffer.from(source)
    if (!bytes || (size += bytes.length) > limit) throw new Error('Unavailable or oversized module')
    const name = '@idk/preview-' + names.size
    names.set(key, name)
    const code = bytes.toString('utf8')
    const [references] = parse(code)
    if ((requests += references.length) > 2048) throw new Error('Too many module imports')
    const output: string[] = []
    let cursor = 0
    for (const ref of references) {
      const dynamic = ref.d !== -1
      const value = ref.n
      if (dynamic) {
        if (!value || !/^(?:\.\.?\/|\/)/.test(value) || value.length > 1024) continue
        const url = new URL(value, new URL(key, origin))
        if (url.origin !== origin) continue
        const targetPath = decodeURIComponent(url.pathname)
        if (!tree.has(targetPath)) continue
        const target = register(url.pathname + url.search, undefined, depth + 1)
        output.push(code.slice(cursor, ref.s), JSON.stringify(target))
        cursor = ref.e
        continue
      }
      if (!value || !/^(?:\.\.?\/|\/)/.test(value) || value.length > 1024)
        throw new Error('Unsupported module URL')
      const url = new URL(value, new URL(key, origin))
      if (url.origin !== origin) throw new Error('External module')
      const target = register(url.pathname + url.search, undefined, depth + 1)
      output.push(code.slice(cursor, ref.s), target)
      cursor = ref.e
    }
    output.push(code.slice(cursor))
    imports[name] = 'data:text/javascript;base64,' + Buffer.from(output.join('')).toString('base64')
    return name
  }
  return { register, imports }
}
