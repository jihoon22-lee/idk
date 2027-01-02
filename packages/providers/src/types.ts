import type { CoreCapability, ExtendedCapability } from '@idk/contracts'

export const ids = [
  'codex',
  'claude',
  'claude_sdk',
  'opencode',
  'pi',
  'omp',
  'acp',
  'a2a',
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'compatible',
] as const

export type ProviderId = (typeof ids)[number]
export type Capabilities = Record<CoreCapability, boolean> & Record<ExtendedCapability, boolean>

export type PricingSource = 'env' | 'catalog' | 'builtin'

export interface ModelPrice {
  input: number
  output: number
  cachedInput?: number
  source?: PricingSource
}

export type Pricing = Record<string, ModelPrice>

export interface ProviderInfo {
  id: ProviderId
  name: string
  kind: 'api' | 'harness'
  /** Configuration present. Only probe verifies non-billable transport readiness. */
  available: boolean
  models: string[]
  capabilities: Capabilities
  modelCapabilities?: Record<string, Partial<Capabilities>>
  pricing?: Pricing
}

export interface StructuredOutputSchema {
  name: string
  schema: Record<string, unknown>
}

export interface ImageGenerationOptions {
  size?: string
  count?: number
}

export interface GenerationRequest {
  provider: string
  model?: string
  prompt: string
  system?: string
  images?: Array<{ data: string; mimeType: string }>
  maxTokens?: number
  reasoning?: string
  onReasoningDelta?: (text: string) => void
  schema?: StructuredOutputSchema
  cachePrefix?: string
  cacheKey?: string
  webSearch?: boolean
  imageGeneration?: ImageGenerationOptions
  a2aCardDigest?: string
}

export interface GenerationOptions {
  signal: AbortSignal
  onDelta?: (text: string) => void
  onReasoningDelta?: (text: string) => void
}

export interface Usage {
  input?: number
  output?: number
  costUsd?: number
  cachedInput?: number
  reasoningTokens?: number
  durationMs?: number
}

export interface GenerationCitation {
  url: string
  title: string
  quote?: string
}

export interface GeneratedImage {
  dataUrl: string
  alt: string
  width?: number
  height?: number
  prompt?: string
}

export interface Generation {
  text: string
  usage?: Usage
  model?: string
  citations?: GenerationCitation[]
  images?: GeneratedImage[]
}

export type ProviderResult = Generation
export type GenerationResult = Generation

export interface ProbeResult {
  id: ProviderId
  available: boolean
  version?: string
  status: 'unconfigured' | 'configured' | 'handshake' | 'error'
  detail?: string
}

/** Server/runner only. Never include this configuration in API responses. */
export interface ProviderConfig {
  connections: Partial<
    Record<
      ProviderId,
      {
        models: string[]
        pricing?: Pricing
        binary?: string
        args?: string[]
        baseURL?: string
        apiKey?: string
        env?: NodeJS.ProcessEnv
        streamOptions?: boolean
      }
    >
  >
  timeoutMs: number
  ttfbTimeoutMs?: number
  idleTimeoutMs?: number
}
