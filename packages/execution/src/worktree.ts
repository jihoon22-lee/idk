import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { Check, WorktreeRaceSlotResult } from '@idk/contracts'

const execute = promisify(execFile)

const HARNESS_NAMES_RE = /\b(?:codex|claude(?:\s+code)?|opencode|oh-my-pi|omp|pi\s+rpc|acp|a2a)\b/gi

/** Mask harness/provider names inside logs and diff summaries while blind mode is active. */
export function redactHarnessNames(text: string, blind: boolean): string {
  if (!blind) return text
  return text.replace(HARNESS_NAMES_RE, '[숨김]')
}

export type CloudSandboxProvider = 'vercel' | 'e2b' | 'daytona'

/** Inspect explicit env credentials for cloud sandbox providers (never exposes secret values). */
export function cloudSandboxAvailability(
  env: NodeJS.ProcessEnv = process.env,
): Record<CloudSandboxProvider, boolean> {
  return {
    vercel: Boolean(env.IDK_VERCEL_TOKEN && env.IDK_VERCEL_TEAM_ID && env.IDK_VERCEL_PROJECT_ID),
    e2b: Boolean(env.IDK_E2B_API_KEY?.trim()),
    daytona: Boolean(env.IDK_DAYTONA_API_KEY?.trim() && env.IDK_DAYTONA_BASE_URL?.trim()),
  }
}

export function assertCloudSandboxConfigured(
  provider: CloudSandboxProvider,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const status = cloudSandboxAvailability(env)
  if (!status[provider]) {
    throw new Error(`${provider} 클라우드 샌드박스 인증 설정이 구성되지 않았습니다.`)
  }
}

export type WorktreeHandle = {
  repoRoot: string
  worktreeDir: string
  slotIndex: number
  raceId: string
  baseCommit: string
}

/**
 * Create an isolated detached Git worktree strictly inside executionDir.
 * Never mutates the user's checked-out branch or main working tree.
 */
export async function createDetachedWorktree(opts: {
  repoRoot: string
  executionDir: string
  owner: string
  raceId: string
  slotIndex: number
  signal?: AbortSignal
}): Promise<WorktreeHandle> {
  const repoRoot = resolve(opts.repoRoot)
  const worktreeDir = join(
    resolve(opts.executionDir),
    'worktrees',
    opts.owner.replace(/[^a-zA-Z0-9_-]/g, ''),
    opts.raceId.replace(/[^a-zA-Z0-9_-]/g, ''),
    `slot-${opts.slotIndex}`,
  )
  await mkdir(join(worktreeDir, '..'), { recursive: true })
  const { stdout: headOut } = await execute('git', ['-C', repoRoot, 'rev-parse', '--verify', 'HEAD'], {
    signal: opts.signal,
    timeout: 10_000,
  })
  const baseCommit = headOut.trim()
  if (!/^[0-9a-f]{40}$/i.test(baseCommit)) {
    throw new Error('유효한 Git HEAD 커밋을 확인할 수 없습니다.')
  }
  await execute('git', ['-C', repoRoot, 'worktree', 'add', '--detach', worktreeDir, baseCommit], {
    signal: opts.signal,
    timeout: 15_000,
  })
  return { repoRoot, worktreeDir, slotIndex: opts.slotIndex, raceId: opts.raceId, baseCommit }
}

const EXCLUDED_DIFF_PATHS = [':(exclude).env*', ':(exclude)*.pem', ':(exclude)*.key']

/** Capture diff & changed paths inside an isolated worktree while stripping secret-like files. */
export async function diffWorktree(
  handle: WorktreeHandle,
  signal?: AbortSignal,
): Promise<{ diff: string; changedPaths: string[] }> {
  const { stdout: namesOut } = await execute(
    'git',
    ['-C', handle.worktreeDir, 'diff', '--name-only', handle.baseCommit, '--', '.', ...EXCLUDED_DIFF_PATHS],
    { signal, timeout: 10_000, maxBuffer: 512 * 1024 },
  )
  const changedPaths = namesOut
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter((p) => Boolean(p) && !/^\.env/i.test(p) && !p.startsWith('.git'))
  const { stdout: diffOut } = await execute(
    'git',
    ['-C', handle.worktreeDir, 'diff', handle.baseCommit, '--', '.', ...EXCLUDED_DIFF_PATHS],
    { signal, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
  )
  return { diff: diffOut.slice(0, 1_500_000), changedPaths }
}

/** Force-remove a detached worktree and confirm directory removal. Never throws silently. */
export async function cleanupWorktree(handle: WorktreeHandle): Promise<'passed' | 'unknown'> {
  try {
    await execute('git', ['-C', handle.repoRoot, 'worktree', 'remove', '--force', handle.worktreeDir], {
      timeout: 15_000,
    }).catch(() => {})
    await rm(handle.worktreeDir, { recursive: true, force: true }).catch(() => {})
    await execute('git', ['-C', handle.repoRoot, 'worktree', 'prune'], { timeout: 10_000 }).catch(() => {})
    return existsSync(handle.worktreeDir) ? 'unknown' : 'passed'
  } catch {
    return 'unknown'
  }
}

export function buildRaceSlotResult(
  input: Omit<WorktreeRaceSlotResult, 'checks'> & { checks: Check[] },
  blind: boolean,
): WorktreeRaceSlotResult {
  return {
    ...input,
    label: blind ? `슬롯 ${input.label}` : input.label,
    diff: redactHarnessNames(input.diff, blind),
    ...(input.error ? { error: redactHarnessNames(input.error, blind) } : {}),
    checks: input.checks.map((c) => ({
      ...c,
      ...(c.detail ? { detail: redactHarnessNames(c.detail, blind) } : {}),
    })),
  }
}
