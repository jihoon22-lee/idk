import { redactSensitive, type McpResourceContext, type McpResourceSummary } from '@idk/contracts'

export const MCP_RESOURCE_MAX_BYTES = 128 * 1024
export const MCP_TOTAL_MAX_BYTES = 512 * 1024
export const MCP_REQUEST_TIMEOUT_MS = 5_000

export type McpSourceConfig = {
  id: string
  label: string
  transport: 'streamable_http' | 'stdio'
  url?: string
  command?: string
  args?: string[]
  maxBytes?: number
}

/** Parse runner-side IDK_MCP_SOURCES env JSON (read-only resources only). */
export function parseMcpSourcesEnv(raw: string | undefined): McpSourceConfig[] {
  if (!raw?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: McpSourceConfig[] = []
  for (const item of parsed.slice(0, 16)) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id.trim().slice(0, 80) : ''
    const label = typeof row.label === 'string' ? row.label.trim().slice(0, 120) : id
    const transport = row.transport
    if (!id || (transport !== 'streamable_http' && transport !== 'stdio')) continue
    const maxBytesRaw = typeof row.maxBytes === 'number' ? row.maxBytes : MCP_RESOURCE_MAX_BYTES
    const maxBytes = Math.max(1024, Math.min(MCP_RESOURCE_MAX_BYTES, Math.floor(maxBytesRaw)))
    if (transport === 'streamable_http') {
      if (typeof row.url !== 'string') continue
      let u: URL
      try {
        u = new URL(row.url)
      } catch {
        continue
      }
      const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback)) continue
      if (u.username || u.password) continue
      out.push({ id, label, transport, url: u.href, maxBytes })
    } else if (typeof row.command === 'string' && row.command.trim()) {
      const args = Array.isArray(row.args)
        ? row.args.filter((a): a is string => typeof a === 'string').slice(0, 24)
        : []
      out.push({ id, label, transport, command: row.command.trim(), args, maxBytes })
    }
  }
  return out
}

function assertReadOnlyMethod(method: string): void {
  if (method === 'tools/call') rejectMcpToolCall(method)
  if (method !== 'resources/list' && method !== 'resources/read') {
    throw new Error(`허용되지 않는 MCP 메서드입니다 (읽기 전용 리소스만 허용): ${method}`)
  }
}

async function rpcHttp(
  source: McpSourceConfig,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  assertReadOnlyMethod(method)
  if (!source.url) throw new Error('MCP URL이 설정되지 않았습니다.')
  const res = await fetch(source.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.any([signal, AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS)]),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`MCP 응답 오류 (HTTP ${res.status})`)
  }
  const json = (await res.json()) as Record<string, unknown>
  if (json.error) throw new Error('MCP 리소스 요청이 거절되었습니다.')
  return (json.result && typeof json.result === 'object' ? json.result : {}) as Record<string, unknown>
}

export async function listMcpResources(
  source: McpSourceConfig,
  signal: AbortSignal,
): Promise<McpResourceSummary[]> {
  if (source.transport !== 'streamable_http') {
    throw new Error('v0.4에서는 streamable_http 읽기 전용 MCP 소스를 지원합니다.')
  }
  const result = await rpcHttp(source, 'resources/list', {}, signal)
  const items = Array.isArray(result.resources) ? result.resources : []
  return items.slice(0, 64).flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return []
    const row = raw as Record<string, unknown>
    const uri = typeof row.uri === 'string' ? row.uri.trim().slice(0, 1024) : ''
    const name = typeof row.name === 'string' ? row.name.trim().slice(0, 240) : uri
    if (!uri) return []
    return [
      {
        sourceId: source.id,
        uri,
        name,
        ...(typeof row.mimeType === 'string' ? { mimeType: row.mimeType.slice(0, 120) } : {}),
        ...(typeof row.size === 'number' && Number.isFinite(row.size)
          ? { size: Math.max(0, Math.floor(row.size)) }
          : {}),
      },
    ]
  })
}

export async function readMcpResources(
  sources: readonly McpSourceConfig[],
  requests: readonly { sourceId: string; uri: string; name?: string }[],
  signal: AbortSignal,
): Promise<McpResourceContext[]> {
  const byId = new Map(sources.map((s) => [s.id, s]))
  const out: McpResourceContext[] = []
  let totalBytes = 0
  for (const req of requests.slice(0, 16)) {
    const source = byId.get(req.sourceId)
    if (!source) throw new Error(`등록되지 않은 MCP 소스입니다: ${req.sourceId}`)
    if (source.transport !== 'streamable_http') {
      throw new Error('v0.4에서는 streamable_http 읽기 전용 MCP 소스를 지원합니다.')
    }
    const maxBytes = Math.min(source.maxBytes ?? MCP_RESOURCE_MAX_BYTES, MCP_RESOURCE_MAX_BYTES)
    const remaining = MCP_TOTAL_MAX_BYTES - totalBytes
    if (remaining <= 0) break
    const result = await rpcHttp(source, 'resources/read', { uri: req.uri }, signal)
    const contents = Array.isArray(result.contents) ? result.contents : []
    const first = contents[0] as Record<string, unknown> | undefined
    const rawText = typeof first?.text === 'string' ? first.text : ''
    const clean = redactSensitive(rawText, {
      maxInputLength: Math.min(maxBytes, remaining),
      stripControls: true,
    })
    const truncated = rawText.length > clean.length
    totalBytes += Buffer.byteLength(clean, 'utf8')
    out.push({
      sourceId: source.id,
      uri: req.uri.slice(0, 1024),
      name: (req.name ?? req.uri).slice(0, 240),
      ...(typeof first?.mimeType === 'string' ? { mimeType: first.mimeType.slice(0, 120) } : {}),
      text: clean,
      ...(truncated ? { truncated: true } : {}),
    })
  }
  return out
}

/** Explicit hard guard blocking arbitrary MCP tools/call invocations in v0.4. */
export function rejectMcpToolCall(toolName: string): never {
  throw new Error(`v0.4 읽기 전용 정책으로 MCP tools/call(${toolName})은 차단되어 있습니다.`)
}
