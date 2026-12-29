import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ProviderError, parse, type Connection, type ObjectMap } from './protocol.ts'

export interface ChildWatchdog {
  ttfbTimeoutMs?: number
  idleTimeoutMs?: number
}

/** One owned native transport per operation. No shell or workspace selected by a prompt. */
export class ProcessChannel {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly closed: Promise<void>
  private readonly signal: AbortSignal
  private readonly watchdog?: ChildWatchdog
  private closeTask?: Promise<void>
  private watchdogTripped = false

  constructor(
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    readonly cwd: string,
    signal: AbortSignal,
    watchdog?: ChildWatchdog,
  ) {
    this.signal = signal
    this.watchdog = watchdog
    this.child = spawn(command, args, {
      shell: false,
      detached: true,
      env,
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.closed = new Promise((resolve) => {
      this.child.once('close', () => resolve())
    })
    this.child.on('error', this.abort)
    this.child.stdin.on('error', this.abort)
    this.child.stdout.on('error', this.abort)
    this.child.stderr.on('error', this.abort)
    // Drain stderr without retaining credentials or diagnostics.
    this.child.stderr.resume()
    signal.addEventListener('abort', this.abort, { once: true })
    if (signal.aborted) this.abort()
  }

  private abort = () => {
    void this.close().catch(() => {})
  }

  private sendSignal(signal: NodeJS.Signals | 0) {
    if (!this.child.pid) return false
    try {
      process.kill(-this.child.pid, signal)
      return true
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false
      throw new ProviderError('cleanup')
    }
  }

  private async terminate() {
    this.signal.removeEventListener('abort', this.abort)
    this.child.stdin.destroy()
    this.sendSignal('SIGTERM')
    await Promise.race([this.closed, delay(700, undefined, { ref: false })])
    if (this.sendSignal(0)) this.sendSignal('SIGKILL')
    const ok = await Promise.race([this.closed.then(() => true), delay(1500, false, { ref: false })])
    if (!ok) throw new ProviderError('cleanup')
    if (this.sendSignal(0)) {
      for (let n = 0; n < 20; n++) {
        await delay(25)
        if (!this.sendSignal(0)) return
      }
      throw new ProviderError('cleanup')
    }
  }

  close() {
    this.closeTask ??= this.terminate()
    return this.closeTask
  }

  send(message: ObjectMap) {
    this.signal.throwIfAborted()
    if (this.child.stdin.destroyed) throw new ProviderError('transport')
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  async *lines() {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let line = ''
    let total = 0
    let seenFirstByte = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      if (timer) clearTimeout(timer)
      const ms = seenFirstByte ? this.watchdog?.idleTimeoutMs : this.watchdog?.ttfbTimeoutMs
      if (!ms || ms <= 0) return
      timer = setTimeout(() => {
        this.watchdogTripped = true
        void this.close().catch(() => {})
      }, ms)
      timer.unref()
    }
    const iterator = this.child.stdout.iterator({ destroyOnReturn: false })
    arm()
    try {
      for await (const data of iterator) {
        seenFirstByte = true
        arm()
        this.signal.throwIfAborted()
        total += data.length
        if (total > 64 * 1024 * 1024) throw new ProviderError('limit')
        line += decoder.decode(data, { stream: true })
        const parts = line.split('\n')
        line = parts.pop()!
        for (const part of parts) if (part.trim()) yield part.trim()
        if (line.length > 8 * 1024 * 1024) throw new ProviderError('limit')
      }
      if (this.watchdogTripped) throw new ProviderError('timeout')
      const last = (line + decoder.decode()).trim()
      if (last) yield last
    } finally {
      if (timer) clearTimeout(timer)
      this.child.stdout.resume()
    }
  }

  async *messages() {
    for await (const line of this.lines()) {
      if (!line.startsWith('{')) continue
      yield parse(line)
    }
    throw new ProviderError('incomplete')
  }
}

/** Probes always use a fresh home. Running an enabled harness uses its own authentication. */
export async function withChild<T>(
  connection: Connection,
  args: string[],
  overrides: NodeJS.ProcessEnv,
  probe: boolean,
  signal: AbortSignal,
  run: (channel: ProcessChannel) => Promise<T>,
  watchdog?: ChildWatchdog,
): Promise<T> {
  signal.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'idk-harness-'))
  try {
    const env: NodeJS.ProcessEnv = probe
      ? {
          PATH: connection.env?.PATH ?? '/usr/bin:/bin',
          HOME: dir,
          XDG_CONFIG_HOME: join(dir, 'config'),
          XDG_DATA_HOME: join(dir, 'data'),
          XDG_CACHE_HOME: join(dir, 'cache'),
          XDG_STATE_HOME: join(dir, 'state'),
        }
      : { ...connection.env }
    Object.assign(env, {
      TMPDIR: dir,
      TERM: 'dumb',
      NO_COLOR: '1',
      CI: '1',
      LANG: env.LANG ?? 'C.UTF-8',
      DISABLE_AUTOUPDATER: '1',
      DISABLE_TELEMETRY: '1',
      PI_OFFLINE: '1',
      OMP_OFFLINE: '1',
      PI_SKIP_VERSION_CHECK: '1',
      ...overrides,
    })
    signal.throwIfAborted()
    const channel = new ProcessChannel(connection.binary!, args, env, dir, signal, watchdog)
    try {
      return await run(channel)
    } finally {
      await channel.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 })
  }
}
