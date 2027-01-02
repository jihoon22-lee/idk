import { readFile } from 'node:fs/promises'
import type {
  BuildCommands,
  BrowserCheck,
  BuildRequest,
  BuildResult,
  CaptureState,
  Check,
  ExecutionConfig,
  ExecutionOptions,
} from './types.ts'
import type { Tree } from './files.ts'
import type { Box, Output } from './boxes.ts'
import { CloudBox } from './cloud.ts'
import { DockerBox } from './docker.ts'
import type { AcceptanceCriterion } from '@idk/contracts'
import { browserAudit } from './browser.ts'
import { runStaticSecurityEval } from './eval-gates.ts'
import { decodeCapture, toPreview } from './preview.ts'
import { prepareDependencies } from './dependencies.ts'

export function validateExecution(request: BuildRequest) {
  if (!['cloud', 'local'].includes(request.location)) throw new Error('Choose a runner location')
  if (request.location === 'cloud' && request.cloudConsent !== true)
    throw new Error('Explicit cloud upload consent is required')
  const commands = request.commands
  if (commands !== undefined) {
    if (!commands || typeof commands !== 'object' || Array.isArray(commands))
      throw new Error('Invalid build commands')
    for (const [key, value] of Object.entries(commands)) {
      if (value === undefined) continue
      if (key === 'port') {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1024 || value > 65535)
          throw new Error('Expected a port from 1024 to 65535')
      } else if (
        !['build', 'test', 'dev'].includes(key) ||
        !Array.isArray(value) ||
        !value.length ||
        value.length > 48 ||
        !value[0] ||
        value.some((x) => typeof x !== 'string' || x.length > 2048 || x.includes('\0'))
      ) {
        throw new Error('Build commands must be explicit argument arrays')
      }
    }
  }
  if (
    request.checks !== undefined &&
    (!Array.isArray(request.checks) ||
      request.checks.length > 24 ||
      request.checks.some(
        (q) =>
          !q ||
          typeof q.selector !== 'string' ||
          !q.selector ||
          q.selector.length > 500 ||
          (q.text !== undefined && (typeof q.text !== 'string' || q.text.length > 1024)),
      ))
  )
    throw new Error('Invalid browser checks')
  if (
    request.captureStates !== undefined &&
    (!Array.isArray(request.captureStates) ||
      request.captureStates.length > 4 ||
      request.captureStates.some(
        (st) => typeof st !== 'string' || !['loading', 'empty', 'error', 'long'].includes(st),
      ))
  )
    throw new Error('Invalid capture states')
  if (
    request.acceptance !== undefined &&
    (!Array.isArray(request.acceptance) || request.acceptance.length > 12)
  )
    throw new Error('Invalid acceptance criteria')
}

function tasks(files: Tree, commands: BuildCommands) {
  const { manager, manifests, scripts } = prepareDependencies(files)
  const build = commands.build ?? (scripts.build ? [manager, 'run', 'build'] : undefined)
  const tests = [...files.keys()].some((path) =>
    /(?:^|[/.])tests?[/.].*\.[cm]?[tj]s$|\.test\.[cm]?[tj]s$/.test(path),
  )
  const test = commands.test ?? (scripts.test ? [manager, 'test'] : tests ? ['node', '--test'] : undefined)
  const dev =
    commands.dev ?? (!build && !files.has('index.html') && scripts.dev ? [manager, 'run', 'dev'] : undefined)
  return { manifests, build, test, dev, port: commands.port ?? 4173 }
}

function resultFor(name: string, out: Output): Check {
  const last = (out.stderr || out.stdout).trim().slice(-480)
  if (out.code !== 0)
    return { name, status: 'failed', detail: 'exit ' + out.code + (last ? ' · ' + last : '') }
  if (
    name === 'test' &&
    /(?:#|ℹ)\s+(?:tests 0\b|skipped [1-9]\d*\b|todo [1-9]\d*\b)|\b[1-9]\d* skipped\b|no tests found/i.test(
      out.stdout + '\n' + out.stderr,
    )
  ) {
    return { name, status: 'skipped', detail: 'Command exited 0 but reported skipped or absent tests' }
  }
  return { name, status: 'passed', detail: 'exit 0' }
}

type Plan = ReturnType<typeof tasks>
async function runSteps(box: Box, tree: Tree, plan: Plan, checks: Check[], opts: ExecutionOptions) {
  await box.start()
  opts.signal.throwIfAborted()
  const rest = new Map(tree)
  if (plan.manifests.size) {
    opts.onLog?.('Preparing dependencies without lifecycle scripts')
    const install = resultFor('install', await box.install(plan.manifests))
    checks.push(install)
    if (install.status !== 'passed') {
      checks.push(
        { name: 'build', status: 'skipped', detail: 'Dependency preparation failed' },
        { name: 'test', status: 'skipped', detail: 'Dependency preparation failed' },
      )
      return
    }
    for (const path of plan.manifests.keys()) rest.delete(path)
  }
  await box.write(rest)
  if (plan.build) {
    opts.onLog?.('Build')
    checks.push(resultFor('build', await box.run(plan.build)))
  } else checks.push({ name: 'build', status: 'skipped', detail: 'No build command specified' })
  if (plan.test) {
    opts.onLog?.('Test')
    checks.push(resultFor('test', await box.run(plan.test)))
  } else checks.push({ name: 'test', status: 'skipped', detail: 'No test command specified' })
  if (checks.some((c) => c.name === 'build' && c.status === 'failed')) return
  opts.signal.throwIfAborted()
  const source = await readFile(new URL('./gather.mjs', import.meta.url), 'utf8')
  const lexer = await readFile(new URL(import.meta.resolve('es-module-lexer/minimal')), 'base64')
  const snapshot = await box.run(
    ['node', '--input-type=module', '-e', source, JSON.stringify({ argv: plan.dev, port: plan.port, lexer })],
    { capture: true },
  )
  if (snapshot.code !== 0) {
    checks.push({
      name: plan.dev ? 'dev' : 'preview',
      status: 'failed',
      detail: 'No usable build output or application failed to start',
    })
    return
  }
  if (plan.dev)
    checks.push({ name: 'dev', status: 'passed', detail: 'HTTP response on isolated port ' + plan.port })
  return decodeCapture(snapshot.stdout)
}

const MAX_PREVIEW_WITH_SCREENSHOTS_BYTES = 8 * 1024 * 1024

async function verify(
  tree: Tree,
  clipped: boolean,
  job: BuildResult,
  assertions: BrowserCheck[],
  captureStates: CaptureState[] | undefined,
  acceptance: AcceptanceCriterion[] | undefined,
  opts: ExecutionOptions,
  cfg: ExecutionConfig,
) {
  const capture = toPreview(tree, clipped)
  if (capture.clipped) job.previewTruncated = true
  if (!capture.preview) {
    job.checks.push({
      name: 'preview',
      status: capture.clipped || assertions.length ? 'failed' : 'skipped',
      detail: capture.clipped ? 'Preview budget exceeded' : 'No HTML entry point',
    })
    return
  }
  job.preview = capture.preview
  job.checks.push({
    name: 'preview',
    status: capture.clipped ? 'unknown' : 'passed',
    detail: capture.clipped
      ? 'Some assets were unavailable; preview is incomplete'
      : 'Standalone HTML available',
  })
  const staticSecurity = runStaticSecurityEval({ 'index.html': capture.preview })
  opts.onLog?.('Checking the preview at desktop and mobile widths')
  const audit = await browserAudit(
    capture.preview,
    assertions,
    opts,
    cfg.browserBin,
    captureStates,
    acceptance,
  )
  job.checks.push(...audit.checks)
  let used = Buffer.byteLength(job.preview)
  if (audit.screenshots) {
    const bounded: { desktop?: string; mobile?: string } = {}
    for (const key of ['desktop', 'mobile'] as const) {
      const shot = audit.screenshots[key]
      if (!shot) continue
      const size = Buffer.byteLength(shot)
      if (used + size <= MAX_PREVIEW_WITH_SCREENSHOTS_BYTES) {
        bounded[key] = shot
        used += size
      }
    }
    if (bounded.desktop || bounded.mobile) job.screenshots = bounded
  }
  if (audit.stateScreenshots) {
    const boundedStates: Partial<Record<CaptureState, string>> = {}
    for (const key of ['loading', 'empty', 'error', 'long'] as const) {
      const shot = audit.stateScreenshots[key]
      if (!shot) continue
      const size = Buffer.byteLength(shot)
      if (used + size <= MAX_PREVIEW_WITH_SCREENSHOTS_BYTES) {
        boundedStates[key] = shot
        used += size
      }
    }
    if (Object.keys(boundedStates).length) job.stateScreenshots = boundedStates
  }
  if (audit.consoleErrors?.length) job.consoleErrors = audit.consoleErrors
  if (audit.brokenImages?.length) job.brokenImages = audit.brokenImages
  if (audit.a11yViolations?.length) job.a11yViolations = audit.a11yViolations
  const securityChecks = [...staticSecurity, ...(audit.evalGate?.securityChecks ?? [])]
  job.evalGate = {
    ...(audit.evalGate?.vitals ? { vitals: audit.evalGate.vitals } : {}),
    ...(securityChecks.length ? { securityChecks } : {}),
    ...(audit.evalGate?.acceptanceResults?.length
      ? { acceptanceResults: audit.evalGate.acceptanceResults }
      : {}),
  }
}

/** No host shell. A static local input can be checked directly in the same
 * restricted browser as compiled artifacts; builds always require a sandbox. */
export async function evaluate(
  tree: Tree,
  request: BuildRequest,
  job: BuildResult,
  cfg: ExecutionConfig,
  opts: ExecutionOptions,
) {
  const { checks } = job
  const plan = tasks(tree, request.commands ?? {})
  const staticOnly = !plan.manifests.size && !plan.build && !plan.test && !plan.dev && tree.has('index.html')
  if (request.location === 'local' && staticOnly) {
    checks.push(
      { name: 'build', status: 'skipped', detail: 'Static input – no build command' },
      { name: 'test', status: 'skipped', detail: 'No test command specified' },
    )
    const local = new Map([...tree].map(([p, b]) => ['/' + p, b]))
    await verify(
      local,
      false,
      job,
      request.checks ?? [],
      request.captureStates,
      request.acceptance,
      opts,
      cfg,
    )
    return
  }
  if (request.location === 'cloud' && !cfg.cloud) {
    checks.push({ name: 'cloud', status: 'unknown', detail: 'Cloud execution is not configured' })
    return
  }
  const box: Box = request.location === 'local' ? new DockerBox(cfg, opts) : new CloudBox(cfg, opts)
  let capture: Awaited<ReturnType<typeof runSteps>>
  try {
    capture = await runSteps(box, tree, plan, checks, opts)
  } finally {
    try {
      await box.close()
      checks.push({ name: 'cleanup', status: 'passed', detail: 'Execution environment removed' })
    } catch {
      checks.push({
        name: 'cleanup',
        status: 'unknown',
        detail: 'Execution environment termination could not be confirmed',
      })
    }
  }
  if (capture)
    await verify(
      capture.tree,
      capture.clipped,
      job,
      request.checks ?? [],
      request.captureStates,
      request.acceptance,
      opts,
      cfg,
    )
}
