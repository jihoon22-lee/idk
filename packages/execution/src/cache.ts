import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MiB = 1024 * 1024
const DEFAULT_META_TTL_MS = 5 * 60_000
const DEFAULT_UTIMES_THROTTLE_MS = 60 * 60_000
const MAX_TARBALL_BYTES = 32 * MiB
const MAX_META_BYTES = 8 * MiB

export type CachedRegistryResponse = {
  status: number
  type: string
  body: Buffer
  etag?: string
}

export type StaleMetaEntry = {
  etag?: string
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
  private readonly utimesThrottleMs: number
  private readonly lastTouch = new Map<string, number>()
  private readonly trackedSizes = new Map<string, number>()
  private readonly inFlight = new Map<string, Promise<CachedRegistryResponse>>()
  private trackedTotal: number | undefined
  private pruning?: Promise<void>

  constructor(dir: string, maxBytes = 512 * MiB, metaTtlMs = DEFAULT_META_TTL_MS) {
    this.dir = dir
    this.maxBytes = Math.max(0, maxBytes)
    this.metaTtlMs = Math.max(0, metaTtlMs)
    this.tarballDir = join(dir, 'tarballs')
    this.metaDir = join(dir, 'meta')
    // Keep tight-budget test caches deterministic while throttling production utimes writes to 1h.
    this.utimesThrottleMs = this.maxBytes > MiB ? DEFAULT_UTIMES_THROTTLE_MS : 0
  }

  get enabled(): boolean {
    return this.maxBytes > 0
  }

  private maybeTouch(file: string) {
    const now = Date.now()
    const prev = this.lastTouch.get(file) ?? 0
    if (this.utimesThrottleMs > 0 && now - prev < this.utimesThrottleMs) return
    this.lastTouch.set(file, now)
    if (this.lastTouch.size > 4096) {
      const oldest = this.lastTouch.keys().next().value
      if (oldest !== undefined) this.lastTouch.delete(oldest)
    }
    const ts = new Date(now)
    void utimes(file, ts, ts).catch(() => {})
  }

  private recordSize(file: string, size: number) {
    if (this.trackedTotal === undefined) return
    const prev = this.trackedSizes.get(file) ?? 0
    this.trackedSizes.set(file, size)
    this.trackedTotal = Math.max(0, this.trackedTotal - prev + size)
  }

  private forgetSize(file: string) {
    if (this.trackedTotal === undefined) return
    const prev = this.trackedSizes.get(file)
    if (prev !== undefined) {
      this.trackedSizes.delete(file)
      this.trackedTotal = Math.max(0, this.trackedTotal - prev)
    }
  }

  /** Deduplicates concurrent identical upstream registry requests (Singleflight). */
  fetchOnce(key: string, loader: () => Promise<CachedRegistryResponse>): Promise<CachedRegistryResponse> {
    const existing = this.inFlight.get(key)
    if (existing) return existing
    const task = loader().finally(() => {
      if (this.inFlight.get(key) === task) this.inFlight.delete(key)
    })
    this.inFlight.set(key, task)
    return task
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
        this.forgetSize(file)
        return undefined
      }
      this.maybeTouch(file)
      return { status: 200, type: 'application/octet-stream', body }
    }
    if (this.metaTtlMs <= 0) return undefined
    const metaFile = join(this.metaDir, `${hash}.meta.json`)
    const dataFile = join(this.metaDir, `${hash}.json`)
    const rawMeta = await readSafeFile(metaFile, 4096)
    if (!rawMeta) return undefined
    let etag: string | undefined
    try {
      const meta = JSON.parse(rawMeta.toString('utf8')) as { cachedAt?: number; etag?: string }
      if (typeof meta.etag === 'string' && meta.etag) etag = meta.etag
      if (typeof meta.cachedAt !== 'number' || Date.now() - meta.cachedAt > this.metaTtlMs) {
        if (!etag) {
          await Promise.all([rm(metaFile, { force: true }), rm(dataFile, { force: true })]).catch(() => {})
          this.forgetSize(dataFile)
        }
        return undefined
      }
    } catch {
      await Promise.all([rm(metaFile, { force: true }), rm(dataFile, { force: true })]).catch(() => {})
      this.forgetSize(dataFile)
      return undefined
    }
    const body = await readSafeFile(dataFile, MAX_META_BYTES)
    if (!body) return undefined
    this.maybeTouch(dataFile)
    return { status: 200, type: 'application/json', body, ...(etag ? { etag } : {}) }
  }

  /** Returns a stale cached metadata entry when an ETag is available for 304 revalidation. */
  async getStaleMeta(decodedPath: string): Promise<StaleMetaEntry | undefined> {
    if (!this.enabled || isTarball(decodedPath) || this.metaTtlMs <= 0) return undefined
    const hash = keyHash(decodedPath)
    const metaFile = join(this.metaDir, `${hash}.meta.json`)
    const dataFile = join(this.metaDir, `${hash}.json`)
    const rawMeta = await readSafeFile(metaFile, 4096)
    if (!rawMeta) return undefined
    try {
      const meta = JSON.parse(rawMeta.toString('utf8')) as { etag?: string }
      if (typeof meta.etag !== 'string' || !meta.etag) return undefined
      const body = await readSafeFile(dataFile, MAX_META_BYTES)
      if (!body) return undefined
      return { etag: meta.etag, body }
    } catch {
      return undefined
    }
  }

  async revalidateMeta(decodedPath: string, etag?: string): Promise<void> {
    if (!this.enabled || isTarball(decodedPath) || this.metaTtlMs <= 0) return
    const hash = keyHash(decodedPath)
    const metaFile = join(this.metaDir, `${hash}.meta.json`)
    await writeAtomic(metaFile, JSON.stringify({ cachedAt: Date.now(), ...(etag ? { etag } : {}) })).catch(
      () => {},
    )
  }

  async set(decodedPath: string, entry: CachedRegistryResponse, expectedIntegrity?: string): Promise<void> {
    if (!this.enabled || entry.status !== 200 || !entry.body.length) return
    if (entry.body.length > this.maxBytes) return
    const hash = keyHash(decodedPath)
    try {
      let targetFile: string
      if (isTarball(decodedPath)) {
        if (
          entry.body.length > MAX_TARBALL_BYTES ||
          !looksLikeGzip(entry.body) ||
          !verifyIntegrity(entry.body, expectedIntegrity)
        )
          return
        await mkdir(this.tarballDir, { recursive: true, mode: 0o700 })
        targetFile = join(this.tarballDir, `${hash}.tgz`)
        await writeAtomic(targetFile, entry.body)
      } else {
        if (this.metaTtlMs <= 0 || entry.body.length > MAX_META_BYTES) return
        await mkdir(this.metaDir, { recursive: true, mode: 0o700 })
        targetFile = join(this.metaDir, `${hash}.json`)
        await writeAtomic(targetFile, entry.body)
        await writeAtomic(
          join(this.metaDir, `${hash}.meta.json`),
          JSON.stringify({ cachedAt: Date.now(), ...(entry.etag ? { etag: entry.etag } : {}) }),
        )
      }
      if (this.trackedTotal === undefined) {
        await this.prune()
      } else {
        this.recordSize(targetFile, entry.body.length)
        if (this.trackedTotal > this.maxBytes) {
          await this.prune()
        }
      }
    } catch {
      // Cache write errors are non-fatal; upstream response is still returned.
    }
  }

  async prune(): Promise<void> {
    if (!this.enabled) return
    if (this.pruning) return this.pruning
    this.pruning = (async () => {
      const files: { path: string; size: number; mtimeMs: number; companion?: string }[] = []
      const nextSizes = new Map<string, number>()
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
          nextSizes.set(full, info.size)
          files.push({ path: full, size: info.size, mtimeMs: info.mtimeMs, companion })
        }
      }
      if (total > this.maxBytes) {
        files.sort((a, b) => a.mtimeMs - b.mtimeMs)
        const target = Math.floor(this.maxBytes * 0.85)
        for (const item of files) {
          if (total <= target) break
          await rm(item.path, { force: true }).catch(() => {})
          if (item.companion) await rm(item.companion, { force: true }).catch(() => {})
          nextSizes.delete(item.path)
          total -= item.size
        }
      }
      this.trackedSizes.clear()
      for (const [k, v] of nextSizes) this.trackedSizes.set(k, v)
      this.trackedTotal = total
    })().finally(() => {
      this.pruning = undefined
    })
    return this.pruning
  }
}
