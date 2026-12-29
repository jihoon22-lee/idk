import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { unzipSync, zipSync, type Zippable } from 'fflate'
import { assertSafeZip } from '@idk/contracts/zip'
import type { BuildRequest, ExecutionConfig, InputFiles, InspectResult, Source } from './types.ts'

export type Tree = Map<string, Buffer>
const MiB = 1024 * 1024
const maxInputBytes = 32 * MiB
const fileLimit = 8 * MiB
const pathLimit = 4096
const decoder = new TextDecoder('utf-8', { fatal: true })
const excluded =
  /^(?:\.git|\.svn|\.hg|node_modules|\.?venv|\.cache|\.turbo|\.next|\.pnpm-store|\.yarn|\.nuxt|dist|build|target|__pycache__|coverage|\.idk(?:-.*)?|\.vscode|\.idea|\.DS_Store|\.npmrc|\.netrc|\.yarnrc(?:\.yml)?|\.pypirc|\.env.*|\.aws|\.ssh|\.gnupg|\.kube|\.docker|\.config|\.claude|\.opencode|\.codex|\.local|id_(?:rsa|ed25519|ecdsa).*|(?:secrets?|credentials?|service[-_]?account)(?:[._-].*)?|.*\.(?:key|pem|cer|crt|p12|pfx|sqlite3?|db|log|zip|tgz|gz|jks))$/i
const dangerousNames = new Set(['.', '..', '__proto__', 'prototype', 'constructor'])
const sensitiveText =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-(?:proj-|ant-)?)[A-Za-z0-9_-]{20,}|(?:api[_-]?key|auth[_-]?token|access[_-]?token|(?<!-)password|secret)\s*["']?\s*[:=]\s*["'][\w+/.-]{12,}["']/i

export function digest(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function assertOwner(owner: string) {
  if (typeof owner !== 'string' || owner.trim().length === 0 || owner.length > 256)
    throw new Error('Missing execution owner')
}

export function safeName(path: string) {
  if (
    !path ||
    typeof path !== 'string' ||
    !path.isWellFormed() ||
    path.length > 500 ||
    /[\\:\x00-\x1f\x7f]/.test(path)
  )
    return false
  const parts = path.split('/')
  return (
    parts.length <= 40 &&
    parts.every((part, index) => {
      // Source modules may be named "build" (including idk's own editor).
      const sourceModule = part === 'build' && parts[index - 1] === 'src'
      return (
        part.length > 0 &&
        part.length <= 255 &&
        !dangerousNames.has(part) &&
        (sourceModule || !excluded.test(part))
      )
    })
  )
}

export function asText(buffer: Buffer) {
  if (buffer.includes(0)) return undefined
  try {
    return decoder.decode(buffer)
  } catch {
    return undefined
  }
}

function sensitive(buffer: Buffer) {
  const contents = asText(buffer)
  return contents !== undefined && sensitiveText.test(contents)
}

export function fingerprint(tree: Tree) {
  const h = createHash('sha256')
  for (const file of [...tree.keys()].sort()) {
    h.update(file)
      .update('\0')
      .update(digest(tree.get(file)!))
      .update('\0')
  }
  return h.digest('hex')
}

function limits(files: number, bytes: number, size: number) {
  if (files > pathLimit || bytes > maxInputBytes || size > fileLimit) {
    throw new Error('Project exceeds limit (4096 files, 32 MiB total, 8 MiB per file)')
  }
}

export async function localRoot(config: ExecutionConfig, ref: string) {
  if (typeof ref !== 'string' || !isAbsolute(ref) || !config.localRoots.includes(resolve(ref))) {
    throw new Error('Choose an exact path allowed by IDK_LOCAL_ROOTS')
  }
  const root = resolve(ref)
  if (root === sep || (await realpath(root)) !== root || !(await lstat(root)).isDirectory()) {
    throw new Error('Project root must be a real directory without symlinks')
  }
  return root
}

const READ_CONCURRENCY = 16
const GITHUB_CACHE_MAX_ENTRIES = 16
const GITHUB_CACHE_MAX_BYTES = 32 * MiB
const githubZipCache = new Map<string, { etag: string; zip: Buffer }>()
let githubZipCacheBytes = 0

/** Read a private snapshot. Do not evaluate repo config, follow links or fetch submodules. */
export async function readDirectory(root: string, signal: AbortSignal): Promise<Tree> {
  const fileEntries: { key: string; path: string }[] = []
  async function collect(relative: string) {
    signal.throwIfAborted()
    const folder = join(root, relative)
    if ((await realpath(folder)) !== folder) throw new Error('Source directory changed during inspection')
    const directory = await opendir(folder)
    const subdirs: string[] = []
    for await (const entry of directory) {
      signal.throwIfAborted()
      const key = relative ? relative + '/' + entry.name : entry.name
      if (!safeName(key) || entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        subdirs.push(key)
        continue
      }
      if (!entry.isFile()) continue
      fileEntries.push({ key, path: join(root, key) })
      if (fileEntries.length > pathLimit) {
        throw new Error('Project exceeds limit (4096 files, 32 MiB total, 8 MiB per file)')
      }
    }
    for (const sub of subdirs) await collect(sub)
  }
  await collect('')
  fileEntries.sort((a, b) => a.key.localeCompare(b.key))
  const results = new Array<Buffer | undefined>(fileEntries.length)
  let bytes = 0
  let count = 0
  let nextIdx = 0
  const worker = async () => {
    for (;;) {
      const idx = nextIdx++
      if (idx >= fileEntries.length) return
      signal.throwIfAborted()
      const { path } = fileEntries[idx]!
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const before = await file.stat()
        if (!before.isFile()) continue
        if (process.platform === 'linux' && (await realpath('/proc/self/fd/' + file.fd)) !== path)
          throw new Error('Source path changed during inspection')
        limits(++count, (bytes += before.size), before.size)
        const data = Buffer.alloc(before.size)
        let offset = 0
        while (offset < before.size) {
          const read = await file.read(data, offset, before.size - offset, offset)
          if (!read.bytesRead) throw new Error('Source changed during inspection')
          offset += read.bytesRead
        }
        const after = await file.stat()
        if (before.size !== after.size || before.ctimeMs !== after.ctimeMs)
          throw new Error('Source changed during inspection')
        if (!sensitive(data)) results[idx] = data
      } finally {
        await file.close()
      }
    }
  }
  const workers = Math.min(READ_CONCURRENCY, Math.max(1, fileEntries.length))
  await Promise.all(Array.from({ length: workers }, () => worker()))
  const out: Tree = new Map()
  for (let i = 0; i < fileEntries.length; i++) {
    const data = results[i]
    if (data !== undefined) out.set(fileEntries[i]!.key, data)
  }
  return out
}

export function archive(tree: Tree): Buffer {
  const files: Zippable = Object.create(null)
  for (const [name, data] of tree) files[name] = data
  return Buffer.from(zipSync(files, { level: 1 }))
}

export function extract(archive: Uint8Array, stripDirectory = false): Tree {
  if (archive.length > maxInputBytes + MiB * 4) throw new Error('Archive is too large')
  assertSafeZip(archive, {
    maxScanEntries: 10_000,
    maxEntryBytes: fileLimit,
    maxTotalBytes: maxInputBytes,
    maxAcceptedEntries: pathLimit,
    accept(name) {
      const path = stripDirectory ? name.split('/').slice(1).join('/') : name
      return safeName(path) && safeName(name)
    },
  })
  let bytes = 0,
    count = 0
  const accepted = new Set<string>()
  const zip = unzipSync(archive, {
    filter(entry) {
      const name = entry.name
      const path = stripDirectory ? name.split('/').slice(1).join('/') : name
      if (!safeName(path) || !safeName(name)) return false
      const effectiveSize = Math.max(entry.originalSize, entry.size)
      limits(++count, (bytes += effectiveSize), effectiveSize)
      if (accepted.has(path)) throw new Error('Duplicate file in archive')
      accepted.add(path)
      return true
    },
  })
  const tree: Tree = new Map()
  let actualTotal = 0
  let actualCount = 0
  for (const [name, data] of Object.entries(zip)) {
    limits(++actualCount, (actualTotal += data.byteLength), data.byteLength)
    const path = stripDirectory ? name.split('/').slice(1).join('/') : name
    const value = Buffer.from(data)
    if (!sensitive(value)) tree.set(path, value)
  }
  return tree
}

export function githubURL(ref: string): URL {
  if (typeof ref !== 'string' || ref.length > 480) throw new Error('Invalid GitHub repository')
  const re = /^(?:https:\/\/github\.com\/)?([\w-]{1,100})\/([\w.-]{1,100}?)(?:\.git)?$/
  const [base, branch = 'HEAD'] = ref.replace(/\/$/, '').split(/#|\/tree\//)
  const m = re.exec(base)
  if (
    !m ||
    /^(?:\.|\.\.)$/.test(m[2]!) ||
    !/^[\w.-]+(?:\/[\w.-]+)*$/.test(branch) ||
    branch.includes('..') ||
    ref.split(/#|\/tree\//).length > 2
  )
    throw new Error('Expected a public github.com/owner/project or owner/project#revision')
  return new URL('https://codeload.github.com/' + m[1] + '/' + m[2] + '/zip/' + branch)
}

export async function readBounded(response: Response, max: number) {
  if (!response.body || Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel()
    throw new Error('Download missing or too large')
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let bytes = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return Buffer.concat(chunks, bytes)
    if ((bytes += value.length) > max) {
      await reader.cancel()
      throw new Error('Download is too large')
    }
    chunks.push(Buffer.from(value))
  }
}

export async function snapshot(config: ExecutionConfig, source: Source, signal: AbortSignal): Promise<Tree> {
  signal.throwIfAborted()
  if (source.kind === 'local') return readDirectory(await localRoot(config, source.ref), signal)
  if (source.kind !== 'github') throw new Error('Unsupported source type')
  const url = githubURL(source.ref)
  const cached = githubZipCache.get(url.href)
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    redirect: 'error',
    credentials: 'omit',
    ...(cached?.etag ? { headers: { 'if-none-match': cached.etag } } : {}),
  })
  let zipBytes: Buffer
  if (response.status === 304 && cached) {
    await response.body?.cancel().catch(() => {})
    zipBytes = cached.zip
  } else {
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(
        'GitHub download failed (HTTP ' + response.status + '). Only public repositories are supported.',
      )
    }
    zipBytes = await readBounded(response, maxInputBytes)
    const etag = response.headers.get('etag')
    if (etag && zipBytes.byteLength <= GITHUB_CACHE_MAX_BYTES) {
      const prev = githubZipCache.get(url.href)
      if (prev) {
        githubZipCacheBytes -= prev.zip.byteLength
        githubZipCache.delete(url.href)
      }
      while (
        githubZipCache.size >= GITHUB_CACHE_MAX_ENTRIES ||
        githubZipCacheBytes + zipBytes.byteLength > GITHUB_CACHE_MAX_BYTES
      ) {
        const oldestKey = githubZipCache.keys().next().value
        if (oldestKey === undefined) break
        const oldest = githubZipCache.get(oldestKey)!
        githubZipCacheBytes -= oldest.zip.byteLength
        githubZipCache.delete(oldestKey)
      }
      githubZipCache.set(url.href, { etag, zip: zipBytes })
      githubZipCacheBytes += zipBytes.byteLength
    }
  }
  const tree = extract(zipBytes, true)
  if (!tree.size) throw new Error('Repository contained no supported project files')
  return tree
}

function rank(name: string) {
  if (/^(README\.md|package\.json|index\.html)$/i.test(name)) return 0
  if (/^(?:src|app)\//.test(name)) return 1
  return /(?:^|\/)(?:package-lock\.json|.*\.lock|.*lock\.yaml)$/.test(name) ? 4 : 2
}

export function inspect(tree: Tree, wanted?: string[]): InspectResult {
  if (wanted && (!Array.isArray(wanted) || wanted.length > 180 || !wanted.every((n) => safeName(n))))
    throw new Error('Invalid source selection')
  const paths = [...tree.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  const eligible: string[] = []
  const files: InputFiles = Object.create(null)
  let bytes = 0,
    count = 0
  for (const path of paths) {
    const raw = tree.get(path)!
    if (raw.length > 640 * 1024) continue
    const text = asText(raw)
    if (text === undefined) continue
    eligible.push(path)
    if (
      wanted
        ? !wanted.includes(path) || bytes + raw.length > 768 * 1024
        : count >= 48 || bytes + raw.length > 128 * 1024
    )
      continue
    files[path] = text
    count++
    bytes += raw.length
  }
  return {
    files,
    digest: fingerprint(tree),
    paths: eligible,
    truncated: wanted ? count !== wanted.length : count !== paths.length,
  }
}

export function combine(source: Tree, req: BuildRequest): Tree {
  if (!req.files || typeof req.files !== 'object' || Array.isArray(req.files))
    throw new Error('A file tree is required')
  const next = new Map(source)
  if (req.deletePaths && !Array.isArray(req.deletePaths)) throw new Error('Expected paths to delete')
  for (const path of req.deletePaths ?? []) {
    if (!safeName(path) || !source.has(path) || Object.hasOwn(req.files, path))
      throw new Error('Invalid file removal')
    next.delete(path)
  }
  for (const [name, text] of Object.entries(req.files)) {
    if (!safeName(name) || typeof text !== 'string' || !text.isWellFormed() || text.includes('\0'))
      throw new Error('Unsupported project filename or file type')
    const data = Buffer.from(text)
    if (data.length > fileLimit || sensitive(data))
      throw new Error('File exceeds size limit or contains sensitive data')
    next.set(name, data)
  }
  let size = 0
  for (const [name, bytes] of next) {
    limits(next.size, (size += bytes.length), bytes.length)
    const parts = name.split('/')
    while (parts.length > 1) {
      parts.pop()
      if (next.has(parts.join('/'))) throw new Error('Project file conflicts with directory')
    }
  }
  if (!next.size) throw new Error('No project files to build')
  return next
}
