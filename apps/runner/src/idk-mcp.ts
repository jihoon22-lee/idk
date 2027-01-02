/**
 * idk-mcp — Least-privilege local stdio JSON-RPC 2.0 MCP (2025-11) server.
 * Authenticates via project-scoped IDK_MCP_TOKEN (idkm_...) against IDK_SERVER
 * (loopback HTTP or HTTPS only). Exposes strictly 3 tools:
 *   1. idk_submit_candidate  (0 billable LLM calls)
 *   2. idk_get_round_summary (read-only decisions / pins / excluded)
 *   3. idk_await_human_pick  (polls human pick status)
 * Zero access to publish, apply, other projects, or API keys.
 */
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

type JsonRpcRequest = {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export type McpConfig = {
  serverUrl: string
  token: string
}

export function validateMcpServerUrl(raw: string): URL {
  const url = new URL(raw)
  const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new Error('IDK_SERVER must use HTTPS or loopback HTTP')
  }
  return url
}

export const MCP_TOOLS = [
  {
    name: 'idk_submit_candidate',
    description: 'Submit a candidate artifact directly into the scoped idk project round (0 LLM cost).',
    inputSchema: {
      type: 'object',
      required: ['artifact'],
      additionalProperties: false,
      properties: {
        angle: { type: 'string', maxLength: 200 },
        artifact: { type: 'object' },
      },
    },
  },
  {
    name: 'idk_get_round_summary',
    description: 'Read decisions, pinned constraints, and excluded directions for the scoped project.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'idk_await_human_pick',
    description: 'Poll until a human selects/decides a candidate in the active round (or timeout).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        timeoutSec: { type: 'integer', minimum: 1, maximum: 60 },
      },
    },
  },
] as const

async function callServer(cfg: McpConfig, path: string, init?: RequestInit): Promise<unknown> {
  const base = validateMcpServerUrl(cfg.serverUrl)
  const target = new URL(path, base)
  const res = await fetch(target, {
    ...init,
    headers: {
      authorization: `Bearer ${cfg.token}`,
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(10_000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`idk server HTTP ${res.status}: ${text.slice(0, 200)}`)
  return text ? JSON.parse(text) : {}
}

export async function handleMcpRequest(req: JsonRpcRequest, cfg: McpConfig): Promise<unknown | null> {
  if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return { jsonrpc: '2.0', id: req?.id ?? null, error: { code: -32600, message: 'Invalid Request' } }
  }
  if (req.method === 'notifications/initialized') return null

  const id = req.id ?? null
  try {
    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-11-25',
          serverInfo: { name: 'idk-mcp', version: '0.4.0' },
          capabilities: { tools: {} },
        },
      }
    }
    if (req.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } }
    }
    if (req.method === 'tools/call') {
      const name = String(req.params?.name ?? '')
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>
      let data: unknown
      if (name === 'idk_get_round_summary') {
        data = await callServer(cfg, '/api/mcp/round-summary', { method: 'GET' })
      } else if (name === 'idk_submit_candidate') {
        data = await callServer(cfg, '/api/mcp/submit-candidate', {
          method: 'POST',
          body: JSON.stringify({ angle: args.angle, artifact: args.artifact }),
        })
      } else if (name === 'idk_await_human_pick') {
        const timeoutSec = Math.min(60, Math.max(1, Number(args.timeoutSec ?? 1)))
        const deadline = Date.now() + timeoutSec * 1000
        let latest = (await callServer(cfg, '/api/mcp/await-pick', { method: 'GET' })) as {
          picked?: boolean
        }
        while (!latest.picked && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 500))
          latest = (await callServer(cfg, '/api/mcp/await-pick', { method: 'GET' })) as {
            picked?: boolean
          }
        }
        data = latest
      } else {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Tool not permitted or unknown: ${name}` },
        }
      }
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(data) }] },
      }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } }
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: err instanceof Error ? err.message : 'MCP execution error' },
    }
  }
}

async function runStdio() {
  const serverUrl = process.env.IDK_SERVER ?? ''
  const token = process.env.IDK_MCP_TOKEN ?? ''
  if (!serverUrl || !/^idkm_[a-f0-9]{48}$/.test(token)) {
    process.stderr.write(
      'Set IDK_SERVER and project-scoped IDK_MCP_TOKEN (idkm_...) before running idk-mcp.\n',
    )
    process.exit(1)
  }
  validateMcpServerUrl(serverUrl)
  const cfg: McpConfig = { serverUrl, token }
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })
  for await (const line of rl) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcRequest
      const response = await handleMcpRequest(parsed, cfg)
      if (response !== null) process.stdout.write(JSON.stringify(response) + '\n')
    } catch {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n',
      )
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runStdio()
}
