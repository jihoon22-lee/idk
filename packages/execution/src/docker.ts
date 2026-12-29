import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { execFile } from 'node:child_process'
import { beginTask, type Box, type Output, type RunOptions } from './boxes.ts'
import { RegistryCache } from './cache.ts'
import { readBounded, type Tree } from './files.ts'
import { installCommands } from './dependencies.ts'
import type { ExecutionConfig, ExecutionOptions } from './types.ts'

const command = promisify(execFile)
const MiB = 1024 * 1024
const REGISTRY_CONCURRENCY = 12
const REGISTRY_FETCH_TIMEOUT_MS = 20_000
const MAX_INTEGRITY_ENTRIES = 4096

function extractPackumentIntegrities(body: Buffer, out: Map<string, string>) {
  try {
    const parsed = JSON.parse(body.toString('utf8')) as {
      versions?: Record<string, { dist?: { tarball?: unknown; integrity?: unknown } }>
    }
    if (!parsed?.versions || typeof parsed.versions !== 'object') return
    for (const ver of Object.values(parsed.versions)) {
      const tarball = ver?.dist?.tarball
      const integrity = ver?.dist?.integrity
      if (typeof tarball !== 'string' || typeof integrity !== 'string') continue
      try {
        const u = new URL(tarball)
        if (u.origin !== 'https://registry.npmjs.org') continue
        const decodedTarballPath = decodeURIComponent(u.pathname)
        if (!decodedTarballPath.endsWith('.tgz')) continue
        if (out.size >= MAX_INTEGRITY_ENTRIES && !out.has(decodedTarballPath)) {
          const oldest = out.keys().next().value
          if (oldest !== undefined) out.delete(oldest)
        }
        out.set(decodedTarballPath, integrity.trim())
      } catch {
        // Ignore malformed tarball URLs in packuments.
      }
    }
  } catch {
    // Non-JSON or malformed packument; skip integrity indexing.
  }
}

function isPidDead(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/** Non-fatally removes stale or orphaned Docker containers left behind by expired or dead runner invocations. */
export async function reapOrphanContainers(dockerBin: string, maxTimeoutMs = 600_000): Promise<string[]> {
  try {
    const { stdout } = await command(
      dockerBin,
      ['ps', '-a', '--no-trunc', '--filter', 'label=idk.execution', '--format', '{{.ID}}'],
      { timeout: 5_000, maxBuffer: 256 * 1024 },
    )
    const ids = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((id) => /^[a-f0-9]{12,64}$/.test(id))
    if (!ids.length) return []
    const { stdout: inspected } = await command(
      dockerBin,
      [
        'container',
        'inspect',
        '--format',
        '{{.Id}}\t{{.Created}}\t{{.State.StartedAt}}\t{{.State.Status}}\t{{index .Config.Labels "idk.execution"}}\t{{index .Config.Labels "idk.runner.pid"}}\t{{index .Config.Labels "idk.runner.host"}}',
        ...ids,
      ],
      { timeout: 10_000, maxBuffer: 512 * 1024 },
    )
    const now = Date.now()
    const currentHost = hostname()
    const removed: string[] = []
    for (const line of inspected.split(/\r?\n/)) {
      if (!line.trim()) continue
      const [id, created, startedAt, , execLabel, pidStr, ownerHost] = line.split('\t')
      if (!id || !/^[a-f0-9]{64}$/.test(id) || !execLabel) continue
      const createdMs = Date.parse(created || '')
      const startedMs = startedAt && !startedAt.startsWith('0001-') ? Date.parse(startedAt) : Number.NaN
      const referenceMs = Number.isFinite(startedMs) ? startedMs : createdMs
      const expired = Number.isFinite(referenceMs) && now - referenceMs > maxTimeoutMs
      const ownerPid = pidStr ? Number(pidStr) : Number.NaN
      const sameHost = !ownerHost || ownerHost === currentHost
      const deadOwner =
        sameHost &&
        Number.isSafeInteger(ownerPid) &&
        ownerPid > 0 &&
        ownerPid !== process.pid &&
        isPidDead(ownerPid)
      if (!expired && !deadOwner) continue
      const res = await command(dockerBin, ['rm', '--force', id], { timeout: 15_000 }).catch(() => undefined)
      if (res) removed.push(id)
    }
    return removed
  } catch {
    return []
  }
}
const unpack = [
  "const fs=require('fs'),path=require('path')",
  "const list=JSON.parse(fs.readFileSync(0,'utf8'))",
  "for (const [name,base64] of list) { fs.mkdirSync(path.dirname(name),{recursive:true}); fs.writeFileSync(name,Buffer.from(base64,'base64'),{flag:'wx',mode:0o644}) }",
].join(';\n')

/** The origin and request method are fixed by the runner, never by a model. */
export async function registryFetch(
  path: string,
  signal: AbortSignal,
  cache?: RegistryCache,
  integrityMap?: Map<string, string>,
) {
  let decoded = ''
  try {
    decoded = decodeURIComponent(path)
  } catch {
    throw new Error('Invalid package path')
  }
  if (
    typeof path !== 'string' ||
    !/^\/(?:@[\w.-]+\/)?[\w._~-]+(?:\/-\/[\w._+~-]+\.tgz)?$/.test(decoded) ||
    decoded.length > 560 ||
    decoded.includes('..')
  )
    throw new Error('Only npm registry package metadata and tarballs are permitted')
  const url = new URL(path, 'https://registry.npmjs.org')
  if (url.origin !== 'https://registry.npmjs.org' || url.username || url.password)
    throw new Error('Invalid registry')
  const binary = decoded.endsWith('.tgz')
  const expectedIntegrity = binary ? integrityMap?.get(decoded) : undefined
  if (cache?.enabled) {
    const cached = await cache.get(decoded, expectedIntegrity)
    if (cached) {
      if (!binary && integrityMap) extractPackumentIntegrities(cached.body, integrityMap)
      return cached
    }
  }
  const doFetch = async () => {
    const stale = !binary && cache?.enabled ? await cache.getStaleMeta(decoded) : undefined
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS)])
    const headers: Record<string, string> = {
      accept: 'application/vnd.npm.install-v1+json, application/json;q=0.8, */*',
    }
    if (stale?.etag) headers['if-none-match'] = stale.etag
    const res = await fetch(url, {
      signal: fetchSignal,
      redirect: 'error',
      credentials: 'omit',
      headers,
    })
    if (res.status === 304 && stale) {
      await res.body?.cancel().catch(() => {})
      const nextEtag = res.headers.get('etag') ?? stale.etag
      await cache?.revalidateMeta(decoded, nextEtag)
      if (integrityMap) extractPackumentIntegrities(stale.body, integrityMap)
      return { status: 200, type: 'application/json', body: stale.body, etag: nextEtag }
    }
    const etag = !binary ? (res.headers.get('etag') ?? undefined) : undefined
    const entry = {
      status: res.status,
      type: binary ? 'application/octet-stream' : 'application/json',
      body: await readBounded(res, binary ? 32 * MiB : 8 * MiB),
      ...(etag ? { etag } : {}),
    }
    if (cache?.enabled && entry.status === 200) {
      await cache.set(decoded, entry, expectedIntegrity)
    }
    if (!binary && entry.status === 200 && integrityMap) {
      extractPackumentIntegrities(entry.body, integrityMap)
    }
    return entry
  }
  return cache?.enabled ? cache.fetchOnce(decoded, doFetch) : doFetch()
}

export class DockerBox implements Box {
  private readonly job = randomUUID()
  private readonly name = 'idk-build-' + this.job
  private readonly cache: RegistryCache
  private readonly tarballIntegrity = new Map<string, string>()
  private id = ''
  private starting = false
  constructor(
    private readonly cfg: ExecutionConfig,
    private readonly options: ExecutionOptions,
  ) {
    this.cache = new RegistryCache(join(cfg.stateDir, 'registry-cache'), (cfg.registryCacheMiB ?? 512) * MiB)
  }
  async start() {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.@:/-]*$/.test(this.cfg.image))
      throw new Error('Invalid Docker image setting')
    this.options.signal.throwIfAborted()
    this.starting = true
    const memory = this.cfg.memoryMiB ?? 768
    if (!Number.isSafeInteger(memory) || memory < 384 || memory > 4096)
      throw new Error('Invalid memory limit')
    // Keep total tmpfs strictly <= 60% of container memory so staging never triggers OOM kills.
    const maxTmpfsMiB = Math.floor(memory * 0.6)
    const tmpMiB = Math.min(256, Math.max(64, Math.floor(maxTmpfsMiB * 0.35)))
    const workspaceMiB = Math.max(64, maxTmpfsMiB - tmpMiB)
    const { stdout } = await command(
      this.cfg.dockerBin,
      [
        'run',
        '--pull=never',
        '--detach',
        '--init',
        '--read-only',
        '--network=none',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--user=1000:1000',
        '--pids-limit=96',
        '--cpus=1',
        '--memory=' + memory + 'm',
        '--memory-swap=' + memory + 'm',
        '--ulimit',
        'nofile=1024:1024',
        '--tmpfs',
        '/workspace:rw,nosuid,nodev,exec,size=' + workspaceMiB * MiB + ',uid=1000,gid=1000,mode=0700',
        '--tmpfs',
        '/tmp:rw,nosuid,nodev,noexec,size=' + tmpMiB * MiB + ',uid=1000,gid=1000,mode=0700',
        '--workdir=/workspace',
        '--env=HOME=/tmp',
        '--env=CI=1',
        '--env=npm_config_cache=/tmp/npm',
        '--env=PATH=/workspace/.idk-tools/node_modules/.bin:/usr/local/bin:/usr/bin:/bin',
        '--label',
        'idk.execution=' + this.job,
        '--label',
        'idk.runner.pid=' + process.pid,
        '--label',
        'idk.runner.host=' + hostname(),
        '--name',
        this.name,
        '--log-driver=none',
        '--rm',
        this.cfg.image,
        'node',
        '-e',
        'setTimeout(()=>process.exit(0),' + (this.cfg.timeoutMs + 15_000) + ')',
      ],
      { signal: this.options.signal, timeout: 30_000, maxBuffer: 65_536 },
    )
    if (!/^[a-f0-9]{64}$/.test(stdout.trim())) throw new Error('No Docker container ID returned')
    this.id = stdout.trim()
  }
  async install(manifests: Tree) {
    await this.write(manifests)
    const script = await readFile(new URL('./registry.mjs', import.meta.url), 'utf8')
    const commands = installCommands(manifests, '<registry>')
    return this.exec(
      ['node', '--input-type=module', '-e', script, JSON.stringify(commands)],
      {},
      undefined,
      true,
    )
  }
  async write(files: Tree) {
    const input = JSON.stringify([...files].map(([key, b]) => [key, b.toString('base64')]))
    const result = await this.exec(['node', '-e', unpack], { capture: true }, input)
    if (result.code !== 0) throw new Error('Could not stage the build files in Docker')
  }
  async run(argv: string[], opts: RunOptions = {}) {
    return this.exec(argv, opts)
  }
  private async exec(argv: string[], opts: RunOptions, input?: string, registry = false): Promise<Output> {
    if (!this.id) throw new Error('Container is not started')
    const { signal } = this.options
    signal.throwIfAborted()
    const abort = new AbortController()
    const relaySignal = AbortSignal.any([signal, abort.signal])
    const child = spawn(
      this.cfg.dockerBin,
      ['exec', ...(input || registry ? ['-i'] : []), this.id, ...argv],
      { stdio: 'pipe', signal },
    )
    const exit = once(child, 'close')
    const obs = beginTask(this.options, argv, opts.capture || registry)
    let received = 0,
      requests = 0,
      relayBytes = 0
    let failed: Error | undefined
    const fail = (error: Error) => {
      if (failed) return
      failed = error
      abort.abort()
      child.kill('SIGKILL')
    }
    const collect = (chunk: Buffer, err: boolean) => {
      try {
        if ((received += chunk.length) > 16 * MiB) throw new Error('Process output limit exceeded')
        obs.add(chunk, err)
      } catch (e) {
        fail(e as Error)
      }
    }
    child.stdout.on('data', (c: Buffer) => {
      if (!registry) collect(c, false)
    })
    child.stderr.on('data', (c: Buffer) => collect(c, true))
    child.stdin.on('error', (e: Error) => {
      if (!child.killed && child.exitCode === null) fail(e)
    })
    if (registry) {
      const maxRequests = this.cfg.registryMaxRequests ?? 800
      const maxRelayBytes = (this.cfg.registryMaxMiB ?? 320) * MiB
      const requestsReader = createInterface({ input: child.stdout, crlfDelay: Infinity })
      let inFlight = 0
      const queue: (() => void)[] = []
      const acquire = async () => {
        if (inFlight < REGISTRY_CONCURRENCY) {
          inFlight++
          return
        }
        await new Promise<void>((resolve) => queue.push(resolve))
        inFlight++
      }
      const release = () => {
        inFlight--
        const next = queue.shift()
        if (next) next()
      }
      requestsReader.on('line', (line) => {
        void (async () => {
          const { id, path } = JSON.parse(line)
          if (!Number.isInteger(id) || ++requests > maxRequests || typeof path !== 'string')
            throw new Error('Package request limit exceeded')
          await acquire()
          try {
            if (relaySignal.aborted) return
            const { status, type, body } = await registryFetch(
              path,
              relaySignal,
              this.cache,
              this.tarballIntegrity,
            )
            if ((relayBytes += body.length) > maxRelayBytes)
              throw new Error('Dependency download limit exceeded')
            if (!relaySignal.aborted) {
              child.stdin.write(JSON.stringify({ id, status, type, data: body.toString('base64') }) + '\n')
            }
          } finally {
            release()
          }
        })().catch((error) => {
          if (!abort.signal.aborted) fail(error)
        })
      })
    } else child.stdin.end(input)
    try {
      const [code] = await exit
      signal.throwIfAborted()
      if (failed) throw failed
      if (typeof code !== 'number') throw new Error('No process exit code returned')
      return obs.finish(code)
    } finally {
      abort.abort()
    }
  }
  async close() {
    if (!this.starting) return
    const inspect = async () => {
      try {
        return (
          await command(
            this.cfg.dockerBin,
            [
              'container',
              'inspect',
              '--format',
              '{{.Id}} {{index .Config.Labels "idk.execution"}}',
              this.id || this.name,
            ],
            { timeout: 15_000 },
          )
        ).stdout.trim()
      } catch (e) {
        if (/No such (?:container|object)/i.test((e as Error).message)) return ''
        throw e
      }
    }
    // Docker can report "removal in progress" while the --rm cleanup finishes.
    // Reconfirm identity before retrying and never treat a daemon timeout as absence.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await wait(300 * attempt)
      const actual = await inspect().catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || attempt === 2) throw error
        return undefined
      })
      if (actual === undefined) continue
      if (actual === '') return
      const [id, tag] = actual.split(' ')
      if (tag !== this.job || !/^[0-9a-f]{64}$/.test(id) || (this.id && this.id !== id))
        throw new Error('Unknown Docker container identity')
      const removed = await command(this.cfg.dockerBin, ['container', 'rm', '--force', id], {
        timeout: 20_000,
      }).catch(() => undefined)
      if (removed?.stdout.trim() === id) return
    }
    if (await inspect()) throw new Error('Docker cleanup not confirmed')
  }
}
