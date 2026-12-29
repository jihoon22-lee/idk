import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MiB = 1024 * 1024
const DEFAULT_META_TTL_MS = 5 * 60_000
const MAX_TARBALL_BYTES = 32 * MiB
const MAX_META_BYTES = 8 * MiB

export type CachedRegistryResponse = {
  status: number
  type: string
  body: Buffer
}

function keyHash(normalizedPath: string): string {
  return createHash('sha256').update(normalizedPath).digest('hex')
}

function isTarball(decodedPath: string): boolean {
  return decodedPath.endsWith('.tgz')
}

function verifyIntegrity(body: Buffer, integrity?: string): boolean {
  if (!integrity) return true
  const trimmed = integrity.trim()
  const match = /^(sha512|sha256)-([A-Za-z0-9+/=]+)$/.exec(trimmed)
  if (!match) return false
  const digest = createHash(match[1]).update(body).digest('base64')
  return digest === match[2]
}

function looksLikeGzip(body: Buffer): boolean {
  return body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b
}

async function readSafeFile(file: string, maxBytes: number): Promise<Buffer | undefined> {
  try {
    const handle = await open(file, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size <= 0 || info.size > maxBytes) return undefined
      return await handle.readFile()
    } finally {
      await handle.close()
    }
  } catch {
    return undefined
  }
}

async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`
  await writeFile(tmp, data, { mode: 0o600 })
  try {
    await rename(tmp, file)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

/**
 * Host-side read-through npm/pnpm registry cache stored under execution stateDir.
 * - Tarballs (.tgz) are cached long-term with gzip header + optional SRI integrity verification and LRU pruning.
 * - Package metadata JSON is cached with a short TTL (default 5 minutes).
 * - Filesystem keys are SHA-256 hashes of normalized registry paths; raw URLs never touch disk paths.
 */
export class RegistryCache {
  readonly dir: string
  readonly maxBytes: number
  readonly metaTtlMs: number
  private readonly tarballDir: string
  private readonly metaDir: string
  private pruning?: Promise<void>

  constructor(dir: string, maxBytes = 512 * MiB, metaTtlMs = DEFAULT_META_TTL_MS) {
    this.dir = dir
    this.maxBytes = Math.max(0, maxBytes)
    this.metaTtlMs = Math.max(0, metaTtlMs)
    this.tarballDir = join(dir, 'tarballs')
    this.metaDir = join(dir, 'meta')
  }

  get enabled(): boolean {
    return this.maxBytes > 0
  }

  async get(decodedPath: string, expectedIntegrity?: string): Promise<CachedRegistryResponse | undefined> {
    if (!this.enabled) return undefined
    const hash = keyHash(decodedPath)
    if (isTarball(decodedPath)) {
      const file = join(this.tarballDir, `${hash}.tgz`)
      const body = await readSafeFile(file, MAX_TARBALL_BYTES)
      if (!body) return undefined
      if (!looksLikeGzip(body) || !verifyIntegrity(body, expectedIntegrity)) {
        await rm(file, { force: true }).catch(() => {})
        return undefined
      }
      const now = new Date()
      await utimes(file, now, now).catch(() => {})
      return { status: 200, type: 'application/octet-stream', body }
    }
    if (this.metaTtlMs <= 0) return undefined
    const metaFile = join(this.metaDir, `${hash}.meta.json`)
    const dataFile = join(this.metaDir, `${hash}.json`)
    const rawMeta = await readSafeFile(metaFile, 4096)
    if (!rawMeta) return undefined
    try {
      const meta = JSON.parse(rawMeta.toString('utf8')) as { cachedAt?: number }
      if (typeof meta.cachedAt !== 'number' || Date.now() - meta.cachedAt > this.metaTtlMs) {
        await Promise.all([rm(metaFile, { force: true }), rm(dataFile, { force: true })]).catch(() => {})
        return undefined
      }
    } catch {
      await Promise.all([rm(metaFile, { force: true }), rm(dataFile, { force: true })]).catch(() => {})
      return undefined
    }
    const body = await readSafeFile(dataFile, MAX_META_BYTES)
    if (!body) return undefined
    const now = new Date()
    await utimes(dataFile, now, now).catch(() => {})
    return { status: 200, type: 'application/json', body }
  }

  async set(decodedPath: string, entry: CachedRegistryResponse): Promise<void> {
    if (!this.enabled || entry.status !== 200 || !entry.body.length) return
    if (entry.body.length > this.maxBytes) return
    const hash = keyHash(decodedPath)
    try {
      if (isTarball(decodedPath)) {
        if (entry.body.length > MAX_TARBALL_BYTES || !looksLikeGzip(entry.body)) return
        await mkdir(this.tarballDir, { recursive: true, mode: 0o700 })
        await writeAtomic(join(this.tarballDir, `${hash}.tgz`), entry.body)
      } else {
        if (this.metaTtlMs <= 0 || entry.body.length > MAX_META_BYTES) return
        await mkdir(this.metaDir, { recursive: true, mode: 0o700 })
        await writeAtomic(join(this.metaDir, `${hash}.json`), entry.body)
        await writeAtomic(join(this.metaDir, `${hash}.meta.json`), JSON.stringify({ cachedAt: Date.now() }))
      }
      await this.prune()
    } catch {
      // Cache write errors are non-fatal; upstream response is still returned.
    }
  }

  async prune(): Promise<void> {
    if (!this.enabled) return
    if (this.pruning) return this.pruning
    this.pruning = (async () => {
      const files: { path: string; size: number; mtimeMs: number; companion?: string }[] = []
      let total = 0
      for (const bucket of [this.tarballDir, this.metaDir]) {
        const names = await readdir(bucket).catch(() => [] as string[])
        for (const name of names) {
          if (name.endsWith('.tmp') || name.endsWith('.meta.json')) continue
          const full = join(bucket, name)
          const info = await stat(full).catch(() => undefined)
          if (!info?.isFile()) continue
          const companion =
            bucket === this.metaDir && name.endsWith('.json')
              ? join(bucket, name.slice(0, -5) + '.meta.json')
              : undefined
          total += info.size
          files.push({ path: full, size: info.size, mtimeMs: info.mtimeMs, companion })
        }
      }
      if (total <= this.maxBytes) return
      files.sort((a, b) => a.mtimeMs - b.mtimeMs)
      const target = Math.floor(this.maxBytes * 0.85)
      for (const item of files) {
        if (total <= target) break
        await rm(item.path, { force: true }).catch(() => {})
        if (item.companion) await rm(item.companion, { force: true }).catch(() => {})
        total -= item.size
      }
    })().finally(() => {
      this.pruning = undefined
    })
    return this.pruning
  }
}
