import { createHash } from 'node:crypto'
import { acp, ompArgs } from './acp.ts'
import { generateA2A, probeA2A } from './a2a.ts'
import { claude, claudeArgs, codex, codexArgs, pi, piArgs } from './chat-harnesses.ts'
import { withChild, type ChildWatchdog } from './child.ts'
import { DEFAULT_IDLE_TIMEOUT_MS, DEFAULT_TTFB_TIMEOUT_MS, capabilitiesFor } from './config.ts'
import { generateHttp } from './http.ts'
import { openCode } from './opencode.ts'
import { ProviderError, type Connection, type Input } from './protocol.ts'
import {
  ids,
  type Generation,
  type GenerationOptions,
  type GenerationRequest,
  type ProbeResult,
  type ProviderConfig,
  type ProviderId,
} from './types.ts'

export {
  capabilitiesFor,
  clearConfigCache,
  configFromEnv,
  listProviders,
  supportsImageGeneration,
} from './config.ts'
export {
  agentCardDigest,
  assertSafeA2AUrl,
  discoverA2AAgent,
  generateA2A,
  isBlockedIpAddress,
  probeA2A,
} from './a2a.ts'
export { PRICING_UPDATED_AT, builtinPricing } from './pricing.ts'
export { clearCatalogCache, discoverCatalog, refreshProviderCatalog, type CatalogResult } from './catalog.ts'
export { sanitizeGeminiSchema } from './http.ts'
export { ProviderError, httpError, parseRetryAfter, type ProviderErrorCode } from './protocol.ts'
export type * from './types.ts'

type CooldownEntry = {
  until: number
  failures: number
  windowStart: number
}

const MAX_COOLDOWN_ENTRIES = 256
const MAX_RETRY_AFTER_MS = 60_000
const BREAKER_WINDOW_MS = 30_000
const BREAKER_THRESHOLD = 3
const BREAKER_COOLDOWN_MS = 15_000
const cooldowns = new Map<string, CooldownEntry>()

export function clearProviderCooldowns() {
  cooldowns.clear()
}

function cooldownKey(id: ProviderId, conn: Connection): string {
  const endpoint = conn.baseURL ?? conn.binary ?? ''
  const keyHash = conn.apiKey ? createHash('sha256').update(conn.apiKey).digest('hex').slice(0, 12) : 'none'
  return `${id}\0${endpoint}\0${keyHash}`
}

function checkCooldown(key: string): number {
  const entry = cooldowns.get(key)
  if (!entry) return 0
  const remaining = entry.until - Date.now()
  if (remaining > 0) return remaining
  if (Date.now() - entry.windowStart > BREAKER_WINDOW_MS) cooldowns.delete(key)
  return 0
}

function recordCooldownFailure(key: string, err: ProviderError) {
  const now = Date.now()
  if (cooldowns.size >= MAX_COOLDOWN_ENTRIES && !cooldowns.has(key)) {
    const oldest = cooldowns.keys().next().value
    if (oldest !== undefined) cooldowns.delete(oldest)
  }
  if (err.code === 'rate_limit' && err.retryAfterMs && err.retryAfterMs > 0) {
    const waitMs = Math.min(err.retryAfterMs, MAX_RETRY_AFTER_MS)
    cooldowns.set(key, { until: now + waitMs, failures: 0, windowStart: now })
    return
  }
  if (err.code === 'unavailable' || (err.status !== undefined && err.status >= 500)) {
    const existing = cooldowns.get(key)
    const fresh = !existing || now - existing.windowStart > BREAKER_WINDOW_MS
    const failures = fresh ? 1 : existing.failures + 1
    const windowStart = fresh ? now : existing.windowStart
    const until = failures >= BREAKER_THRESHOLD ? now + BREAKER_COOLDOWN_MS : 0
    cooldowns.set(key, { until, failures: until ? 0 : failures, windowStart })
  }
}

function resolve(config: ProviderConfig, provider: string) {
  const id = ids.find((v) => v === provider)
  const connection = id && config.connections[id]
  if (!id || !connection) throw new ProviderError('unavailable')
  return { id, connection }
}

function validate(id: ProviderId, connection: Connection, input: GenerationRequest): Input {
  const model = input.model ?? connection.models[0]
  if (!model || !connection.models.includes(model) || model.startsWith('-') || /[\x00-\x1f]/.test(model))
    throw new ProviderError('unsupported')
  if (
    typeof input.prompt !== 'string' ||
    !input.prompt.trim() ||
    (input.system !== undefined && typeof input.system !== 'string') ||
    (input.cachePrefix !== undefined && typeof input.cachePrefix !== 'string') ||
    (input.cacheKey !== undefined &&
      (typeof input.cacheKey !== 'string' ||
        input.cacheKey.length > 256 ||
        /[\x00-\x1f]/.test(input.cacheKey)))
  )
    throw new ProviderError('invalid')
  const cachePrefix = input.cachePrefix?.trim() ? input.cachePrefix : undefined
  const cacheKey = input.cacheKey?.trim() || undefined
  let schema: GenerationRequest['schema']
  let schemaBytes = 0
  if (input.schema !== undefined) {
    if (
      !input.schema ||
      typeof input.schema !== 'object' ||
      Array.isArray(input.schema) ||
      typeof input.schema.name !== 'string' ||
      !input.schema.name ||
      input.schema.name.length > 128 ||
      !/^[a-zA-Z0-9_-]+$/.test(input.schema.name) ||
      !input.schema.schema ||
      typeof input.schema.schema !== 'object' ||
      Array.isArray(input.schema.schema)
    )
      throw new ProviderError('invalid')
    try {
      schemaBytes = Buffer.byteLength(JSON.stringify(input.schema))
    } catch {
      throw new ProviderError('invalid')
    }
    schema = { name: input.schema.name, schema: input.schema.schema }
  }
  if (input.maxTokens !== undefined && !capabilitiesFor(id).tokenLimit) throw new ProviderError('unsupported')
  if (
    input.maxTokens !== undefined &&
    (!Number.isSafeInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 1_048_576)
  )
    throw new ProviderError('invalid')
  const caps = capabilitiesFor(id)
  const reasoning =
    input.reasoning && input.reasoning !== 'auto' && input.reasoning !== 'default'
      ? input.reasoning
      : undefined
  if (reasoning && (!caps.reasoning || !['low', 'medium', 'high'].includes(reasoning)))
    throw new ProviderError('unsupported')
  if (input.images && (!Array.isArray(input.images) || input.images.length > 12))
    throw new ProviderError('invalid')
  if (input.images?.length && !caps.images) throw new ProviderError('unsupported')
  if (input.webSearch !== undefined && typeof input.webSearch !== 'boolean')
    throw new ProviderError('invalid')
  if (input.webSearch === true && !caps.webSearch) throw new ProviderError('unsupported')
  let imageGeneration: GenerationRequest['imageGeneration']
  if (input.imageGeneration !== undefined) {
    if (
      !input.imageGeneration ||
      typeof input.imageGeneration !== 'object' ||
      Array.isArray(input.imageGeneration)
    )
      throw new ProviderError('invalid')
    if (!caps.imageGeneration) throw new ProviderError('unsupported')
    const { size, count } = input.imageGeneration
    if (size !== undefined && (typeof size !== 'string' || !/^\d{2,4}x\d{2,4}$/.test(size)))
      throw new ProviderError('invalid')
    if (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > 4))
      throw new ProviderError('invalid')
    imageGeneration = {
      ...(size !== undefined ? { size } : {}),
      ...(count !== undefined ? { count } : {}),
    }
  }
  let size =
    Buffer.byteLength(input.prompt) +
    Buffer.byteLength(input.system ?? '') +
    Buffer.byteLength(cachePrefix ?? '') +
    schemaBytes
  const images = input.images?.map((img) => {
    if (
      !img ||
      typeof img.data !== 'string' ||
      !img.data ||
      !/^[0-9a-zA-Z+/]+={0,2}$/.test(img.data) ||
      !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(img.mimeType)
    )
      throw new ProviderError('invalid')
    size += img.data.length
    return { data: img.data, mimeType: img.mimeType }
  })
  if (size > 24 * 1024 * 1024) throw new ProviderError('limit')
  return {
    provider: id,
    model,
    reasoning,
    images,
    prompt: input.prompt,
    system: input.system,
    maxTokens: input.maxTokens,
    ...(cachePrefix ? { cachePrefix } : {}),
    ...(cacheKey ? { cacheKey } : {}),
    ...(schema ? { schema } : {}),
    ...(input.webSearch ? { webSearch: true } : {}),
    ...(imageGeneration ? { imageGeneration } : {}),
  }
}

async function native(
  id: ProviderId,
  conn: Connection,
  opts: GenerationOptions,
  req?: Input,
  watchdog?: ChildWatchdog,
): Promise<Generation | { version?: unknown }> {
  const wd = req ? watchdog : undefined
  switch (id) {
    case 'codex':
      return withChild(conn, codexArgs, {}, !req, opts.signal, (p) => codex(p, opts, req), wd)
    case 'claude':
      return withChild(conn, claudeArgs(req), {}, !req, opts.signal, (p) => claude(p, opts, req), wd)
    case 'claude_sdk':
      return withChild(
        conn,
        [...(conn.args ?? []), req?.model ?? '', req?.reasoning ?? ''],
        {},
        !req,
        opts.signal,
        (p) => claude(p, opts, req),
        wd,
      )
    case 'pi':
      return withChild(conn, piArgs(req), {}, !req, opts.signal, (p) => pi(p, opts, req), wd)
    case 'omp':
    case 'acp':
      return withChild(
        conn,
        id === 'omp' ? ompArgs : (conn.args ?? []),
        {},
        !req,
        opts.signal,
        (p) => acp(p, opts, req),
        wd,
      )
    case 'opencode':
      return openCode(conn, opts, req)
    default:
      throw new ProviderError('unsupported')
  }
}

/** Exactly one invocation, no implicit provider substitution or retries. */
export async function generate(
  config: ProviderConfig,
  input: GenerationRequest,
  options: GenerationOptions,
): Promise<Generation> {
  let id: ProviderId
  let connection: Connection
  let req: Input
  try {
    const resolved = resolve(config, input.provider)
    id = resolved.id
    connection = resolved.connection
    req = validate(id, connection, input)
  } catch (e) {
    if (e instanceof ProviderError) {
      throw new ProviderError(e.code, e.status, {
        retryAfterMs: e.retryAfterMs,
        notCharged: true,
      })
    }
    throw e
  }
  const timeout = AbortSignal.timeout(config.timeoutMs)
  const onReasoningDelta =
    options.onReasoningDelta && input.onReasoningDelta && options.onReasoningDelta !== input.onReasoningDelta
      ? (text: string) => {
          options.onReasoningDelta?.(text)
          input.onReasoningDelta?.(text)
        }
      : (options.onReasoningDelta ?? input.onReasoningDelta)
  const opts: GenerationOptions = {
    ...options,
    ...(onReasoningDelta ? { onReasoningDelta } : {}),
    signal: AbortSignal.any([timeout, options.signal]),
  }
  const ttfbTimeoutMs = Math.min(
    config.timeoutMs,
    Number.isSafeInteger(config.ttfbTimeoutMs) && config.ttfbTimeoutMs! > 0
      ? config.ttfbTimeoutMs!
      : DEFAULT_TTFB_TIMEOUT_MS,
  )
  const idleTimeoutMs = Math.min(
    config.timeoutMs,
    Number.isSafeInteger(config.idleTimeoutMs) && config.idleTimeoutMs! > 0
      ? config.idleTimeoutMs!
      : DEFAULT_IDLE_TIMEOUT_MS,
  )
  const scopeKey = cooldownKey(id, connection)
  const cooldownRemaining = checkCooldown(scopeKey)
  if (cooldownRemaining > 0) {
    throw new ProviderError('rate_limit', 429, {
      retryAfterMs: cooldownRemaining,
      notCharged: true,
    })
  }
  try {
    opts.signal.throwIfAborted()
    const result =
      id === 'a2a'
        ? await generateA2A(
            { ...connection, baseURL: req.model || connection.baseURL },
            { ...req, a2aCardDigest: input.a2aCardDigest },
            opts,
          )
        : connection.binary
          ? await native(id, connection, opts, req, { ttfbTimeoutMs, idleTimeoutMs })
          : await generateHttp(connection, req, opts, { ttfbTimeoutMs, idleTimeoutMs })
    opts.signal.throwIfAborted()
    cooldowns.delete(scopeKey)
    if ('text' in result) return result
    throw new ProviderError('incomplete')
  } catch (e) {
    if (e instanceof ProviderError && e.code === 'cleanup') throw e
    if (options.signal.aborted) throw new ProviderError('cancelled')
    if (timeout.aborted) throw new ProviderError('timeout')
    if (e instanceof ProviderError) {
      recordCooldownFailure(scopeKey, e)
      throw e
    }
    throw new ProviderError('transport')
  }
}

/** Never send a prompt. API keys are not tested or transmitted during discovery. */
export async function probe(
  config: ProviderConfig,
  provider: string,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  const id = ids.find((v) => v === provider)
  if (!id) throw new ProviderError('unavailable')
  const connection = config.connections[id]
  if (!connection) return { id, status: 'unconfigured', available: false }
  if (id === 'a2a') {
    const timeout = AbortSignal.timeout(Math.min(config.timeoutMs, 15_000))
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const { version } = await probeA2A(
        connection,
        {
          allowHttp: connection.env?.IDK_A2A_ALLOW_HTTP === '1',
          allowLoopback: connection.env?.IDK_A2A_ALLOW_LOOPBACK === '1',
        },
        sig,
      )
      return { id, status: 'handshake', available: true, ...(version ? { version } : {}) }
    } catch (e) {
      const detail = signal?.aborted
        ? 'cancelled'
        : timeout.aborted
          ? 'timeout'
          : e instanceof ProviderError
            ? e.code
            : 'transport'
      return { id, status: 'error', available: false, detail }
    }
  }
  if (!connection.binary) return { id, status: 'configured', available: true }
  const timeout = AbortSignal.timeout(Math.min(config.timeoutMs, 15_000))
  const opts = { signal: signal ? AbortSignal.any([signal, timeout]) : timeout }
  try {
    const result = await native(id, connection, opts)
    opts.signal.throwIfAborted()
    const version =
      'version' in result && typeof result.version === 'string' && /^\d+\.\d+\.\d+$/.test(result.version)
        ? result.version
        : undefined
    return { id, status: 'handshake', available: true, ...(version ? { version } : {}) }
  } catch (e) {
    const detail =
      e instanceof ProviderError && e.code === 'cleanup'
        ? e.code
        : signal?.aborted
          ? 'cancelled'
          : timeout.aborted
            ? 'timeout'
            : e instanceof ProviderError
              ? e.code
              : 'transport'
    return { id, status: 'error', available: false, detail }
  }
}
