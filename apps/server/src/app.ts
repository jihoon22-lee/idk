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
import { notFound, publicError } from './errors.ts'
import { guard } from './guard.ts'
import { Jobs } from './jobs.ts'
import { KeyStore } from './oauth.ts'
import type { Integration, Services } from './ports.ts'
import { getProject, projectRoutes } from './projects.ts'
import { runRoutes } from './run-routes.ts'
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

export async function createServer(options: ServerOptions) {
  const { config: cfg, integration } = options
  const pool =
    options.pool ??
    new Pool({
      connectionString: cfg.databaseUrl,
      max: Math.min(20, Math.max(6, cfg.quotas.parallel + 4)),
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 15_000,
      application_name: 'idk',
    })
  if (!options.pool) pool.on('error', () => console.error('idk: lost idle database connection'))
  const app = Fastify({
    logger: false,
    bodyLimit: MAX_FILE_BYTES,
    requestTimeout: 60_000,
    connectionTimeout: 0,
    trustProxy: cfg.trustProxy ?? false,
  })
  const jobs = new Jobs(pool, cfg.quotas)
  const auth = new Auth(pool, cfg)
  const uploads = new Uploads(pool, cfg, options.blobs)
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
  const worker =
    options.startWorker === false ? undefined : new Worker(jobs, services, integration, cfg.quotas.parallel)
  let cleanup: NodeJS.Timeout | undefined
  let sweeping = false
  const sweep = async () => {
    if (sweeping) return
    sweeping = true
    try {
      await pool.query('DELETE FROM idk_sessions WHERE expires_at<=now()')
      await pool.query('DELETE FROM idk_openrouter_authorizations WHERE expires_at<=now()')
      await pool.query('DELETE FROM idk_auth_attempts WHERE expires_at<=now()')
      await pool.query("DELETE FROM idk_daily_jobs WHERE day<(now() AT TIME ZONE 'UTC')::date-1")
      await pool.query("DELETE FROM idk_cloud_usage WHERE day<(now() AT TIME ZONE 'UTC')::date-1")
      await uploads.sweep()
    } catch {
      console.error('idk: expiry cleanup did not complete')
    } finally {
      sweeping = false
    }
  }
  app.addHook('onClose', async () => {
    clearInterval(cleanup)
    await worker?.stop()
    uploads.close()
    if (!options.pool) await pool.end()
  })
  try {
    await migrate(pool)
    guard(app, cfg)
    app.setErrorHandler((err, req, reply) => {
      const safe = publicError(err)
      if (safe.code === 'INTERNAL_ERROR')
        console.error('idk: internal failure', req.method, req.routeOptions.url, req.id)
      reply.code(safe.statusCode).send({ error: safe.message, code: safe.code })
    })
    await app.register(cookie)
    await app.register(multipart, { limits: { files: 1, fields: 0, parts: 2, fileSize: MAX_FILE_BYTES + 1 } })
    await app.register(websocket, { options: { maxPayload: 48 * 1024 * 1024, perMessageDeflate: false } })
    app.get('/api/health', async () => {
      await pool.query('SELECT 1')
      return { ok: true, release: RELEASE, protocol: VERSION }
    })
    await auth.routes(app)
    usageRoutes(app, services, cfg.quotas)
    credentials.routes(app, services, options.exchangeOpenRouter)
    uploads.routes(app, services)
    projectRoutes(app, services, cfg.quotas.historyBytes)
    runRoutes(app, services, jobs, worker)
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
    cleanup = setInterval(() => void sweep(), 300_000)
    cleanup.unref()
    worker?.start()
    return { app, services }
  } catch (error) {
    await app.close().catch(() => {})
    throw error
  }
}
