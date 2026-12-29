import { RELEASE, VERSION } from '@idk/contracts'
import { usageRoutes } from './usage.ts'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import Fastify from 'fastify'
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
  let draining = false
  let drained: Promise<void> | undefined
  const sweep = () => {
    if (sweepPromise || draining) return sweepPromise
    sweepPromise = (async () => {
      try {
        await pool.query('DELETE FROM idk_sessions WHERE expires_at<=now()')
        await pool.query('DELETE FROM idk_openrouter_authorizations WHERE expires_at<=now()')
        await pool.query('DELETE FROM idk_auth_attempts WHERE expires_at<=now()')
        await pool.query("DELETE FROM idk_daily_jobs WHERE day<(now() AT TIME ZONE 'UTC')::date-1")
        await pool.query("DELETE FROM idk_cloud_usage WHERE day<(now() AT TIME ZONE 'UTC')::date-1")
        await uploads.sweep()
      } catch (err) {
        app.log.error({ err: errorDetails(err) }, 'idk: expiry cleanup did not complete')
      } finally {
        sweepPromise = undefined
      }
    })()
    return sweepPromise
  }
  // Ordered drain: fail readiness, finish any active sweep, stop the worker while runner
  // WebSockets are still open so in-flight jobs receive cancel frames, then close sockets.
  const drain = () => {
    draining = true
    drained ??= (async () => {
      clearInterval(cleanup)
      await sweepPromise
      await worker?.stop()
      await integration.close?.()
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
      return { ok: true, release: RELEASE, protocol: VERSION }
    })
    await auth.routes(app)
    usageRoutes(app, services, cfg.quotas)
    credentials.routes(app, services, options.exchangeOpenRouter)
    uploads.routes(app, services)
    projectRoutes(app, services, cfg.quotas.historyBytes)
    runRoutes(app, services, jobs, worker, streamBus)
    await integration.register(app, services)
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
    return { app, services }
  } catch (error) {
    await app.close().catch(() => {})
    throw error
  }
}
