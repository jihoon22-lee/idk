import { RELEASE, VERSION } from '@idk/contracts'
import { usageRoutes } from './usage.ts'
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import Fastify from 'fastify'
import compress from '@fastify/compress'
import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import serveStatic from '@fastify/static'
import websocket from '@fastify/websocket'
import { Pool } from 'pg'
import { Auth } from './auth.ts'
import type { ServerConfig } from './config.ts'
import { migrate } from './database.ts'
import { errorDetails, notFound, publicError } from './errors.ts'
import { guard } from './guard.ts'
import { Jobs } from './jobs.ts'
import { KeyStore } from './oauth.ts'
import type { Integration, Services } from './ports.ts'
import { getProject, projectRoutes } from './projects.ts'
import { hypothesisRoutes } from './hypotheses.ts'
import { interopRoutes } from './interop-routes.ts'
import { presetRoutes } from './presets.ts'
import { runRoutes } from './run-routes.ts'
import { StreamBus } from './stream-bus.ts'
import { MAX_FILE_BYTES, Uploads, type BlobStore } from './uploads.ts'
import { Worker } from './worker.ts'

export interface ServerOptions {
  config: ServerConfig
  integration: Integration
  pool?: Pool
  blobs?: BlobStore
  startWorker?: boolean
  exchangeOpenRouter?: Parameters<KeyStore['routes']>[2]
}

const VALID_LOG_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
function resolveLogLevel(env: NodeJS.ProcessEnv = process.env) {
  const requested = env.IDK_LOG_LEVEL?.trim().toLowerCase()
  if (requested && VALID_LOG_LEVELS.has(requested)) return requested
  if (env.NODE_ENV === 'test' || env.NODE_TEST_CONTEXT) return 'warn'
  return 'info'
}

export async function createServer(options: ServerOptions) {
  const { config: cfg, integration } = options
  const trustProxy =
    typeof cfg.trustProxy === 'number'
      ? (_address: string, hop: number) => hop < (cfg.trustProxy as number)
      : (cfg.trustProxy ?? false)
  const app = Fastify({
    logger: {
      level: resolveLogLevel(),
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        censor: '[Redacted]',
      },
      serializers: {
        err(err) {
          const details = errorDetails(err)
          return { ...details, stack: details.stack ?? '' }
        },
        req(req) {
          const rawUrl = req.url ?? ''
          return {
            method: req.method,
            url: rawUrl.startsWith('/api/oauth/openrouter/callback') ? rawUrl.split('?', 1)[0] : rawUrl,
            host: req.host,
            remoteAddress: req.ip,
            remotePort: req.socket?.remotePort,
          }
        },
      },
    },
    bodyLimit: MAX_FILE_BYTES,
    requestTimeout: 60_000,
    connectionTimeout: 0,
    trustProxy,
  })
  const pool =
    options.pool ??
    new Pool({
      connectionString: cfg.databaseUrl,
      max: cfg.dbPoolMax,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 15_000,
      application_name: 'idk',
    })
  if (!options.pool) {
    pool.on('error', (err) => app.log.error({ err: errorDetails(err) }, 'idk: lost idle database connection'))
  }
  const jobs = new Jobs(pool, cfg.quotas)
  const auth = new Auth(pool, cfg)
  const uploads = new Uploads(pool, cfg, options.blobs, app.log)
  const credentials = new KeyStore(pool, cfg.secret)
  const services: Services = {
    mode: cfg.mode,
    origin: cfg.origin,
    sql: pool,
    requireUser: (req) => auth.requireUser(req),
    getOpenRouterKey: (id) => credentials.get(id),
    getUpload: (u, id) => uploads.get(u, id),
    getProject: (u, id) => getProject(pool, u, id),
    getRun: (u, id) => jobs.get(u, id),
  }
  const streamBus = new StreamBus({
    databaseUrl: cfg.databaseUrl,
    pool,
    logger: app.log,
  })
  const worker =
    options.startWorker === false
      ? undefined
      : new Worker(jobs, services, integration, cfg.quotas.parallel, app.log, streamBus)
  streamBus.setHandlers({
    onWake: () => worker?.wake(),
    onCancel: (runId) => worker?.cancel(runId),
  })
  let cleanup: NodeJS.Timeout | undefined
  let sweepPromise: Promise<void> | undefined
  let sweepCtrl: AbortController | undefined
  let draining = false
  let drained: Promise<void> | undefined
  const sweep = () => {
    if (sweepPromise || draining) return sweepPromise
    const ctrl = new AbortController()
    sweepCtrl = ctrl
    sweepPromise = (async () => {
      try {
        if (ctrl.signal.aborted) return
        await pool.query(
          'DELETE FROM idk_sessions WHERE ctid IN (SELECT ctid FROM idk_sessions WHERE expires_at<=now() LIMIT 1000)',
        )
        if (ctrl.signal.aborted) return
        await pool.query(
          'DELETE FROM idk_openrouter_authorizations WHERE ctid IN (SELECT ctid FROM idk_openrouter_authorizations WHERE expires_at<=now() LIMIT 1000)',
        )
        if (ctrl.signal.aborted) return
        await pool.query(
          'DELETE FROM idk_auth_attempts WHERE ctid IN (SELECT ctid FROM idk_auth_attempts WHERE expires_at<=now() LIMIT 1000)',
        )
        if (ctrl.signal.aborted) return
        await pool.query(
          "DELETE FROM idk_daily_jobs WHERE ctid IN (SELECT ctid FROM idk_daily_jobs WHERE day<(now() AT TIME ZONE 'UTC')::date-1 LIMIT 1000)",
        )
        if (ctrl.signal.aborted) return
        await pool.query(
          "DELETE FROM idk_cloud_usage WHERE ctid IN (SELECT ctid FROM idk_cloud_usage WHERE day<(now() AT TIME ZONE 'UTC')::date-1 LIMIT 1000)",
        )
        if (ctrl.signal.aborted) return
        await uploads.sweep(ctrl.signal)
      } catch (err) {
        if (!ctrl.signal.aborted) {
          app.log.error({ err: errorDetails(err) }, 'idk: expiry cleanup did not complete')
        }
      } finally {
        if (sweepCtrl === ctrl) sweepCtrl = undefined
        sweepPromise = undefined
      }
    })()
    return sweepPromise
  }
  // Ordered drain: fail readiness, abort background sweep immediately, stop the worker while
  // runner WebSockets are still open so in-flight jobs receive cancel frames, then close sockets.
  const drain = () => {
    draining = true
    drained ??= (async () => {
      clearInterval(cleanup)
      sweepCtrl?.abort()
      await worker?.stop()
      await integration.close?.()
      await sweepPromise?.catch(() => {})
    })()
    return drained
  }
  app.addHook('onClose', async () => {
    await drain()
    await streamBus.close()
    uploads.close()
    if (!options.pool) await pool.end()
  })
  try {
    await migrate(pool)
    if (
      cfg.mode === 'public' &&
      (!cfg.trustProxy ||
        (Array.isArray(cfg.trustProxy) && cfg.trustProxy.length === 1 && cfg.trustProxy[0] === '127.0.0.1'))
    ) {
      app.log.warn(
        { trustProxy: cfg.trustProxy },
        'idk: public mode with loopback-only or disabled IDK_TRUST_PROXY may aggregate Docker NAT clients under one IP',
      )
    }
    guard(app, cfg)
    app.setErrorHandler((err, req, reply) => {
      const safe = publicError(err)
      if (safe.code === 'INTERNAL_ERROR') {
        req.log.error(
          {
            err: errorDetails(err),
            method: req.method,
            route: req.routeOptions.url,
            reqId: req.id,
          },
          'idk: internal failure',
        )
      }
      if (safe.retryAfterSec !== undefined) {
        reply.header('Retry-After', String(safe.retryAfterSec))
      }
      reply.code(safe.statusCode).send({ error: safe.message, code: safe.code })
    })
    await app.register(compress, {
      global: true,
      threshold: 1024,
      encodings: ['br', 'gzip'],
      respectNoTransform: true,
    })
    await app.register(cookie)
    await app.register(multipart, { limits: { files: 1, fields: 0, parts: 2, fileSize: MAX_FILE_BYTES + 1 } })
    await app.register(websocket, {
      options: { maxPayload: 48 * 1024 * 1024, perMessageDeflate: false },
      preClose: async () => {
        await drain()
        for (const client of app.websocketServer.clients) {
          client.terminate()
        }
        await new Promise<void>((resolve) => app.websocketServer.close(() => resolve()))
      },
    })
    app.get('/api/health', async () => {
      await pool.query('SELECT 1')
      return { ok: true, release: RELEASE, protocol: VERSION }
    })
    app.get('/api/ready', async (_req, reply) => {
      if (draining) {
        return reply.code(503).send({ ok: false, error: 'draining' })
      }
      try {
        await pool.query('SELECT 1')
      } catch (err) {
        app.log.warn({ err: errorDetails(err) }, 'idk: readiness check failed')
        return reply.code(503).send({ ok: false, error: 'unavailable' })
      }
      return {
        ok: true,
        release: RELEASE,
        protocol: VERSION,
        streamBus: { listening: streamBus.isListening() },
        db: {
          total: pool.totalCount,
          idle: pool.idleCount,
          waiting: pool.waitingCount,
        },
      }
    })
    app.get('/api/metrics', async (req, reply) => {
      let authorized = false
      if (cfg.metricsToken) {
        const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
        const m = /^Bearer\s+(.+)$/i.exec(header.trim())
        if (m?.[1]) {
          const expected = createHash('sha256').update(cfg.metricsToken).digest()
          const actual = createHash('sha256').update(m[1]).digest()
          authorized = timingSafeEqual(expected, actual)
        }
      }
      if (!authorized && cfg.mode === 'self') {
        await auth.requireUser(req)
        authorized = true
      }
      if (!authorized) {
        return reply.code(401).send({ error: '인증이 필요합니다.', code: 'UNAUTHORIZED' })
      }
      const bus = streamBus.stats()
      const mem = process.memoryUsage()
      const counts = new Map<string, number>([
        ['queued', 0],
        ['running', 0],
        ['succeeded', 0],
        ['failed', 0],
        ['cancelled', 0],
      ])
      const rows = await pool.query<{ status: string; count: string }>(
        'SELECT status, count(*)::text AS count FROM idk_runs GROUP BY status',
      )
      for (const row of rows.rows) {
        if (counts.has(row.status)) counts.set(row.status, Number(row.count) || 0)
      }
      const lines = [
        '# HELP idk_up Whether the idk server process is running.',
        '# TYPE idk_up gauge',
        'idk_up 1',
        '# HELP idk_draining Whether the server is draining before shutdown.',
        '# TYPE idk_draining gauge',
        `idk_draining ${draining ? 1 : 0}`,
        '# HELP idk_db_pool_total Total connections in the PostgreSQL pool.',
        '# TYPE idk_db_pool_total gauge',
        `idk_db_pool_total ${pool.totalCount}`,
        '# HELP idk_db_pool_idle Idle connections in the PostgreSQL pool.',
        '# TYPE idk_db_pool_idle gauge',
        `idk_db_pool_idle ${pool.idleCount}`,
        '# HELP idk_db_pool_waiting Clients waiting for a PostgreSQL pool connection.',
        '# TYPE idk_db_pool_waiting gauge',
        `idk_db_pool_waiting ${pool.waitingCount}`,
        '# HELP idk_stream_bus_listening Whether PostgreSQL LISTEN is active on StreamBus.',
        '# TYPE idk_stream_bus_listening gauge',
        `idk_stream_bus_listening ${bus.listening ? 1 : 0}`,
        '# HELP idk_stream_bus_buffers Active in-memory run ring buffers.',
        '# TYPE idk_stream_bus_buffers gauge',
        `idk_stream_bus_buffers ${bus.activeBuffers}`,
        '# HELP idk_stream_bus_subscribers Active SSE subscribers on this server instance.',
        '# TYPE idk_stream_bus_subscribers gauge',
        `idk_stream_bus_subscribers ${bus.runSubscribers + bus.projectSubscribers}`,
        '# HELP idk_stream_bus_pending_notifies In-flight pg_notify queries.',
        '# TYPE idk_stream_bus_pending_notifies gauge',
        `idk_stream_bus_pending_notifies ${bus.pendingNotifies}`,
        '# HELP idk_runs_status_total Total runs by status in PostgreSQL.',
        '# TYPE idk_runs_status_total gauge',
        ...[...counts.entries()].map(([status, n]) => `idk_runs_status_total{status="${status}"} ${n}`),
        '# HELP idk_process_resident_memory_bytes Process RSS in bytes.',
        '# TYPE idk_process_resident_memory_bytes gauge',
        `idk_process_resident_memory_bytes ${mem.rss}`,
        '# HELP idk_process_uptime_seconds Process uptime in seconds.',
        '# TYPE idk_process_uptime_seconds gauge',
        `idk_process_uptime_seconds ${Math.floor(process.uptime())}`,
      ]
      return reply.type('text/plain; version=0.0.4; charset=utf-8').send(lines.join('\n') + '\n')
    })
    await auth.routes(app, streamBus)
    usageRoutes(app, services, cfg.quotas)
    credentials.routes(app, services, options.exchangeOpenRouter)
    uploads.routes(app, services)
    projectRoutes(app, services, cfg.quotas.historyBytes)
    hypothesisRoutes(app, services)
    interopRoutes(app, services)
    presetRoutes(app, services)
    runRoutes(app, services, jobs, worker, streamBus)
    await integration.register(app, services, streamBus)
    const web = cfg.webDir
    const serve = Boolean(web && existsSync(join(web, 'index.html')))
    if (web && serve) {
      await app.register(serveStatic, {
        root: web,
        cacheControl: false,
        preCompressed: true,
        allowedPath: (url) => !url.startsWith('/api/'),
      })
    }
    app.setNotFoundHandler((req, reply) => {
      if (
        serve &&
        req.method === 'GET' &&
        !req.url.startsWith('/api/') &&
        req.headers.accept?.includes('text/html')
      )
        return reply.sendFile('index.html')
      const err = notFound()
      return reply.code(err.statusCode).send({ error: err.message, code: err.code })
    })
    await app.ready()
    await streamBus.start()
    cleanup = setInterval(() => void sweep(), 300_000)
    cleanup.unref()
    worker?.start()
    return { app, services, jobs, streamBus }
  } catch (error) {
    await app.close().catch(() => {})
    throw error
  }
}
