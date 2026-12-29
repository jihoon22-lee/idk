import type { ModelPrice, ProviderId } from './types.ts'

export type { ModelPrice } from './types.ts'

export const PRICING_UPDATED_AT = '2026-04-01'

type PriceEntry = { input: number; output: number; cachedInput?: number }

const OPENAI_PRICES: Record<string, PriceEntry> = {
  'gpt-4.1': { input: 2.0, output: 8.0, cachedInput: 0.5 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6, cachedInput: 0.1 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4, cachedInput: 0.025 },
  'gpt-4o': { input: 2.5, output: 10.0, cachedInput: 1.25 },
  'gpt-4o-mini': { input: 0.15, output: 0.6, cachedInput: 0.075 },
  o3: { input: 2.0, output: 8.0, cachedInput: 0.5 },
  'o4-mini': { input: 1.1, output: 4.4, cachedInput: 0.275 },
  'gpt-image-1': { input: 5.0, output: 40.0, cachedInput: 1.25 },
}

const ANTHROPIC_PRICES: Record<string, PriceEntry> = {
  'claude-sonnet-4-6': { input: 3.0, output: 15.0, cachedInput: 0.3 },
  'claude-opus-4-6': { input: 15.0, output: 75.0, cachedInput: 1.5 },
  'claude-haiku-4-5': { input: 0.8, output: 4.0, cachedInput: 0.08 },
}

const GEMINI_PRICES: Record<string, PriceEntry> = {
  'gemini-2.5-pro': { input: 1.25, output: 10.0, cachedInput: 0.31 },
  'gemini-2.5-flash': { input: 0.15, output: 0.6, cachedInput: 0.0375 },
  'gemini-3.5-flash': { input: 0.15, output: 0.6, cachedInput: 0.0375 },
}

const OPENROUTER_PRICES: Record<string, PriceEntry> = {
  ...Object.fromEntries(Object.entries(OPENAI_PRICES).map(([k, v]) => ['openai/' + k, v])),
  ...Object.fromEntries(Object.entries(ANTHROPIC_PRICES).map(([k, v]) => ['anthropic/' + k, v])),
  ...Object.fromEntries(Object.entries(GEMINI_PRICES).map(([k, v]) => ['google/' + k, v])),
}

const TABLES: Partial<Record<ProviderId, Record<string, PriceEntry>>> = {
  openai: OPENAI_PRICES,
  anthropic: ANTHROPIC_PRICES,
  gemini: GEMINI_PRICES,
  openrouter: OPENROUTER_PRICES,
}

/**
 * Exact-match built-in reference pricing per 1M tokens (USD).
 * Never guesses prices for unknown, custom, or mock model IDs.
 */
export function builtinPricing(providerId: ProviderId, model: string): ModelPrice | undefined {
  const table = TABLES[providerId]
  if (!table || !Object.hasOwn(table, model)) return undefined
  const entry = table[model]
  return {
    input: entry.input,
    output: entry.output,
    ...(entry.cachedInput !== undefined ? { cachedInput: entry.cachedInput } : {}),
    source: 'builtin',
  }
}
