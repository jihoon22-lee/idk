export const ids = [
  'codex',
  'claude',
  'claude_sdk',
  'opencode',
  'pi',
  'omp',
  'acp',
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'compatible',
] as const

export type ProviderId = (typeof ids)[number]
export type Capabilities = {
  images: boolean
  files: boolean
  tools: boolean
  streaming: boolean
  cancel: boolean
  resume: boolean
  usage: boolean
  cost: boolean
  reasoning: boolean
  tokenLimit: boolean
}

export type Pricing = Record<string, { input: number; output: number }>

export interface ProviderInfo {
  id: ProviderId
  name: string
  kind: 'api' | 'harness'
  /** Configuration present. Only probe verifies non-billable transport readiness. */
  available: boolean
  models: string[]
  capabilities: Capabilities
  pricing?: Pricing
}

export interface GenerationRequest {
  provider: string
  model?: string
  prompt: string
  system?: string
  images?: Array<{ data: string; mimeType: string }>
  maxTokens?: number
  reasoning?: string
}

export interface GenerationOptions {
  signal: AbortSignal
  onDelta?: (text: string) => void
}

export interface Usage {
  input?: number
  output?: number
  costUsd?: number
}

export interface Generation {
  text: string
  usage?: Usage
  model?: string
}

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
      }
    >
  >
  timeoutMs: number
}
