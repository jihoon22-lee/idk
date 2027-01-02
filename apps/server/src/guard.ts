import { isIP } from 'node:net'
import type { FastifyInstance } from 'fastify'
import type { ServerConfig } from './config.ts'
import { ApiError, overQuota } from './errors.ts'

const MAX_RATE_BUCKETS = 20_000
const IMMUTABLE_ASSET = /^\/assets\/[\w.-]+-[\w-]{8,}\.(?:js|css|woff2?)$/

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

export function rateLimitIp(raw: string | undefined): string {
  if (!raw) return 'unknown'
  const ip = raw
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%', 1)[0]
    .toLowerCase()
  const family = isIP(ip)
  if (family === 4 || family !== 6) return ip
  let addr = ip
  if (addr.includes('.')) {
    const lastColon = addr.lastIndexOf(':')
    const v4 = addr
      .slice(lastColon + 1)
      .split('.')
      .map(Number)
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return ip
    const hi = ((v4[0] << 8) | v4[1]).toString(16)
    const lo = ((v4[2] << 8) | v4[3]).toString(16)
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`
  }
  const halves = addr.split('::')
  if (halves.length > 2) return ip
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves[1] ? halves[1].split(':') : []
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return ip
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right].map((g) => parseInt(g, 16))
  if (groups.length !== 8 || groups.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return ip
  // Normalize IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) to their IPv4 address.
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`
}

export function guard(app: FastifyInstance, cfg: ServerConfig) {
  const hosts = new Set(Array.from(cfg.origins, (origin) => new URL(origin).host))
  const https = cfg.origin.startsWith('https:')
  const limited = new Map<string, { expires: number; count: number }>()
  const allow = (key: string, max: number, window: number) => {
    const now = Date.now()
    let row = limited.get(key)
    if (row && row.expires > now) {
      // Refresh key order for LRU eviction.
      limited.delete(key)
      limited.set(key, row)
    } else {
      if (row) limited.delete(key)
      if (limited.size >= MAX_RATE_BUCKETS) {
        for (const [k, r] of limited) {
          if (r.expires <= now) limited.delete(k)
        }
        if (limited.size >= MAX_RATE_BUCKETS) {
          for (const k of limited.keys()) {
            limited.delete(k)
            if (limited.size < MAX_RATE_BUCKETS) break
          }
        }
      }
      row = { expires: now + window, count: 0 }
      limited.set(key, row)
    }
    if (++row.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((row.expires - now) / 1000))
      throw overQuota('요청이 너무 많습니다. 잠시 후 다시 시도하세요.', retryAfterSec)
    }
  }
  app.addHook('onRequest', async (req, reply) => {
    const { origin, host, upgrade } = req.headers
    const route = req.routeOptions.url
    const frame =
      req.method === 'GET' &&
      (route === '/api/preview-shell' ||
        route === '/api/mcp-app-shell' ||
        route === '/api/webcontainer-shell')
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    const noTransform =
      route === '/api/session' ||
      route?.startsWith('/api/auth/') ||
      route?.startsWith('/api/oauth/') ||
      route === '/api/runner/pair'
    reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Permissions-Policy', 'camera=(),microphone=(),geolocation=()')
      .header('Cache-Control', noTransform ? 'private, no-store, no-transform' : 'private, no-store')
    if (https) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    if (!frame) reply.header('X-Frame-Options', 'DENY').header('Content-Security-Policy', csp)
    if (
      !host ||
      (!hosts.has(host.toLowerCase()) &&
        route !== '/api/health' &&
        route !== '/api/ready' &&
        !(route === '/api/metrics' && cfg.metricsToken))
    ) {
      throw new ApiError(403, 'HOST', '서버의 IDK_ORIGIN 설정과 요청 주소가 다릅니다.')
    }
    // Machine runners and bearer-only idk-mcp submit calls have no web origin or cookie.
    // Browser upgrades and cookie-bearing mutations always enforce CSRF checks.
    const bearerMcpSubmit = route === '/api/mcp/submit-candidate' && !req.headers.cookie && !origin
    if (
      (origin !== undefined && !cfg.origins.has(origin)) ||
      (upgrade && !origin && req.headers.cookie) ||
      (mutating &&
        !bearerMcpSubmit &&
        (req.headers['x-idk-request'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site'))
    ) {
      throw new ApiError(403, 'BAD_ORIGIN', '허용되지 않은 요청입니다.')
    }
    const ip = rateLimitIp(req.ip)
    if (cfg.mode === 'public') {
      if (req.url.startsWith('/api/')) allow(`api:${ip}`, 600, 60_000)
      if (route === '/api/auth/register') allow(`register:${ip}`, 10, 60 * 60_000)
      if (route === '/api/uploads' && mutating) allow(`upload:${ip}`, 40, 60_000)
      if (route === '/api/oauth/openrouter') allow(`openrouter:${ip}`, 20, 60_000)
      if (upgrade) allow(`upgrade:${ip}`, 40, 60_000)
    } else {
      if (upgrade) allow(`upgrade:${ip}`, 40, 60_000)
      if (mutating && route?.startsWith('/api/auth/')) allow(`auth:${ip}`, 60, 60_000)
    }
  })
  app.addHook('onSend', async (req, reply, payload) => {
    if (
      reply.statusCode === 200 &&
      req.method === 'GET' &&
      req.url.startsWith('/assets/') &&
      IMMUTABLE_ASSET.test(req.url)
    ) {
      reply.header('Cache-Control', 'public, max-age=31536000, immutable')
    }
    return payload
  })
}
