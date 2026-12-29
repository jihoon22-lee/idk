import { randomUUID } from 'node:crypto'
import { configFromEnv } from './config.ts'
import { limitedLog } from './boxes.ts'
import { reapOrphanContainers } from './docker.ts'
import { assertOwner, combine, fingerprint, inspect, snapshot, type Tree } from './files.ts'
import { apply, loadBuild, makeDiff, saveBuild } from './storage.ts'
import { evaluate, validateExecution } from './run.ts'
import type { BuildResult, Check, Executor } from './types.ts'

export function executionFailure(checks: Check[]): Check | undefined {
  const problem = checks.find((c) => c.status === 'failed' || c.status === 'unknown')
  if (problem) return problem
  if (checks.some((c) => c.status === 'passed' && /^(?:build|test|dev|preview|browser .+)$/.test(c.name)))
    return
  const unverified: Check = {
    name: 'execution',
    status: 'unknown',
    detail: 'No build, test or preview could be verified',
  }
  checks.push(unverified)
  return unverified
}

export function createExecutor(config = configFromEnv()): Executor {
  let running = 0
  const maxAgeMs = config.timeoutMs + 30_000
  void reapOrphanContainers(config.dockerBin, maxAgeMs).catch(() => {})
  const reaper = setInterval(() => {
    void reapOrphanContainers(config.dockerBin, maxAgeMs).catch(() => {})
  }, 5 * 60_000)
  reaper.unref()
  return {
    async inspectSource(req, opts) {
      assertOwner(req.owner)
      return inspect(await snapshot(config, req.source, opts.signal), req.paths)
    },
    async build(req, opts) {
      assertOwner(req.owner)
      validateExecution(req)
      opts.signal.throwIfAborted()
      if (running >= config.maxParallel)
        throw new Error('Runner capacity reached. Retry after another build finishes.')
      running++
      try {
        const signal = AbortSignal.any([opts.signal, AbortSignal.timeout(config.timeoutMs)])
        const onLog = limitedLog(opts.onLog)
        const tree: Tree = req.source ? await snapshot(config, req.source, signal) : new Map()
        const sourceDigest = fingerprint(tree)
        if (req.sourceDigest && req.sourceDigest !== sourceDigest)
          throw new Error('Source changed after inspection. Review and rebuild.')
        const combined = combine(tree, req)
        const { diff, changedPaths, complete } = makeDiff(tree, combined)
        const job: BuildResult = {
          buildId: randomUUID(),
          location: req.location,
          checks: [],
          diff,
          changedPaths,
          canApply: false,
          sourceDigest,
        }
        onLog('Prepared isolated candidate · ' + combined.size + ' files')
        try {
          await evaluate(combined, req, job, config, { signal, onLog })
          signal.throwIfAborted()
        } catch (err) {
          opts.signal.throwIfAborted()
          const detail = signal.aborted
            ? 'Execution time limit reached'
            : err instanceof SyntaxError
              ? 'Invalid project manifest or sandbox output'
              : req.location === 'cloud'
                ? 'Cloud execution could not finish. Check runner configuration.'
                : 'Local execution could not finish. Check Docker, the configured image and resource limits.'
          job.checks.push({ name: 'execution', status: 'unknown', detail })
        }
        opts.signal.throwIfAborted()
        const failure = executionFailure(job.checks)
        if (failure) job.error = failure.detail ?? failure.name
        job.canApply = !!(
          req.source?.kind === 'local' &&
          complete &&
          changedPaths.length &&
          !failure &&
          process.platform === 'linux'
        )
        await saveBuild(config, req.owner, job, req.source, combined)
        onLog('Archived source files for candidate ' + job.buildId)
        return job
      } finally {
        running--
      }
    },
    async apply(req, opts) {
      return apply(config, req, opts.signal)
    },
    async archive(req, opts) {
      return (await loadBuild(config, req, opts.signal)).bytes
    },
  }
}
