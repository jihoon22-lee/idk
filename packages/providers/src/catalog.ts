import { createHash } from 'node:crypto'
import type { Connection } from './protocol.ts'
import type { Pricing, ProviderConfig, ProviderId } from './types.ts'
import { ids } from './types.ts'

export interface CatalogResult {
  models: string[]
  pricing: Pricing
}

const DEFAULT_TTL_MS = 5 * 60 * 1000
const DISCOVERY_TIMEOUT_MS = 4_000
const MAX_BODY_BYTES = 2 * 1024 * 1024
const MAX_MODELS = 200
const MAX_CACHE_ENTRIES = 512

type CacheEntry = {
  expiresAt: number
  result: CatalogResult
}

const cache = new Map<string, CacheEntry>()

export function clearCatalogCache() {
  cache.clear()
}

function cacheKey(providerId: ProviderId, conn: Connection): string {
  const keyHash = conn.apiKey ? createHash('sha256').update(conn.apiKey).digest('hex').slice(0, 16) : 'none'
  return `${providerId}\0${conn.baseURL ?? ''}\0${keyHash}`
}

function emptyCatalog(): CatalogResult {
  return { models: [], pricing: Object.create(null) }
}

function cloneCatalog(result: CatalogResult): CatalogResult {
  const pricing: Pricing = Object.create(null)
  for (const [k, v] of Object.entries(result.pricing)) pricing[k] = { ...v }
  return { models: [...result.models], pricing }
}

function validModelId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 220 &&
    !raw.startsWith('-') &&
    !/[\x00-\x1f\s]/.test(raw)
  )
}

function perMillionUsd(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  if (!Number.isFinite(n) || n < 0) return undefined
  const perM = Number((n * 1e6).toPrecision(10))
  return Number.isFinite(perM) && perM >= 0 && perM <= 100_000 ? perM : undefined
}

async function fetchJsonBounded(
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetch(url, {
    method: 'GET',
    headers,
    redirect: 'error',
    signal: combined,
  })
  if (!response.ok || !response.body) return undefined
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf8', { fatal: true })
  let total = 0
  let raw = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BODY_BYTES) return undefined
      raw += decoder.decode(value, { stream: true })
    }
    raw += decoder.decode()
    return JSON.parse(raw)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function parseOpenRouter(data: unknown): CatalogResult {
  const out = emptyCatalog()
  if (!data || typeof data !== 'object' || !Array.isArray((data as { data?: unknown }).data)) return out
  const seen = new Set<string>()
  for (const row of (data as { data: unknown[] }).data) {
    if (out.models.length >= MAX_MODELS) break
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const item = row as Record<string, unknown>
    if (!validModelId(item.id) || seen.has(item.id)) continue
    seen.add(item.id)
    out.models.push(item.id)
    if (item.pricing && typeof item.pricing === 'object' && !Array.isArray(item.pricing)) {
      const p = item.pricing as Record<string, unknown>
      const input = perMillionUsd(p.prompt)
      const output = perMillionUsd(p.completion)
      const cachedInput = perMillionUsd(p.input_cache_read)
      if (input !== undefined && output !== undefined) {
        out.pricing[item.id] = {
          input,
          output,
          ...(cachedInput !== undefined ? { cachedInput } : {}),
          source: 'catalog',
        }
      }
    }
  }
  return out
}

function parseOpenAiLike(data: unknown): CatalogResult {
  const out = emptyCatalog()
  if (!data || typeof data !== 'object' || !Array.isArray((data as { data?: unknown }).data)) return out
  const seen = new Set<string>()
  for (const row of (data as { data: unknown[] }).data) {
    if (out.models.length >= MAX_MODELS) break
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const id = (row as Record<string, unknown>).id
    if (!validModelId(id) || seen.has(id)) continue
    seen.add(id)
    out.models.push(id)
  }
  return out
}

function parseGeminiModels(data: unknown): CatalogResult {
  const out = emptyCatalog()
  if (!data || typeof data !== 'object' || !Array.isArray((data as { models?: unknown }).models)) return out
  const seen = new Set<string>()
  for (const row of (data as { models: unknown[] }).models) {
    if (out.models.length >= MAX_MODELS) break
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const raw = (row as Record<string, unknown>).name
    if (typeof raw !== 'string') continue
    const id = raw.replace(/^models\//, '')
    if (!validModelId(id) || seen.has(id)) continue
    seen.add(id)
    out.models.push(id)
  }
  return out
}

function parseOllamaTags(data: unknown): CatalogResult {
  const out = emptyCatalog()
  if (!data || typeof data !== 'object' || !Array.isArray((data as { models?: unknown }).models)) return out
  const seen = new Set<string>()
  for (const row of (data as { models: unknown[] }).models) {
    if (out.models.length >= MAX_MODELS) break
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const name = (row as Record<string, unknown>).name
    if (!validModelId(name) || seen.has(name)) continue
    seen.add(name)
    out.models.push(name)
  }
  return out
}

export async function discoverCatalog(
  providerId: ProviderId,
  conn: Connection,
  signal?: AbortSignal,
  ttlMs = DEFAULT_TTL_MS,
): Promise<CatalogResult> {
  if (!conn.baseURL) return emptyCatalog()
  const key = cacheKey(providerId, conn)
  const now = Date.now()
  const cached = cache.get(key)
  if (cached && cached.expiresAt > now) {
    // Refresh LRU order on cache hit
    cache.delete(key)
    cache.set(key, cached)
    return cloneCatalog(cached.result)
  }
  if (cached) cache.delete(key)

  try {
    const base = conn.baseURL.replace(/\/+$/, '')
    let result = emptyCatalog()

    if (providerId === 'openrouter') {
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (conn.apiKey) headers.Authorization = 'Bearer ' + conn.apiKey
      const body = await fetchJsonBounded(base + '/models', headers, signal)
      result = parseOpenRouter(body)
    } else if (providerId === 'anthropic') {
      if (!conn.apiKey) return emptyCatalog()
      const body = await fetchJsonBounded(
        base + '/models',
        {
          Accept: 'application/json',
          'x-api-key': conn.apiKey,
          'anthropic-version': '2023-06-01',
        },
        signal,
      )
      result = parseOpenAiLike(body)
    } else if (providerId === 'gemini') {
      if (!conn.apiKey) return emptyCatalog()
      const body = await fetchJsonBounded(
        base + '/models',
        {
          Accept: 'application/json',
          'x-goog-api-key': conn.apiKey,
        },
        signal,
      )
      result = parseGeminiModels(body)
    } else if (providerId === 'openai' || providerId === 'compatible') {
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (conn.apiKey) headers.Authorization = 'Bearer ' + conn.apiKey
      try {
        const body = await fetchJsonBounded(base + '/models', headers, signal)
        result = parseOpenAiLike(body)
      } catch {
        result = emptyCatalog()
      }
      if (providerId === 'compatible' && result.models.length === 0) {
        try {
          const origin = new URL(base).origin
          const ollamaBody = await fetchJsonBounded(
            origin + '/api/tags',
            { Accept: 'application/json' },
            signal,
          )
          result = parseOllamaTags(ollamaBody)
        } catch {
          result = emptyCatalog()
        }
      }
    }

    if (result.models.length > 0) {
      if (cache.has(key)) cache.delete(key)
      while (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        cache.delete(oldest)
      }
      cache.set(key, { expiresAt: Date.now() + Math.max(0, ttlMs), result: cloneCatalog(result) })
    }
    return result
  } catch {
    return emptyCatalog()
  }
}

export async function refreshProviderCatalog(
  config: ProviderConfig,
  signal?: AbortSignal,
): Promise<ProviderConfig> {
  const nextConnections: ProviderConfig['connections'] = {}
  await Promise.all(
    ids.map(async (id) => {
      const conn = config.connections[id]
      if (!conn) return
      if (!conn.baseURL) {
        nextConnections[id] = {
          ...conn,
          models: [...conn.models],
          ...(conn.pricing ? { pricing: { ...conn.pricing } } : {}),
        }
        return
      }
      const discovered = await discoverCatalog(id, conn, signal)
      const mergedModels = [...new Set([...conn.models, ...discovered.models])].slice(0, MAX_MODELS)
      const mergedPricing: Pricing = Object.create(null)
      if (conn.pricing) {
        for (const [m, p] of Object.entries(conn.pricing)) {
          mergedPricing[m] = { ...p }
        }
      }
      for (const [m, p] of Object.entries(discovered.pricing)) {
        const existing = mergedPricing[m]
        if (existing && (existing.source === 'env' || existing.source === undefined)) continue
        mergedPricing[m] = { ...p }
      }
      nextConnections[id] = {
        ...conn,
        models: mergedModels,
        ...(Object.keys(mergedPricing).length ? { pricing: mergedPricing } : {}),
      }
    }),
  )
  return {
    ...config,
    connections: nextConnections,
  }
}
