import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, mkdir, open, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ServerMode } from './ports.ts'

export interface ServerConfig {
  mode: ServerMode
  origin: string
  origins: ReadonlySet<string>
  port: number
  host: string
  dataDir: string
  webDir: string | false
  databaseUrl: string
  dbPoolMax: number
  secret: Buffer
  trustProxy?: number | string[]
  metricsToken?: string
  admin?: { email: string; password: string }
  s3?: { bucket: string; endpoint?: string; region: string }
  quotas: {
    attachmentBytes: number
    historyBytes: number
    perUserParallel: number
    parallel: number
    pending: number
    runsPerDay: number
    maxRunSeconds: number
    cloudSecondsPerDay: number
    sandboxSeconds: number
  }
}

function integer(name: string, value: string | undefined, fallback: number, max: number) {
  if (!value) return fallback
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error(`${name} must be an integer in the range 1–${max}`)
  }
  return n
}

function parseTrustProxy(value: string | undefined): number | string[] | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  if (/^-?\d+$/.test(trimmed)) {
    const hops = Number(trimmed)
    if (!Number.isSafeInteger(hops) || hops < 1 || hops > 64) {
      throw new Error('IDK_TRUST_PROXY hop count must be an integer in the range 1–64')
    }
    return hops
  }
  const list = trimmed
    .split(',')
    .map((network) => network.trim())
    .filter(Boolean)
  return list.length ? list : undefined
}

async function localSecret(dir: string): Promise<Buffer> {
  const file = join(dir, 'master.key')
  await mkdir(dir, { mode: 0o700, recursive: true })
  const read = async () => {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const st = await handle.stat()
      if (!st.isFile() || st.size !== 32 || (st.mode & 0o077) !== 0) {
        throw new Error('Expected a private 32-byte master.key')
      }
      return await handle.readFile()
    } finally {
      await handle.close()
    }
  }
  try {
    return await read()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  // Publish a fully written key once, even on concurrent first start.
  const temp = join(dir, `.master-${randomUUID()}`)
  await writeFile(temp, randomBytes(32), { mode: 0o600, flag: 'wx' })
  try {
    await link(temp, file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  } finally {
    await unlink(temp)
  }
  return read()
}

export async function serverConfig(env: NodeJS.ProcessEnv = process.env): Promise<ServerConfig> {
  const mode = env.IDK_MODE ?? 'self'
  if (mode !== 'self' && mode !== 'public') throw new Error('Invalid IDK_MODE (self or public)')
  const port = integer('PORT', env.IDK_PORT || env.PORT, 4310, 65535)
  const host = env.IDK_HOST || env.HOST || '127.0.0.1'
  const dataDir = resolve(
    env.IDK_DATA_DIR || join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'idk-explore'),
  )
  const base = new URL(env.IDK_ORIGIN || `http://localhost:${port}`)
  if (
    !['https:', 'http:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  ) {
    throw new Error('IDK_ORIGIN must be an HTTP(S) origin without any path, credentials or query')
  }
  if (mode === 'public' && (base.protocol !== 'https:' || !env.IDK_SECRET)) {
    throw new Error('Public hosting requires HTTPS IDK_ORIGIN and a private IDK_SECRET')
  }
  if (env.IDK_SECRET !== undefined && Buffer.byteLength(env.IDK_SECRET.trim()) < 32) {
    throw new Error('IDK_SECRET must be a random value of at least 32 bytes')
  }
  const metricsToken = env.IDK_METRICS_TOKEN?.trim() || undefined
  if (metricsToken !== undefined && Buffer.byteLength(metricsToken) < 16) {
    throw new Error('IDK_METRICS_TOKEN must be at least 16 bytes')
  }
  if (
    Boolean(env.IDK_ADMIN_EMAIL) !== Boolean(env.IDK_ADMIN_PASSWORD) ||
    (mode === 'public' && env.IDK_ADMIN_EMAIL)
  ) {
    throw new Error('Set IDK_ADMIN_EMAIL and IDK_ADMIN_PASSWORD together in self-hosted mode only')
  }
  const origins = new Set([base.origin])
  if (mode === 'self' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
    for (const hostname of ['127.0.0.1', 'localhost', '[::1]']) {
      origins.add(
        new URL(`${base.protocol}//${hostname}:${base.port || (base.protocol === 'https:' ? 443 : 80)}`)
          .origin,
      )
      if (env.NODE_ENV !== 'production' && base.protocol === 'http:') {
        origins.add(`http://${hostname}:5173`)
      }
    }
  }
  const parallel = integer('IDK_WORKERS', env.IDK_WORKERS, 4, 64)
  const dbPoolMax = integer(
    'IDK_DB_POOL_MAX',
    env.IDK_DB_POOL_MAX,
    Math.min(40, Math.max(16, parallel * 3)),
    100,
  )
  return {
    mode,
    origin: base.origin,
    origins,
    port,
    host,
    dataDir,
    webDir:
      env.IDK_WEB_DIR === '-'
        ? false
        : resolve(env.IDK_WEB_DIR || fileURLToPath(new URL('../../web/dist', import.meta.url))),
    databaseUrl: env.DATABASE_URL || 'postgresql://127.0.0.1:5432/idk',
    dbPoolMax,
    trustProxy: parseTrustProxy(env.IDK_TRUST_PROXY),
    metricsToken,
    secret: env.IDK_SECRET
      ? createHash('sha256').update(env.IDK_SECRET).digest()
      : await localSecret(dataDir),
    admin:
      env.IDK_ADMIN_EMAIL && env.IDK_ADMIN_PASSWORD
        ? { email: env.IDK_ADMIN_EMAIL, password: env.IDK_ADMIN_PASSWORD }
        : undefined,
    s3: env.IDK_S3_BUCKET
      ? {
          bucket: env.IDK_S3_BUCKET,
          endpoint: env.IDK_S3_ENDPOINT || undefined,
          region: env.IDK_S3_REGION || env.AWS_REGION || 'us-east-1',
        }
      : undefined,
    quotas: {
      attachmentBytes:
        integer('IDK_STORAGE_MB', env.IDK_STORAGE_MB, mode === 'self' ? 1024 : 100, 1048576) * 1024 * 1024,
      historyBytes:
        integer('IDK_HISTORY_MB', env.IDK_HISTORY_MB, mode === 'self' ? 2048 : 512, 1048576) * 1024 * 1024,
      parallel,
      perUserParallel: integer('IDK_USER_PARALLEL', env.IDK_USER_PARALLEL, 3, 64),
      pending: integer('IDK_PENDING_RUNS', env.IDK_PENDING_RUNS, 24, 4096),
      runsPerDay: integer('IDK_RUNS_PER_DAY', env.IDK_RUNS_PER_DAY, mode === 'self' ? 1000 : 100, 100000),
      maxRunSeconds: integer('IDK_MAX_RUN_SECONDS', env.IDK_MAX_RUN_SECONDS, 1800, 1800),
      cloudSecondsPerDay: integer(
        'IDK_CLOUD_SECONDS_PER_DAY',
        env.IDK_CLOUD_SECONDS_PER_DAY,
        mode === 'self' ? 86400 : 1800,
        86_400_000,
      ),
      sandboxSeconds: Math.ceil(
        integer('IDK_EXECUTION_TIMEOUT_MS', env.IDK_EXECUTION_TIMEOUT_MS, 120_000, 600_000) / 1000,
      ),
    },
  }
}
