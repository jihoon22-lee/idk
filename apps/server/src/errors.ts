import { z } from 'zod'

export class ApiError extends Error {
  readonly statusCode: number
  readonly code: string
  readonly retryAfterSec?: number
  constructor(statusCode: number, code: string, message: string, retryAfterSec?: number) {
    super(message)
    this.statusCode = statusCode
    this.code = code
    this.retryAfterSec = retryAfterSec
  }
}
export const notFound = () => new ApiError(404, 'NOT_FOUND', '항목을 찾을 수 없습니다.')
export const unauthenticated = () => new ApiError(401, 'LOGIN_REQUIRED', '로그인이 필요합니다.')
export function isUuid(id: string): boolean {
  return typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
}
export function objectId(params: unknown): string {
  const { id } = z.object({ id: z.string() }).parse(params)
  if (!isUuid(id)) throw notFound()
  return id
}
export const conflict = () =>
  new ApiError(
    409,
    'REVISION_CONFLICT',
    '다른 탭에서 이 프로젝트를 변경했습니다. 현재 변경을 보관한 뒤 최신 내용을 열 수 있습니다.',
  )
export const overQuota = (message: string, retryAfterSec?: number) =>
  new ApiError(429, 'QUOTA', message, retryAfterSec)
export const tooLarge = () => new ApiError(413, 'SIZE_LIMIT', '파일 또는 요청 크기 제한을 초과했습니다.')

// Keep run logs and diagnostics bounded and strip common credential formats.
export function logLine(raw: string) {
  return String(raw)
    .slice(0, 4096)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/idkr_[a-f0-9]{64}/gi, '[redacted]')
    .replace(
      /((?:authorization|api[_-]?key|passw(?:or)?d|secret|(?:(?:access|refresh|id)[_-]?)?token|cookie|prompt)\b['"]?\s*[:=]\s*)[^\n]+/gi,
      '$1[redacted]',
    )
    .replace(/(bearer\s+|sk-|gh[pousr]_|github_pat_|AIza)[^\s"'&,;]+/gi, '$1[redacted]')
    .replace(/(https?:\/\/)[^/ \t]*@/gi, '$1[redacted]@')
    .slice(0, 1200)
}

export function errorDetails(err: unknown): {
  type: string
  code?: string
  message: string
  stack?: string
} {
  if (err instanceof Error) {
    const withCode = err as Error & { code?: unknown }
    return {
      type: err.name,
      ...(typeof withCode.code === 'string' ? { code: withCode.code } : {}),
      message: logLine(err.message),
      ...(err.stack
        ? {
            stack: err.stack
              .split('\n')
              .slice(0, 12)
              .map((line) => logLine(line))
              .join('\n'),
          }
        : {}),
    }
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>
    if (typeof rec.type === 'string' && typeof rec.message === 'string') {
      return {
        type: rec.type,
        ...(typeof rec.code === 'string' ? { code: rec.code } : {}),
        message: logLine(rec.message),
        ...(typeof rec.stack === 'string'
          ? {
              stack: rec.stack
                .split('\n')
                .slice(0, 12)
                .map((line) => logLine(line))
                .join('\n'),
            }
          : {}),
      }
    }
  }
  return { type: typeof err, message: logLine(String(err)) }
}

export function publicError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  if (error instanceof z.ZodError) return new ApiError(400, 'INVALID_REQUEST', '입력 형식을 확인해 주세요.')
  const err = error as { statusCode?: number; code?: string }
  if (err?.statusCode === 413) return tooLarge()
  if (err?.statusCode === 415)
    return new ApiError(415, 'UNSUPPORTED_MEDIA', '지원하지 않는 데이터 형식입니다.')
  if (err?.statusCode === 400 || err?.code === '22P05')
    return new ApiError(400, 'INVALID_REQUEST', '잘못된 요청입니다.')
  if (err?.statusCode === 404) return notFound()
  if (err?.statusCode === 401) return unauthenticated()
  if (err?.statusCode === 403) return new ApiError(403, 'FORBIDDEN', '요청이 거부됐습니다.')
  return new ApiError(500, 'INTERNAL_ERROR', '요청을 처리하지 못했습니다. 나중에 다시 시도해 주세요.')
}
