import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path'
import type { ExecutionConfig } from './types.ts'

export const defaultImage = 'node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202'

function positive(value: string | undefined, normal: number, max: number, min = 1): number {
  const n = value === undefined || value === '' ? normal : Number(value)
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error('Invalid execution limit')
  return n
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ExecutionConfig {
  const stateDir = resolve(
    env.IDK_EXECUTION_DIR ||
      join(
        env.IDK_DATA_DIR || join(env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'idk-explore'),
        'execution',
      ),
  )
  const localRoots = (env.IDK_LOCAL_ROOTS ?? '').split(delimiter).filter(Boolean)
  for (const root of localRoots) {
    if (!isAbsolute(root) || resolve(root) === sep || resolve(root) === resolve(homedir()))
      throw new Error('IDK_LOCAL_ROOTS must list absolute project directories')
    if (stateDir === resolve(root) || stateDir.startsWith(resolve(root) + sep))
      throw new Error('Execution storage must be outside project roots')
  }
  const { IDK_VERCEL_TOKEN: token, IDK_VERCEL_PROJECT_ID: projectId, IDK_VERCEL_TEAM_ID: teamId } = env
  return {
    stateDir,
    localRoots: localRoots.map((root) => resolve(root)),
    image: env.IDK_DOCKER_IMAGE || defaultImage,
    dockerBin: env.IDK_DOCKER_BIN || 'docker',
    memoryMiB: positive(env.IDK_DOCKER_MEMORY_MIB, 768, 4096, 384),
    storageMiB: positive(env.IDK_EXECUTION_STORAGE_MIB, 512, 65_536),
    registryCacheMiB: positive(env.IDK_REGISTRY_CACHE_MIB, 512, 8_192, 0),
    registryMaxMiB: positive(env.IDK_REGISTRY_MAX_MIB, 320, 2_048, 64),
    registryMaxRequests: positive(env.IDK_REGISTRY_MAX_REQUESTS, 800, 4_000, 100),
    timeoutMs: positive(env.IDK_EXECUTION_TIMEOUT_MS, 120_000, 600_000),
    maxParallel: positive(env.IDK_EXECUTION_PARALLEL, 2, 6),
    browserBin: env.IDK_CHROMIUM_PATH || undefined,
    cloud: token && projectId && teamId ? { token, projectId, teamId } : undefined,
  }
}
