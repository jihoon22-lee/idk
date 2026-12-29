import { Writable } from 'node:stream'
import type { Sandbox } from '@vercel/sandbox'
import type { Tree } from './files.ts'
import { installCommands, usesPnpm } from './dependencies.ts'
import { beginTask, type Box, type RunOptions } from './boxes.ts'
import type { ExecutionConfig, ExecutionOptions } from './types.ts'

type Instance = Pick<Sandbox, 'update' | 'stop' | 'delete' | 'runCommand' | 'writeFiles'>
type Params = NonNullable<Parameters<typeof Sandbox.create>[0]>
type Factory = (args: Params) => Promise<Instance>

/** Isolated per job. The SaaS credential never enters the VM or logs. */
export class CloudBox implements Box {
  private sandbox?: Instance
  private starting = false
  private pnpm = false
  private readonly opts: ExecutionOptions
  constructor(
    private readonly cfg: ExecutionConfig,
    options: ExecutionOptions,
    private readonly create: Factory = async (args) => {
      const { Sandbox } = await import('@vercel/sandbox')
      return Sandbox.create(args)
    },
  ) {
    this.opts = options
  }
  async start() {
    if (!this.cfg.cloud) throw new Error('Cloud execution is not configured')
    this.opts.signal.throwIfAborted()
    this.starting = true
    try {
      const created = await this.create({
        ...this.cfg.cloud,
        signal: this.opts.signal,
        image: 'vercel/sandbox/node:24',
        persistent: false,
        resources: { vcpus: 2 },
        networkPolicy: 'deny-all',
        timeout: this.cfg.timeoutMs,
        env: { CI: '1' },
      })
      if (this.opts.signal.aborted) {
        await created.stop({ signal: AbortSignal.timeout(10_000) }).catch(() => {})
        await created
          .delete({ deleteOrphanSnapshots: true, signal: AbortSignal.timeout(10_000) })
          .catch(() => {})
        this.starting = false
        throw new Error('Cloud sandbox creation aborted')
      }
      this.sandbox = created
    } catch (err) {
      if (this.opts.signal.aborted) throw err
      throw new Error('Could not start the cloud sandbox. Check account access and quotas.')
    }
  }
  private active() {
    if (!this.sandbox) throw new Error('No active cloud sandbox')
    return this.sandbox
  }
  async write(files: Tree) {
    const chunks = [...files]
    while (chunks.length) {
      this.opts.signal.throwIfAborted()
      const batch = chunks.splice(0, 64).map(([path, content]) => ({ path, content }))
      try {
        await this.active().writeFiles(batch, { signal: this.opts.signal })
      } catch {
        throw new Error('Could not stage project files in cloud sandbox')
      }
    }
  }
  async install(manifests: Tree) {
    // No other source files are present during this network-enabled stage.
    const box = this.active()
    await this.write(manifests)
    let result: Awaited<ReturnType<typeof this.run>> | undefined
    let primaryError: Error | undefined
    try {
      await box.update({ networkPolicy: { allow: ['registry.npmjs.org'] } }, { signal: this.opts.signal })
      const [bootstrap, ...rest] = installCommands(manifests, 'https://registry.npmjs.org')
      let step = await this.run(bootstrap)
      for (const command of rest) {
        if (step.code !== 0) {
          result = step
          break
        }
        step = await this.run(command)
      }
      if (!result) {
        this.pnpm = usesPnpm(manifests)
        result = step
      }
    } catch {
      primaryError = new Error('Unable to install cloud dependencies')
    }
    let closeError: Error | undefined
    try {
      await box.update({ networkPolicy: 'deny-all' }, { signal: AbortSignal.timeout(8_000) })
    } catch {
      closeError = new Error(
        'Could not close the cloud network policy. Only package manifests were uploaded.',
      )
    }
    if (primaryError) {
      throw closeError ? new Error(primaryError.message, { cause: closeError }) : primaryError
    }
    if (closeError) throw closeError
    return result!
  }
  async run(argv: string[], flags: RunOptions = {}) {
    if (this.pnpm && argv[0] === 'pnpm')
      argv = ['node', '.idk-tools/node_modules/pnpm/bin/pnpm.cjs', ...argv.slice(1)]
    const obs = beginTask(this.opts, argv, flags.capture)
    const budget = new AbortController()
    let received = 0
    const sink = (error: boolean) =>
      new Writable({
        write(chunk: Buffer, _encoding, done) {
          try {
            if ((received += chunk.length) > 16 * 1024 * 1024) throw new Error('Excessive sandbox output')
            obs.add(chunk, error)
          } catch {
            budget.abort()
          }
          done()
        },
      })
    try {
      const result = await this.active().runCommand({
        cmd: argv[0],
        args: argv.slice(1),
        sudo: false,
        timeoutMs: this.cfg.timeoutMs,
        signal: AbortSignal.any([this.opts.signal, budget.signal]),
        stdout: sink(false),
        stderr: sink(true),
      })
      if (budget.signal.aborted || typeof result.exitCode !== 'number')
        throw new Error('Missing sandbox command result')
      return obs.finish(result.exitCode)
    } catch {
      throw new Error('Cloud command interrupted or output exceeded its limit')
    }
  }
  async close() {
    if (!this.sandbox) {
      if (this.starting) throw new Error('Unable to confirm cloud session state')
      return
    }
    const active = this.sandbox
    try {
      await active.stop({ signal: AbortSignal.timeout(12_000) })
    } finally {
      await active.delete({ deleteOrphanSnapshots: true, signal: AbortSignal.timeout(12_000) })
    }
  }
}
