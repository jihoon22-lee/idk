import type {
  Generation,
  GenerationOptions,
  GenerationRequest,
  ProviderConfig,
  ProviderId,
  Usage,
} from './types.ts'

const messages = {
  unavailable: 'AI 실행기가 설정되지 않았습니다.',
  unsupported: '선택한 모델 또는 옵션을 이 실행기에서 사용할 수 없습니다.',
  invalid: '요청과 첨부 파일 형식을 확인하세요.',
  auth: '실행기의 인증 상태와 모델 권한을 확인하세요.',
  billing: '공급자 계정의 결제 상태 또는 크레딧 잔액을 확인하세요.',
  rate_limit: '공급자의 사용량 또는 요청 한도에 도달했습니다.',
  context_length: '입력과 첨부 내용이 선택한 모델의 최대 길이를 초과했습니다.',
  model_not_found: '선택한 모델을 공급자에서 찾을 수 없습니다. 모델 설정을 확인하세요.',
  truncated: '모델 출력이 최대 토큰 한도에 도달해 중단됐습니다.',
  timeout: '모델 응답 대기 시간이 초과됐습니다.',
  cancelled: '요청을 취소했습니다.',
  transport: '실행기에 연결하지 못했습니다.',
  refused: '실행기가 요청을 거절했습니다. 모델 설정과 입력을 확인하세요.',
  protocol: '실행기 응답 형식을 확인할 수 없습니다.',
  incomplete: '실행기의 응답이 완료되지 않았습니다.',
  limit: '실행기 출력이 허용 크기를 초과했습니다.',
  cleanup: '실행기 종료를 확인하지 못했습니다.',
} as const

export type ProviderErrorCode = keyof typeof messages

export class ProviderError extends Error {
  readonly retryAfterMs?: number
  readonly notCharged?: boolean
  constructor(
    readonly code: ProviderErrorCode,
    readonly status?: number,
    options?: { retryAfterMs?: number; notCharged?: boolean },
  ) {
    super(messages[code])
    this.name = code === 'cancelled' ? 'AbortError' : 'ProviderError'
    if (
      options?.retryAfterMs !== undefined &&
      Number.isFinite(options.retryAfterMs) &&
      options.retryAfterMs >= 0
    ) {
      this.retryAfterMs = Math.round(options.retryAfterMs)
    }
    if (options?.notCharged) this.notCharged = true
  }
}

export type Connection = NonNullable<ProviderConfig['connections'][ProviderId]>
export type Input = GenerationRequest & { provider: ProviderId; model: string }
export type ObjectMap = Record<string, unknown>

export function obj(v: unknown): ObjectMap {
  return v != null && typeof v === 'object' && !Array.isArray(v) ? (v as ObjectMap) : {}
}

export function rows(v: unknown): ObjectMap[] {
  return Array.isArray(v) ? v.map(obj) : []
}

export function parse(raw: string): ObjectMap {
  try {
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return obj(value)
  } catch {
    /* never include a raw JSON excerpt in errors */
  }
  throw new ProviderError('protocol')
}

function getHeader(
  headers: Headers | Record<string, string | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 128) return undefined
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed)
    if (!Number.isFinite(seconds) || seconds < 0) return undefined
    return Math.min(Math.round(seconds * 1000), 86_400_000)
  }
  if (!/[a-zA-Z]/.test(trimmed)) return undefined
  const timestamp = Date.parse(trimmed)
  if (!Number.isFinite(timestamp)) return undefined
  return Math.max(0, Math.min(timestamp - now, 86_400_000))
}

/** Extract a safe, allowlisted ProviderErrorCode from structured JSON error payloads without leaking raw text. */
export function structuredErrorCode(body: string | ObjectMap): ProviderErrorCode | undefined {
  let root: ObjectMap
  if (typeof body === 'string') {
    if (!body || body.length > 64 * 1024) return undefined
    try {
      const parsed: unknown = JSON.parse(body)
      if (Array.isArray(parsed)) root = obj(parsed[0])
      else root = obj(parsed)
    } catch {
      return undefined
    }
  } else {
    root = body
  }
  const err = obj(root.error)
  const tokens = [err.code, err.type, err.status, root.code, root.type]
    .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128)
    .map((v) => v.toLowerCase())
  if (tokens.includes('insufficient_quota')) return 'billing'
  if (tokens.includes('context_length_exceeded')) return 'context_length'
  if (tokens.includes('model_not_found')) return 'model_not_found'
  if (tokens.includes('overloaded_error')) return 'rate_limit'
  return undefined
}

export function httpError(
  status: number,
  headers?: Headers | Record<string, string | undefined>,
  body?: string | ObjectMap,
) {
  const retryAfterMs = parseRetryAfter(getHeader(headers, 'retry-after'))
  const structured = body !== undefined ? structuredErrorCode(body) : undefined
  const code: ProviderErrorCode =
    status === 401 || status === 403
      ? 'auth'
      : (structured ??
        (status === 402
          ? 'billing'
          : status === 404
            ? 'model_not_found'
            : status === 413
              ? 'context_length'
              : status === 429 || status === 529
                ? 'rate_limit'
                : status === 408 || status === 504
                  ? 'timeout'
                  : status >= 500
                    ? 'transport'
                    : 'refused'))
  return new ProviderError(code, status, retryAfterMs !== undefined ? { retryAfterMs } : undefined)
}

export function combinedPrompt(req: Pick<Input, 'cachePrefix' | 'prompt'>) {
  return [req.cachePrefix, req.prompt].filter(Boolean).join('\n\n')
}

export function nativePrompt(req: Input) {
  const prompt = combinedPrompt(req)
  return req.system ? req.system + '\n\n' + prompt : prompt
}

export function imageURL(image: { data: string; mimeType: string }) {
  return 'data:' + image.mimeType + ';base64,' + image.data
}

export class Result {
  private readonly opts: GenerationOptions
  private readonly usage: Usage = {}
  private text = ''
  private bytes = 0
  private reasoningBytes = 0
  constructor(options: GenerationOptions) {
    this.opts = options
  }

  append(delta: unknown) {
    if (typeof delta !== 'string' || !delta) return
    this.bytes += Buffer.byteLength(delta)
    if (this.bytes > 4 * 1024 * 1024) throw new ProviderError('limit')
    this.text += delta
    this.opts.onDelta?.(delta)
  }

  reasoning(delta: unknown) {
    if (typeof delta !== 'string' || !delta) return
    this.reasoningBytes += Buffer.byteLength(delta)
    if (this.reasoningBytes > 4 * 1024 * 1024) throw new ProviderError('limit')
    this.opts.onReasoningDelta?.(delta)
  }

  fallback(text: unknown) {
    if (!this.text) this.append(text)
  }

  counts(
    input?: unknown,
    output?: unknown,
    costUsd?: unknown,
    extra?: { cachedInput?: unknown; reasoningTokens?: unknown },
  ) {
    if (isCount(input) && (input > 0 || this.usage.input === undefined)) this.usage.input = input
    if (isCount(output) && (output > 0 || this.usage.output === undefined)) this.usage.output = output
    if (typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd >= 0) this.usage.costUsd = costUsd
    if (isCount(extra?.cachedInput) && extra.cachedInput > 0) this.usage.cachedInput = extra.cachedInput
    if (isCount(extra?.reasoningTokens) && extra.reasoningTokens > 0)
      this.usage.reasoningTokens = extra.reasoningTokens
  }

  finish(model: string, final?: unknown): Generation {
    if (typeof final === 'string' && final.trim()) {
      if (Buffer.byteLength(final) > 4 * 1024 * 1024) throw new ProviderError('limit')
      this.text = final
    }
    if (!this.text.trim()) throw new ProviderError('incomplete')
    const value: Generation = { text: this.text, model }
    if (Object.keys(this.usage).length) value.usage = this.usage
    return value
  }
}

function isCount(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}

/** Add separately reported categories only where the base count excludes them. */
export function totalTokens(base: unknown, ...extra: unknown[]) {
  if (!isCount(base)) return undefined
  let total = base
  for (const value of extra) if (isCount(value)) total += value
  return total
}

export async function readErrorBody(res: Response, limit = 64 * 1024): Promise<string> {
  if (!res.body) return ''
  const stream = res.body.getReader()
  const decoder = new TextDecoder('utf8', { fatal: false })
  let total = 0
  let raw = ''
  try {
    for (;;) {
      const { value, done } = await stream.read()
      if (done) break
      const remaining = limit - total
      if (remaining <= 0) break
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value
      total += slice.byteLength
      raw += decoder.decode(slice, { stream: true })
      if (total >= limit) break
    }
    raw += decoder.decode()
    return raw
  } catch {
    return raw
  } finally {
    await stream.cancel().catch(() => {})
    stream.releaseLock()
  }
}

export async function* textChunks(res: Response, limit = 16 * 1024 * 1024, onChunk?: () => void) {
  if (!res.ok) {
    const raw = await readErrorBody(res)
    throw httpError(res.status, res.headers, raw)
  }
  if (!res.body) throw new ProviderError('incomplete')
  const stream = res.body.getReader()
  const decoder = new TextDecoder('utf8', { fatal: true })
  let total = 0
  try {
    for (;;) {
      const { value, done } = await stream.read()
      if (done) break
      if (value.byteLength > 0) onChunk?.()
      total += value.byteLength
      if (total > limit) throw new ProviderError('limit')
      yield decoder.decode(value, { stream: true })
    }
    yield decoder.decode()
  } finally {
    await stream.cancel().catch(() => {})
    stream.releaseLock()
  }
}

export async function jsonResponse(res: Response, onChunk?: () => void): Promise<ObjectMap> {
  let raw = ''
  for await (const chunk of textChunks(res, undefined, onChunk)) raw += chunk
  return parse(raw)
}

export async function jsonResponseList(res: Response, onChunk?: () => void): Promise<ObjectMap[]> {
  let raw = ''
  for await (const chunk of textChunks(res, undefined, onChunk)) raw += chunk
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new ProviderError('protocol')
  }
  if (Array.isArray(value)) {
    if (
      !value.length ||
      !value.every((item) => item != null && typeof item === 'object' && !Array.isArray(item))
    )
      throw new ProviderError('protocol')
    return value.map(obj)
  }
  if (value && typeof value === 'object') return [obj(value)]
  throw new ProviderError('protocol')
}
