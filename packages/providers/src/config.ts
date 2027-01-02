import { accessSync, constants, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { delimiter, isAbsolute, join } from 'node:path'
import { supportsImageModel } from '@idk/contracts'
import { builtinPricing } from './pricing.ts'
import {
  ids,
  type Capabilities,
  type ProviderConfig,
  type ProviderId,
  type ProviderInfo,
  type Pricing,
} from './types.ts'

const names: Record<ProviderId, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  claude_sdk: 'Claude Agent SDK',
  opencode: 'OpenCode',
  pi: 'Pi',
  omp: 'OMP',
  acp: 'ACP',
  a2a: 'A2A',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  compatible: 'OpenAI-compatible',
}

const apis = {
  openai: ['OPENAI_API_KEY', 'https://api.openai.com/v1', 'gpt-4.1-mini'],
  anthropic: ['ANTHROPIC_API_KEY', 'https://api.anthropic.com/v1', 'claude-sonnet-4-6'],
  gemini: ['GEMINI_API_KEY', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-3.5-flash'],
  openrouter: ['OPENROUTER_API_KEY', 'https://openrouter.ai/api/v1', 'openai/gpt-4.1-mini'],
  compatible: ['IDK_COMPATIBLE_API_KEY', '', ''],
} as const

const binEnvs: Record<string, string[]> = {
  codex: ['CODEX_HOME'],
  claude: ['CLAUDE_CONFIG_DIR'],
  opencode: ['OPENCODE_CONFIG_DIR'],
  pi: ['PI_CODING_AGENT_DIR'],
  omp: ['PI_CODING_AGENT_DIR', 'OMP_DIR'],
}

function resolveBinary(value: string, env: NodeJS.ProcessEnv) {
  const candidates = isAbsolute(value)
    ? [value]
    : (env.PATH ?? '')
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => join(dir, value))
  for (const candidate of candidates) {
    try {
      if (!statSync(candidate).isFile()) continue
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      /* An unavailable binary may be shadowed by a missing path. */
    }
  }
  return undefined
}

function csv(value?: string) {
  return [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ]
}

function prices(source: string | undefined, models: string[]): Pricing | undefined {
  if (!source || source.length > 500_000) return undefined
  const prices: Pricing = Object.create(null)
  try {
    const data = JSON.parse(source) as Pricing
    for (const id of models) {
      if (!Object.hasOwn(data, id)) continue
      const pair = data[id]
      if (!pair || ![pair.input, pair.output].every((v) => Number.isFinite(v) && v >= 0)) continue
      const cachedInput =
        pair.cachedInput !== undefined && Number.isFinite(pair.cachedInput) && pair.cachedInput >= 0
          ? pair.cachedInput
          : undefined
      prices[id] = {
        input: pair.input,
        output: pair.output,
        ...(cachedInput !== undefined ? { cachedInput } : {}),
        source: 'env',
      }
    }
    return Object.keys(prices).length ? prices : undefined
  } catch {
    return undefined
  }
}

const ENV_CACHE_TTL_MS = 30_000
const ENV_CACHE_MAX = 32
const envConfigCache = new Map<string, { expiresAt: number; value: ProviderConfig }>()

function envFingerprint(env: NodeJS.ProcessEnv): string {
  const keys = Object.keys(env)
    .filter(
      (k) =>
        k.startsWith('IDK_') ||
        k === 'OPENAI_API_KEY' ||
        k === 'ANTHROPIC_API_KEY' ||
        k === 'GEMINI_API_KEY' ||
        k === 'OPENROUTER_API_KEY' ||
        k === 'PATH' ||
        k === 'HOME' ||
        k === 'LANG' ||
        k === 'TZ' ||
        k === 'SSL_CERT_FILE' ||
        k === 'NODE_EXTRA_CA_CERTS' ||
        k.startsWith('XDG_') ||
        k === 'CODEX_HOME' ||
        k === 'CLAUDE_CONFIG_DIR' ||
        k === 'OPENCODE_CONFIG_DIR' ||
        k === 'PI_CODING_AGENT_DIR' ||
        k === 'OMP_DIR',
    )
    .sort()
  let out = ''
  for (const k of keys) out += `${k}=${env[k] ?? ''}\0`
  return out
}

function cloneProviderConfig(cfg: ProviderConfig): ProviderConfig {
  const connections: ProviderConfig['connections'] = {}
  for (const [id, conn] of Object.entries(cfg.connections)) {
    if (!conn) continue
    const pricing: Pricing | undefined = conn.pricing
      ? Object.assign(
          Object.create(null) as Pricing,
          Object.fromEntries(Object.entries(conn.pricing).map(([m, p]) => [m, { ...p }])),
        )
      : undefined
    connections[id as ProviderId] = {
      ...conn,
      models: [...conn.models],
      ...(conn.args ? { args: [...conn.args] } : {}),
      ...(conn.env ? { env: { ...conn.env } } : {}),
      ...(pricing ? { pricing } : {}),
    }
  }
  return { ...cfg, connections }
}

export function clearConfigCache() {
  envConfigCache.clear()
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  const fp = envFingerprint(env)
  const now = Date.now()
  const hit = envConfigCache.get(fp)
  if (hit && hit.expiresAt > now) {
    return cloneProviderConfig(hit.value)
  }
  const connections: ProviderConfig['connections'] = {}
  const enabled = csv(env.IDK_HARNESSES)
  for (const id of ids) {
    const prefix = 'IDK_' + id.toUpperCase()
    const models = csv(env[prefix + '_MODELS'])
    if (id === 'a2a') {
      const rawAgents = env.IDK_A2A_AGENTS?.trim()
      if (!rawAgents) continue
      let urls: string[] = []
      let primaryBase: string | undefined
      if (rawAgents.startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(rawAgents)
          if (Array.isArray(parsed)) {
            urls = parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          }
        } catch {
          continue
        }
      } else {
        urls = csv(rawAgents)
      }
      if (!urls.length) continue
      const allowLoopback = env.IDK_A2A_ALLOW_LOOPBACK === '1'
      const allowHttp = env.IDK_A2A_ALLOW_HTTP === '1'
      const validUrls: string[] = []
      let primaryKey: string | undefined
      let tokenMap: Record<string, string> = {}
      if (env.IDK_A2A_TOKENS?.trim()) {
        try {
          const parsed: unknown = JSON.parse(env.IDK_A2A_TOKENS)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            tokenMap = parsed as Record<string, string>
          }
        } catch {
          tokenMap = {}
        }
      }
      for (const rawUrl of urls) {
        let u: URL
        try {
          u = new URL(rawUrl)
        } catch {
          continue
        }
        const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
        const isLoopback = host === '127.0.0.1' || host === '::1' || host === 'localhost'
        const okProto =
          u.protocol === 'https:' || (u.protocol === 'http:' && (allowHttp || (isLoopback && allowLoopback)))
        if (!okProto || u.username || u.password || u.hash) continue
        const normalized = u.href.replace(/\/+$/, '')
        validUrls.push(normalized)
        if (!primaryBase) {
          primaryBase = normalized
          primaryKey = Object.hasOwn(tokenMap, normalized) ? tokenMap[normalized] : undefined
        }
      }
      if (!primaryBase || !validUrls.length) continue
      connections.a2a = {
        baseURL: primaryBase,
        models: validUrls,
        ...(primaryKey ? { apiKey: primaryKey } : {}),
        env: {
          ...(allowHttp ? { IDK_A2A_ALLOW_HTTP: '1' } : {}),
          ...(allowLoopback ? { IDK_A2A_ALLOW_LOOPBACK: '1' } : {}),
        },
      }
      continue
    }
    if (id in apis) {
      const [keyName, defaultBase, defaultModel] = apis[id as keyof typeof apis]
      const apiKey = env[keyName]?.trim()
      if (id !== 'compatible' && !apiKey) continue
      // A user-authorized OpenRouter key must only go to OpenRouter.
      const endpoint = id === 'openrouter' ? defaultBase : env[prefix + '_BASE_URL'] || defaultBase
      if (!endpoint || (!defaultModel && !models.length)) continue
      let url: URL
      try {
        url = new URL(endpoint)
      } catch {
        continue
      }
      const trustedHTTP =
        ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || env.IDK_TRUST_HTTP_BACKEND === '1'
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && trustedHTTP))
      )
        continue
      connections[id] = {
        baseURL: url.href.replace(/\/+$/, ''),
        models: models.length ? models : [defaultModel],
        ...(apiKey ? { apiKey } : {}),
        ...(id === 'compatible' && env.IDK_COMPATIBLE_STREAM_OPTIONS === '0' ? { streamOptions: false } : {}),
      }
      continue
    }
    if (!enabled.includes(id)) continue
    const file = env[prefix + '_BIN'] || (id === 'claude_sdk' ? 'claude' : id !== 'acp' ? id : '')
    const binary = file && resolveBinary(file, env)
    if (!binary) continue
    let args: string[] = []
    if (id === 'acp') {
      try {
        const raw: unknown = JSON.parse(env.IDK_ACP_ARGS ?? '[]')
        if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) continue
        args = raw
      } catch {
        continue
      }
    }
    // Keep service secrets (database, encryption keys, runner pairing etc.) out of children.
    const childEnv: NodeJS.ProcessEnv = {}
    for (const key of [
      'HOME',
      'PATH',
      'LANG',
      'TZ',
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
      'XDG_CACHE_HOME',
      'XDG_STATE_HOME',
      'SSL_CERT_FILE',
      'NODE_EXTRA_CA_CERTS',
      ...(binEnvs[id] ?? []),
    ]) {
      if (env[key]) childEnv[key] = env[key]
    }
    // Selecting a locally authenticated CLI must not implicitly spend a direct API key.
    const explicitKey = env[prefix + '_API_KEY']
    if (explicitKey && id === 'codex') childEnv.OPENAI_API_KEY = explicitKey
    if (explicitKey && id === 'claude') childEnv.ANTHROPIC_API_KEY = explicitKey
    if (id === 'claude_sdk') {
      const folder = env.IDK_CLAUDE_SDK_DIR
      if (!folder || !isAbsolute(folder) || !explicitKey?.trim()) continue
      try {
        if (!statSync(join(folder, 'sdk.mjs')).isFile() || !statSync(join(folder, 'package.json')).isFile())
          continue
      } catch {
        continue
      }
      // A user-installed SDK is loaded only by a fresh, narrowly configured subprocess.
      connections[id] = {
        binary: process.execPath,
        args: [fileURLToPath(new URL('./claude-sdk.mjs', import.meta.url)), folder, binary],
        env: {
          PATH: childEnv.PATH,
          LANG: childEnv.LANG,
          NODE_EXTRA_CA_CERTS: childEnv.NODE_EXTRA_CA_CERTS,
          SSL_CERT_FILE: childEnv.SSL_CERT_FILE,
          ANTHROPIC_API_KEY: explicitKey.trim(),
        },
        models: models.length ? models : ['default'],
      }
      continue
    }
    connections[id] = { binary, args, env: childEnv, models: models.length ? models : ['default'] }
  }
  for (const id of ids) {
    const connection = connections[id]
    if (!connection) continue
    const envPricing = prices(env['IDK_' + id.toUpperCase() + '_PRICING'], connection.models)
    const officialBase = id in apis ? apis[id as keyof typeof apis][1] : ''
    const allowBuiltin =
      env.IDK_BUILTIN_PRICING !== '0' &&
      (env.IDK_BUILTIN_PRICING === '1' || (!!officialBase && connection.baseURL === officialBase))
    const merged: Pricing = Object.create(null)
    if (allowBuiltin) {
      for (const model of connection.models) {
        const ref = builtinPricing(id, model)
        if (ref) merged[model] = ref
      }
    }
    if (envPricing) {
      for (const [model, pair] of Object.entries(envPricing)) {
        merged[model] = pair
      }
    }
    if (Object.keys(merged).length) connection.pricing = merged
  }
  const timeout = Number(env.IDK_PROVIDER_TIMEOUT_MS)
  const timeoutMs = Number.isSafeInteger(timeout) && timeout > 0 ? Math.min(timeout, 3_600_000) : 180_000
  const rawTtfb = Number(env.IDK_PROVIDER_TTFB_TIMEOUT_MS)
  const rawIdle = Number(env.IDK_PROVIDER_IDLE_TIMEOUT_MS)
  const ttfbTimeoutMs = Math.min(
    timeoutMs,
    Number.isSafeInteger(rawTtfb) && rawTtfb > 0 ? rawTtfb : DEFAULT_TTFB_TIMEOUT_MS,
  )
  const idleTimeoutMs = Math.min(
    timeoutMs,
    Number.isSafeInteger(rawIdle) && rawIdle > 0 ? rawIdle : DEFAULT_IDLE_TIMEOUT_MS,
  )
  const result: ProviderConfig = {
    connections,
    timeoutMs,
    ttfbTimeoutMs,
    idleTimeoutMs,
  }
  if (envConfigCache.size >= ENV_CACHE_MAX) {
    const oldest = envConfigCache.keys().next().value
    if (oldest !== undefined) envConfigCache.delete(oldest)
  }
  envConfigCache.set(fp, { expiresAt: now + ENV_CACHE_TTL_MS, value: cloneProviderConfig(result) })
  return result
}

export const DEFAULT_TTFB_TIMEOUT_MS = 30_000
export const DEFAULT_IDLE_TIMEOUT_MS = 45_000

export function capabilitiesFor(id: ProviderId): Capabilities {
  // Capabilities of the adapter, distinct from a specific model's modalities.
  if (id === 'a2a') {
    return {
      images: true,
      files: false,
      tools: false,
      streaming: true,
      cancel: true,
      resume: false,
      usage: false,
      cost: false,
      reasoning: false,
      tokenLimit: false,
      structuredOutput: false,
      promptCaching: false,
      webSearch: false,
      imageGeneration: false,
    }
  }
  return {
    images: true,
    files: false,
    tools: false,
    streaming: true,
    cancel: true,
    resume: false,
    usage: id !== 'acp',
    cost: ['claude', 'claude_sdk', 'openrouter', 'pi', 'omp', 'opencode'].includes(id),
    reasoning: [
      'codex',
      'pi',
      'claude',
      'claude_sdk',
      'openai',
      'anthropic',
      'gemini',
      'openrouter',
    ].includes(id),
    tokenLimit: id in apis,
    structuredOutput: ['openai', 'anthropic', 'gemini', 'openrouter'].includes(id),
    promptCaching: ['openai', 'anthropic', 'gemini', 'openrouter', 'claude', 'claude_sdk', 'pi'].includes(id),
    webSearch: ['openai', 'anthropic', 'gemini'].includes(id),
    imageGeneration: ['openai', 'gemini', 'openrouter'].includes(id),
  }
}

export function supportsImageGeneration(providerId: string, model: string): boolean {
  return supportsImageModel(providerId, model)
}

export function listProviders(config: ProviderConfig): ProviderInfo[] {
  return ids.map((id) => {
    const connection = config.connections[id]
    const caps = capabilitiesFor(id)
    const models = [...(connection?.models ?? [])]
    const modelCapabilities: Record<string, Partial<Capabilities>> | undefined =
      caps.imageGeneration && models.length
        ? Object.fromEntries(models.map((m) => [m, { imageGeneration: supportsImageGeneration(id, m) }]))
        : undefined
    return {
      id,
      name: names[id],
      kind: id in apis || id === 'a2a' ? 'api' : 'harness',
      available: !!connection,
      models,
      capabilities: caps,
      ...(modelCapabilities ? { modelCapabilities } : {}),
      ...(connection?.pricing ? { pricing: connection.pricing } : {}),
    }
  })
}
