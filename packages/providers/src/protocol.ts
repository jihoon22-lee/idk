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
  rate_limit: '공급자의 사용량 또는 요청 한도에 도달했습니다.',
  timeout: '모델 응답 대기 시간이 초과됐습니다.',
  cancelled: '요청을 취소했습니다.',
  transport: '실행기에 연결하지 못했습니다.',
  refused: '실행기가 요청을 거절했습니다. 모델 설정과 입력을 확인하세요.',
  protocol: '실행기 응답 형식을 확인할 수 없습니다.',
  incomplete: '실행기의 응답이 완료되지 않았습니다.',
  limit: '실행기 출력이 허용 크기를 초과했습니다.',
  cleanup: '실행기 종료를 확인하지 못했습니다.',
}

export class ProviderError extends Error {
  constructor(
    readonly code: keyof typeof messages,
    readonly status?: number,
  ) {
    super(messages[code])
    this.name = code === 'cancelled' ? 'AbortError' : 'ProviderError'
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

export function httpError(status: number) {
  const code =
    status === 401 || status === 403
      ? 'auth'
      : status === 429 || status === 402
        ? 'rate_limit'
        : status === 408 || status === 504
          ? 'timeout'
          : status >= 500
            ? 'transport'
            : 'refused'
  return new ProviderError(code, status)
}

export function nativePrompt(req: Input) {
  return req.system ? req.system + '\n\n' + req.prompt : req.prompt
}

export function imageURL(image: { data: string; mimeType: string }) {
  return 'data:' + image.mimeType + ';base64,' + image.data
}

export class Result {
  private readonly opts: GenerationOptions
  private readonly usage: Usage = {}
  private text = ''
  private bytes = 0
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

  fallback(text: unknown) {
    if (!this.text) this.append(text)
  }

  counts(input?: unknown, output?: unknown, costUsd?: unknown) {
    if (isCount(input)) this.usage.input = input
    if (isCount(output)) this.usage.output = output
    if (typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd >= 0) this.usage.costUsd = costUsd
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

export async function* textChunks(res: Response, limit = 16 * 1024 * 1024) {
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw httpError(res.status)
  }
  if (!res.body) throw new ProviderError('incomplete')
  const stream = res.body.getReader()
  const decoder = new TextDecoder('utf8', { fatal: true })
  let total = 0
  try {
    for (;;) {
      const { value, done } = await stream.read()
      if (done) break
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

export async function jsonResponse(res: Response): Promise<ObjectMap> {
  let raw = ''
  for await (const chunk of textChunks(res)) raw += chunk
  return parse(raw)
}
