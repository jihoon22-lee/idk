// This helper executes in the isolated build, never on the application server.
// Collect only the bounded static entry document and its same-origin resources.
import { spawn } from 'node:child_process'
import { stat, readFile, realpath } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
const { argv, port, lexer } = JSON.parse(process.argv[1])
const { parse, init } = await import('data:text/javascript;base64,' + lexer)
await init()
const origin = 'http://127.0.0.1:' + port
/** @type {string | undefined} */
let root
/** @type {import('node:child_process').ChildProcess | undefined} */
let child
/** @type {unknown} */
let fault
/** @type {Record<string, string>} */
const output = Object.create(null)
let total = 0,
  clipped = false
const limit = 4 * 1024 * 1024
/** @param {string} key */
async function load(key) {
  if (child) {
    const res = await fetch(origin + key, { redirect: 'error', signal: AbortSignal.timeout(2500) })
    if (!res.ok || !res.body) throw new Error('missing asset')
    let length = 0
    const pieces = []
    for await (const chunk of res.body) {
      if ((length += chunk.length) + total > limit) throw new Error('oversize asset')
      pieces.push(chunk)
    }
    return Buffer.concat(pieces, length)
  }
  if (!root) throw new Error('missing root')
  const file = await realpath(resolve(root, decodeURIComponent(key.slice(1))))
  if (!file.startsWith(root + sep)) throw new Error('invalid path')
  const meta = await stat(file)
  if (!meta.isFile() || meta.size + total > limit) throw new Error('asset too large')
  return readFile(file)
}
/** @param {string} key @param {number} [depth] */
async function collect(key, depth = 0) {
  if (key in output) return
  if (Object.keys(output).length >= 100 || depth > 18) {
    clipped = true
    return
  }
  const result = await load(key)
  if (total + result.length > limit) {
    clipped = true
    return
  }
  output[key] = result.toString('base64')
  total += result.length
  const isJs = /\.[cm]?js$/i.test(key)
  const isCss = /\.css$/i.test(key)
  if (!isJs && !isCss && !/\.html?$/.test(key) && key !== '/') return
  /** @type {string[]} */
  const links = []
  /** @param {string} source */
  function scripts(source) {
    if (source.length > 1_600_000) {
      clipped = true
      return
    }
    const [refs] = parse(source)
    if (refs.length > 2048) {
      clipped = true
      return
    }
    for (const ref of refs) {
      if (ref.n && (ref.d === -1 || /^(?:\.\.?\/|\/)/.test(ref.n))) links.push(ref.n)
    }
  }
  const source = result.toString('utf8')
  if (isJs) scripts(source)
  if (!isJs) {
    for (const match of source.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi)) links.push(match[1])
  }
  if (!isJs && !isCss) {
    for (const match of source.matchAll(
      /<(?:script|img|source|link|video|audio)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["']/gi,
    ))
      links.push(match[1])
    for (const match of source.matchAll(
      /<script\b[^>]*\btype\s*=\s*["']module["'][^>]*>([\s\S]*?)<\/script\s*>/gi,
    ))
      scripts(match[1])
  }
  for (const link of new Set(links)) {
    try {
      if (link.startsWith('data:') || link.startsWith('#')) continue
      const u = new URL(link, origin + key)
      if (u.origin !== origin) {
        clipped = true
        continue
      }
      await collect(u.pathname, depth + 1)
    } catch {
      clipped = true
    }
  }
}
try {
  if (argv) {
    child = spawn(argv[0], argv.slice(1), {
      stdio: ['ignore', 'ignore', 'ignore'],
      detached: true,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    })
    child.on('error', () => {
      fault = true
    })
    let ready = false
    for (let n = 0; n < 50; n++) {
      if (fault || child.exitCode !== null || child.signalCode) break
      try {
        await collect('/')
        ready = true
        break
      } catch {
        await wait(200)
      }
    }
    if (!ready) throw new Error('Development server did not serve the expected port')
  } else {
    for (const dir of ['dist', 'build', 'out', 'apps/web/dist', 'web/dist', 'frontend/dist', '.', 'public']) {
      const candidate = await realpath(dir).catch(() => undefined)
      if (!candidate || !(candidate + sep).startsWith(process.cwd() + sep)) continue
      if ((await stat(candidate + '/index.html').catch(() => undefined))?.isFile()) {
        root = candidate
        break
      }
    }
    if (root) await collect('/index.html')
  }
  process.stdout.write(JSON.stringify({ output, clipped }))
} catch {
  process.stderr.write('Could not load the preview HTML or development server.')
  process.exitCode = 1
} finally {
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await wait(150)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
}
