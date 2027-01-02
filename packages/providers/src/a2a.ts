import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { AgentCardSummary } from '@idk/contracts'
import { ProviderError, Result, type Connection, type Input } from './protocol.ts'
import type { Generation, GenerationOptions } from './types.ts'

export const A2A_MAX_CARD_BYTES = 128 * 1024
export const A2A_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const A2A_CANCEL_TIMEOUT_MS = 4_000

export type A2ASecurityOptions = {
  allowHttp?: boolean
  allowLoopback?: boolean
}

export type A2AGenerationRequest = Input & {
  a2aCardDigest?: string
  a2aCard?: AgentCardSummary
  onInputRequired?: (message: string) => void
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const next = (value as Record<string, unknown>)[key]
      if (next !== undefined) out[key] = canonicalize(next)
    }
    return out
  }
  return value
}

export function agentCardDigest(rawCard: Record<string, unknown>): string {
  const canonical = JSON.stringify(canonicalize(rawCard))
  return createHash('sha256').update(canonical).digest('hex')
}

function isBlockedIpv4(ip: string, allowLoopback: boolean): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b] = parts as [number, number, number, number]
  if (a === 127) return !allowLoopback
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true // link-local & cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a >= 224) return true // multicast & reserved
  return false
}

function extractMappedIpv4(ip: string): string | undefined {
  const lower = ip.toLowerCase()
  const idx = lower.lastIndexOf('::ffff:')
  if (idx === -1) return undefined
  const tail = lower.slice(idx + 7)
  if (isIP(tail) === 4) return tail
  const hexParts = tail.split(':')
  if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
    const hi = Number.parseInt(hexParts[0]!, 16)
    const lo = Number.parseInt(hexParts[1]!, 16)
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`
  }
  return undefined
}

export function isBlockedIpAddress(ip: string, allowLoopback = false): boolean {
  const clean = ip
    .replace(/^\[|\]$/g, '')
    .split('%', 1)[0]!
    .toLowerCase()
  const family = isIP(clean)
  if (family === 4) return isBlockedIpv4(clean, allowLoopback)
  if (family === 6) {
    if (clean === '::1') return !allowLoopback
    if (clean === '::') return true
    const mapped = extractMappedIpv4(clean)
    if (mapped) return isBlockedIpv4(mapped, allowLoopback)
    // ULA fc00::/7, link-local fe80::/10, multicast ff00::/8
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(clean)) return true
    return false
  }
  return true
}

export async function assertSafeA2AUrl(rawUrl: string, opts: A2ASecurityOptions = {}): Promise<URL> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new ProviderError('invalid', 400, { notCharged: true })
  }
  if (url.username || url.password || url.hash) {
    throw new ProviderError('invalid', 400, { notCharged: true })
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const isLoopbackHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  if (url.protocol === 'http:') {
    const ok = (isLoopbackHost && opts.allowLoopback) || opts.allowHttp
    if (!ok) throw new ProviderError('unsupported', 403, { notCharged: true })
  } else if (url.protocol !== 'https:') {
    throw new ProviderError('unsupported', 403, { notCharged: true })
  }
  const ipFamily = isIP(hostname)
  if (ipFamily) {
    if (isBlockedIpAddress(hostname, Boolean(opts.allowLoopback))) {
      throw new ProviderError('refused', 403, { notCharged: true })
    }
    return url
  }
  if (hostname === 'localhost') {
    if (!opts.allowLoopback) throw new ProviderError('refused', 403, { notCharged: true })
    return url
  }
  let records: Array<{ address: string }>
  try {
    records = await lookup(hostname, { all: true, verbatim: true })
  } catch {
    throw new ProviderError('unavailable', 502, { notCharged: true })
  }
  if (!records.length) throw new ProviderError('unavailable', 502, { notCharged: true })
  for (const rec of records) {
    if (isBlockedIpAddress(rec.address, Boolean(opts.allowLoopback))) {
      throw new ProviderError('refused', 403, { notCharged: true })
    }
  }
  return url
}

async function readBoundedBytes(res: Response, maxBytes: number): Promise<Buffer> {
  const cl = res.headers.get('content-length')
  if (cl && Number(cl) > maxBytes) {
    await res.body?.cancel().catch(() => {})
    throw new ProviderError('limit')
  }
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const buf = Buffer.from(value)
      total += buf.length
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new ProviderError('limit')
      }
      chunks.push(buf)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

function asString(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

function parseAgentCard(raw: Record<string, unknown>, baseUrl: string): AgentCardSummary {
  const name = asString(raw.name, 120)
  if (!name) throw new ProviderError('protocol')
  const id = asString(raw.id, 100) || createHash('sha256').update(baseUrl).digest('hex').slice(0, 24)
  const cardUrl = asString(raw.url, 1024) || baseUrl
  const caps =
    raw.capabilities && typeof raw.capabilities === 'object'
      ? (raw.capabilities as Record<string, unknown>)
      : {}
  const skillsRaw = Array.isArray(raw.skills) ? raw.skills : []
  const skills = skillsRaw.slice(0, 32).flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    const sid = asString(row.id, 80)
    const sname = asString(row.name, 120)
    if (!sid || !sname) return []
    const tags = Array.isArray(row.tags)
      ? row.tags
          .slice(0, 12)
          .map((t) => asString(t, 40))
          .filter(Boolean)
      : []
    return [{ id: sid, name: sname, tags }]
  })
  const digest = agentCardDigest(raw)
  return {
    id,
    name,
    description: asString(raw.description, 1000),
    url: cardUrl,
    protocolVersion: asString(raw.protocolVersion, 32) || '0.2',
    capabilities: {
      streaming: caps.streaming === true,
      pushNotifications: caps.pushNotifications === true,
      stateTransitionHistory: caps.stateTransitionHistory === true,
    },
    skills,
    digest,
  }
}

export async function discoverA2AAgent(
  baseUrl: string,
  opts: { signal?: AbortSignal; apiKey?: string; security?: A2ASecurityOptions } = {},
): Promise<AgentCardSummary> {
  const safeBase = await assertSafeA2AUrl(baseUrl, opts.security)
  const cardUrl = new URL('/.well-known/agent.json', safeBase.origin)
  if (safeBase.pathname && safeBase.pathname !== '/') {
    const trimmed = safeBase.pathname.replace(/\/+$/, '')
    cardUrl.pathname = `${trimmed}/.well-known/agent.json`
  }
  const headers: Record<string, string> = { accept: 'application/json' }
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`
  const signal = opts.signal
    ? AbortSignal.any([opts.signal, AbortSignal.timeout(10_000)])
    : AbortSignal.timeout(10_000)
  const res = await fetch(cardUrl, {
    method: 'GET',
    headers,
    redirect: 'error',
    credentials: 'omit',
    signal,
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new ProviderError(res.status === 401 || res.status === 403 ? 'auth' : 'unavailable', res.status, {
      notCharged: true,
    })
  }
  const bytes = await readBoundedBytes(res, A2A_MAX_CARD_BYTES)
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new ProviderError('protocol', undefined, { notCharged: true })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProviderError('protocol', undefined, { notCharged: true })
  }
  const card = parseAgentCard(parsed as Record<string, unknown>, safeBase.href.replace(/\/+$/, ''))
  // Validate advertised endpoint URL against the same SSRF guard before returning.
  await assertSafeA2AUrl(card.url, opts.security)
  return card
}

export async function probeA2A(
  conn: Connection,
  security: A2ASecurityOptions,
  signal?: AbortSignal,
): Promise<{ version?: string; card: AgentCardSummary }> {
  if (!conn.baseURL) throw new ProviderError('unavailable', undefined, { notCharged: true })
  const card = await discoverA2AAgent(conn.baseURL, { signal, apiKey: conn.apiKey, security })
  return { version: card.protocolVersion, card }
}

function securityFromEnv(env?: NodeJS.ProcessEnv): A2ASecurityOptions {
  return {
    allowHttp: env?.IDK_A2A_ALLOW_HTTP === '1',
    allowLoopback: env?.IDK_A2A_ALLOW_LOOPBACK === '1',
  }
}

function sendCancelBestEffort(targetUrl: URL, taskId: string, apiKey?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  void fetch(targetUrl, {
    method: 'POST',
    headers,
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(A2A_CANCEL_TIMEOUT_MS),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'tasks/cancel',
      params: { id: taskId },
    }),
  })
    .then((r) => r.body?.cancel().catch(() => {}))
    .catch(() => {})
}

function extractPartsText(container: unknown): string {
  if (!container || typeof container !== 'object') return ''
  const parts = (container as { parts?: unknown }).parts
  if (!Array.isArray(parts)) return ''
  return parts
    .flatMap((p) => {
      if (!p || typeof p !== 'object') return []
      const row = p as { kind?: unknown; type?: unknown; text?: unknown }
      if ((row.kind === 'text' || row.type === 'text') && typeof row.text === 'string') return [row.text]
      return []
    })
    .join('')
}

function extractA2AUsage(obj: Record<string, unknown>, result: Result) {
  const meta =
    obj.metadata && typeof obj.metadata === 'object' ? (obj.metadata as Record<string, unknown>) : undefined
  const usage =
    meta?.usage && typeof meta.usage === 'object'
      ? (meta.usage as Record<string, unknown>)
      : obj.usage && typeof obj.usage === 'object'
        ? (obj.usage as Record<string, unknown>)
        : undefined
  if (!usage) return
  const input = typeof usage.inputTokens === 'number' ? usage.inputTokens : usage.input
  const output = typeof usage.outputTokens === 'number' ? usage.outputTokens : usage.output
  const cost = typeof usage.costUsd === 'number' ? usage.costUsd : undefined
  result.counts(
    typeof input === 'number' ? input : undefined,
    typeof output === 'number' ? output : undefined,
    cost,
  )
}

export async function generateA2A(
  conn: Connection,
  req: A2AGenerationRequest,
  opts: GenerationOptions,
): Promise<Generation> {
  if (!conn.baseURL) throw new ProviderError('unavailable', undefined, { notCharged: true })
  const security = securityFromEnv(conn.env)
  const card =
    req.a2aCard ??
    (await discoverA2AAgent(conn.baseURL, { signal: opts.signal, apiKey: conn.apiKey, security }))
  if (req.a2aCardDigest && card.digest !== req.a2aCardDigest) {
    throw new ProviderError('invalid', 409, { notCharged: true })
  }
  const targetUrl = await assertSafeA2AUrl(card.url, security)
  const method = card.capabilities.streaming ? 'message/stream' : 'message/send'
  const taskId = randomUUID()
  const messageParts: Array<Record<string, unknown>> = [
    { kind: 'text', text: [req.system, req.cachePrefix, req.prompt].filter(Boolean).join('\n\n') },
  ]
  for (const img of req.images ?? []) {
    messageParts.push({
      kind: 'file',
      file: { mimeType: img.mimeType, bytes: img.data },
    })
  }
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: card.capabilities.streaming ? 'text/event-stream, application/json' : 'application/json',
  }
  if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`

  let activeTaskId: string = taskId
  let cancelledSent = false
  const onAbort = () => {
    if (!cancelledSent) {
      cancelledSent = true
      sendCancelBestEffort(targetUrl, activeTaskId, conn.apiKey)
    }
  }
  opts.signal.addEventListener('abort', onAbort, { once: true })

  const result = new Result(opts)
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      redirect: 'error',
      credentials: 'omit',
      signal: opts.signal,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: taskId,
        method,
        params: {
          message: {
            role: 'user',
            messageId: randomUUID(),
            taskId,
            parts: messageParts,
          },
        },
      }),
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new ProviderError(res.status === 401 || res.status === 403 ? 'auth' : 'unavailable', res.status)
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let receivedBytes = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          receivedBytes += value.byteLength
          if (receivedBytes > A2A_MAX_RESPONSE_BYTES) {
            await reader.cancel().catch(() => {})
            throw new ProviderError('limit')
          }
          buffer += decoder.decode(value, { stream: true })
          const events = buffer.split(/\r?\n\r?\n/)
          buffer = events.pop() ?? ''
          for (const frame of events) {
            const dataLines = frame
              .split(/\r?\n/)
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trimStart())
            if (!dataLines.length) continue
            const rawData = dataLines.join('\n')
            if (!rawData || rawData === '[DONE]') continue
            let parsed: Record<string, unknown>
            try {
              parsed = JSON.parse(rawData) as Record<string, unknown>
            } catch {
              continue
            }
            if (parsed.error) throw new ProviderError('refused')
            const payload =
              parsed.result && typeof parsed.result === 'object'
                ? (parsed.result as Record<string, unknown>)
                : parsed
            if (typeof payload.taskId === 'string' && payload.taskId) activeTaskId = payload.taskId
            if (typeof payload.id === 'string' && payload.id && payload.kind === 'task') {
              activeTaskId = payload.id
            }
            extractA2AUsage(payload, result)
            const kind = payload.kind
            if (kind === 'artifact-update' && payload.artifact) {
              const chunk = extractPartsText(payload.artifact)
              if (chunk) result.append(chunk)
            } else if (kind === 'status-update' && payload.status && typeof payload.status === 'object') {
              const status = payload.status as Record<string, unknown>
              const state = status.state
              const text = extractPartsText(status.message)
              if (state === 'input-required') {
                req.onInputRequired?.(text || '원격 에이전트가 추가 입력을 요청했습니다.')
                throw new ProviderError('refused')
              }
              if (state === 'failed' || state === 'rejected') {
                throw new ProviderError('refused')
              }
              if (state === 'canceled' || state === 'cancelled') {
                throw new ProviderError('cancelled')
              }
              if (text && state === 'completed') result.append(text)
            } else if (kind === 'message') {
              const text = extractPartsText(payload)
              if (text) result.append(text)
            } else if (payload.artifact) {
              const text = extractPartsText(payload.artifact)
              if (text) result.append(text)
            }
          }
        }
      } finally {
        reader.releaseLock()
      }
      return result.finish(req.model || card.name)
    }

    const bytes = await readBoundedBytes(res, A2A_MAX_RESPONSE_BYTES)
    let json: Record<string, unknown>
    try {
      json = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
    } catch {
      throw new ProviderError('protocol')
    }
    if (json.error) throw new ProviderError('refused')
    const payload =
      json.result && typeof json.result === 'object' ? (json.result as Record<string, unknown>) : json
    extractA2AUsage(payload, result)
    const status =
      payload.status && typeof payload.status === 'object'
        ? (payload.status as Record<string, unknown>)
        : undefined
    if (status?.state === 'input-required') {
      req.onInputRequired?.(extractPartsText(status.message) || '원격 에이전트가 추가 입력을 요청했습니다.')
      throw new ProviderError('refused')
    }
    if (status?.state === 'failed' || status?.state === 'rejected') {
      throw new ProviderError('refused')
    }
    const artifacts = Array.isArray(payload.artifacts) ? payload.artifacts : []
    for (const art of artifacts) {
      const text = extractPartsText(art)
      if (text) result.append(text)
    }
    if (!artifacts.length && status?.message) {
      const text = extractPartsText(status.message)
      if (text) result.append(text)
    }
    if (!artifacts.length && payload.parts) {
      const text = extractPartsText(payload)
      if (text) result.append(text)
    }
    return result.finish(req.model || card.name)
  } finally {
    opts.signal.removeEventListener('abort', onAbort)
  }
}
