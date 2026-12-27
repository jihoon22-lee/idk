import type { FastifyInstance } from 'fastify'
import type { ServerConfig } from './config.ts'
import { ApiError, overQuota } from './errors.ts'

const csp = [
  "default-src 'self'",
  "script-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

export function guard(app: FastifyInstance, cfg: ServerConfig) {
  const hosts = new Set(Array.from(cfg.origins, (origin) => new URL(origin).host))
  const limited = new Map<string, { expires: number; count: number }>()
  const allow = (key: string, max: number, window: number) => {
    const now = Date.now()
    let row = limited.get(key)
    if (!row || row.expires <= now) {
      if (limited.size >= 20_000) {
        for (const [k, r] of limited) if (r.expires <= now) limited.delete(k)
        if (limited.size >= 20_000) throw overQuota('현재 접속 요청이 많습니다.')
      }
      row = { expires: now + window, count: 0 }
      limited.set(key, row)
    }
    if (++row.count > max) throw overQuota('요청이 너무 많습니다. 잠시 후 다시 시도하세요.')
  }
  app.addHook('onRequest', async (req, reply) => {
    const { origin, host, upgrade } = req.headers
    const route = req.routeOptions.url
    const frame = req.method === 'GET' && route === '/api/preview-shell'
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Permissions-Policy', 'camera=(),microphone=(),geolocation=()')
      .header('Cache-Control', 'private, no-store')
    if (
      req.method === 'GET' &&
      req.url.startsWith('/assets/') &&
      /^\/assets\/[\w.-]+-[\w-]{8,}\.(?:js|css|woff2?)$/.test(req.url)
    ) {
      reply.header('Cache-Control', 'public, max-age=31536000, immutable')
    }
    if (!frame) reply.header('X-Frame-Options', 'DENY').header('Content-Security-Policy', csp)
    if (!host || (!hosts.has(host.toLowerCase()) && route !== '/api/health')) {
      throw new ApiError(403, 'HOST', '서버의 IDK_ORIGIN 설정과 요청 주소가 다릅니다.')
    }
    // Machine runners use an authenticated upgrade with no web origin. Browser
    // upgrades always need an allowed origin before the WebSocket handler runs.
    if (
      (origin !== undefined && !cfg.origins.has(origin)) ||
      (upgrade && !origin && req.headers.cookie) ||
      (mutating && (req.headers['x-idk-request'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site'))
    ) {
      throw new ApiError(403, 'BAD_ORIGIN', '허용되지 않은 요청입니다.')
    }
    if (cfg.mode === 'public') {
      if (route?.startsWith('/api/')) allow(`api:${req.ip}`, 600, 60_000)
      if (route === '/api/auth/register') allow(`register:${req.ip}`, 10, 60 * 60_000)
      if (route === '/api/uploads' && mutating) allow(`upload:${req.ip}`, 40, 60_000)
      if (route === '/api/oauth/openrouter') allow(`openrouter:${req.ip}`, 20, 60_000)
      if (upgrade) allow(`upgrade:${req.ip}`, 40, 60_000)
    }
  })
}
