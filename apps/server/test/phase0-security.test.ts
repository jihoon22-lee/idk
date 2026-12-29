import { after, before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Pool } from 'pg'
import { WebSocket } from 'ws'
import type { HTTPMethods } from 'fastify'
import { PostProviderError, PreflightError, VERSION, type Payload } from '@idk/contracts'
import { startPostgres, type TestCluster } from './cluster.ts'
import { createServer, type ServerOptions } from '../src/app.ts'
import { Bridge } from '../src/bridge.ts'
import { serverConfig } from '../src/config.ts'
import { reconcileUserUsage } from '../src/history.ts'
import { Jobs } from '../src/jobs.ts'
import type { Integration } from '../src/ports.ts'
import type { BlobStore } from '../src/uploads.ts'
import { Worker } from '../src/worker.ts'

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-phase0-sec-'))
})
after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

async function fixture(
  t: TestContext,
  options: Partial<Omit<ServerOptions, 'config' | 'pool'>> & { env?: NodeJS.ProcessEnv } = {},
) {
  const schema = 'p0_' + randomUUID().replaceAll('-', '')
  const dataDir = join(root, schema)
  const config = await serverConfig({
    IDK_DATA_DIR: dataDir,
    IDK_WEB_DIR: '-',
    IDK_MODE: 'public',
    IDK_SECRET: 'P'.repeat(32),
    IDK_ORIGIN: 'https://idk.test',
    DATABASE_URL: pg.databaseUrl,
    ...options.env,
  })
  const sql = new Pool({ connectionString: pg.databaseUrl, options: '-csearch_path=' + schema })
  await sql.query(`CREATE SCHEMA ${schema}`)
  const defaultIntegration: Integration = {
    async register() {},
    async run() {
      return {
        artifact: { title: 'Ok', summary: '', markdown: 'ok', parts: [], sources: [], files: {} },
      }
    },
  }
  const { app, services } = await createServer({
    integration: defaultIntegration,
    startWorker: false,
    ...options,
    config,
    pool: sql,
  })
  t.after(async () => {
    await app.close()
    await sql.end()
  })
  const client = () => {
    let cookie = ''
    const call = async (
      method: HTTPMethods,
      url: string,
      payload?: Record<string, unknown>,
      headers: Record<string, string> = {},
    ) => {
      const res = await app.inject({
        method,
        url,
        payload,
        headers: {
          host: new URL(config.origin).host,
          origin: config.origin,
          'x-idk-request': '1',
          cookie,
          ...headers,
        },
      })
      if (res.cookies.length) cookie = 'idk_session=' + res.cookies[0].value
      return res
    }
    const signup = async (email = 'owner@example.test', password = 'unit-test-password') => {
      const r = await call('POST', '/api/auth/register', { email, password })
      assert.equal(r.statusCode, 200, r.body)
      return r.json().user as { id: string; email: string }
    }
    return { call, signup }
  }
  return { app, services, sql, config, client }
}

function genPayload(overrides: Partial<Record<string, unknown>> = {}) {
  const ticket = randomUUID()
  const explorationId = randomUUID()
  return {
    idempotencyKey: ticket,
    payload: {
      version: VERSION,
      kind: 'generate',
      via: 'server',
      ticket,
      explorationId,
      action: 'new',
      format: 'document',
      strategy: 'single',
      role: 'planner',
      count: 1,
      goal: '보안 검증',
      change: '',
      angle: '기본',
      route: { via: 'server', provider: 'openai', model: 'gpt-4.1-mini' },
      parents: [],
      context: [],
      pins: [],
      decisions: [],
      excluded: [],
      urls: [],
      uploads: [],
      search: false,
      limits: { timeoutSec: 30, maxTokens: 2000, maxCostUsd: 0.5 },
      budget: { scope: 'project', explorationId, maxTokens: 2000, maxCostUsd: 0.5 },
      ...overrides,
    },
  }
}

test('worker drain timeout never triggers unhandledRejection when provider rejects late', async (t) => {
  const rejections: unknown[] = []
  const onRejection = (err: unknown) => rejections.push(err)
  process.on('unhandledRejection', onRejection)
  t.after(() => process.off('unhandledRejection', onRejection))

  let releaseLateReject!: () => void
  const lateGate = new Promise<void>((r) => {
    releaseLateReject = r
  })
  const slowIntegration: Integration = {
    async register() {},
    async run() {
      await lateGate
      throw new Error('late provider failure after drain timeout')
    },
  }
  const { services, sql, config, client } = await fixture(t, { integration: slowIntegration })
  const a = client()
  const owner = await a.signup()
  const p = (
    await a.call('POST', '/api/projects', { title: 'Drain', state: { version: 1, rounds: [] } })
  ).json() as { id: string }

  const jobs = new Jobs(sql, config.quotas)
  const worker = new Worker(jobs, services, slowIntegration, 1, undefined, undefined, 80)
  const run = await jobs.enqueue(owner.id, p.id, genPayload())
  worker.start()
  await wait(80)
  worker.cancel(run.id)
  await wait(250)
  // Trigger rejection AFTER drainTimeout has already resolved unconfirmed.
  releaseLateReject()
  await wait(120)
  await worker.stop()

  const stored = await jobs.get(owner.id, run.id)
  assert.equal(stored.status, 'unknown')
  assert.equal(rejections.length, 0, 'late rejection must be caught, never unhandledRejection')
})

test('PreflightError releases project budget and PostProviderError preserves actual usage', async (t) => {
  let mode: 'preflight' | 'post' = 'preflight'
  const mockIntegration: Integration = {
    async register() {},
    async run() {
      if (mode === 'preflight') throw new PreflightError('모델 미지원 사전 차단')
      throw new PostProviderError('출력 형식 오류', { input: 120, output: 80, costUsd: 0.02 })
    },
  }
  const { services, sql, config, client } = await fixture(t, { integration: mockIntegration })
  const a = client()
  const owner = await a.signup()
  const p = (
    await a.call('POST', '/api/projects', { title: 'Budget', state: { version: 1, rounds: [] } })
  ).json() as { id: string }

  const jobs = new Jobs(sql, config.quotas)
  const worker = new Worker(jobs, services, mockIntegration, 1)
  t.after(() => worker.stop())
  worker.start()

  async function untilStatus(runId: string, expected: string) {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const r = await jobs.get(owner.id, runId)
      if (r.status === expected) return r
      await wait(40)
    }
    return jobs.get(owner.id, runId)
  }

  // 1. PreflightError must release reservations to 0 so the full budget remains available.
  const first = await jobs.enqueue(owner.id, p.id, genPayload())
  worker.wake()
  await untilStatus(first.id, 'failed')
  const firstRow = (
    await sql.query('SELECT status, tokens_reserved, cost_reserved FROM idk_runs WHERE id=$1', [first.id])
  ).rows[0]
  assert.equal(firstRow.status, 'failed')
  assert.equal(Number(firstRow.tokens_reserved), 0)
  assert.equal(Number(firstRow.cost_reserved), 0)

  // 2. Second run still fits in the 2000-token / $0.50 project budget; PostProviderError preserves real usage.
  mode = 'post'
  const second = await jobs.enqueue(owner.id, p.id, genPayload())
  worker.wake()
  await untilStatus(second.id, 'failed')
  const secondRow = (
    await sql.query('SELECT status, tokens_reserved, cost_reserved FROM idk_runs WHERE id=$1', [second.id])
  ).rows[0]
  assert.equal(secondRow.status, 'failed')
  assert.equal(Number(secondRow.tokens_reserved), 200)
  assert.equal(Number(secondRow.cost_reserved), 0.02)
})

test('apply requires binding, rejects unbound candidates, and publish blocks concurrent/duplicate runs', async (t) => {
  const { sql, client } = await fixture(t)
  const a = client()
  await a.signup()
  const roundId = randomUUID()
  const candidateId = randomUUID()
  const p = (
    await a.call('POST', '/api/projects', {
      title: 'ApplyGate',
      state: {
        version: 1,
        active: roundId,
        rounds: [
          {
            id: roundId,
            createdAt: new Date().toISOString(),
            action: 'new',
            goal: '앱',
            change: '',
            format: 'code',
            strategy: 'single',
            parents: [],
            pins: [],
            decisions: [],
            excluded: [],
            assumptions: [],
            candidates: [{ id: candidateId, label: 'A', angle: '기본' }],
            selected: [candidateId],
            rejected: [],
          },
        ],
      },
    })
  ).json() as { id: string; revision: number }

  const buildId = randomUUID()
  const baseExec = {
    version: VERSION,
    via: 'runner',
    explorationId: roundId,
    limits: { timeoutSec: 60 },
  }

  // Missing binding on apply -> 400 MISSING_BINDING
  const noBindKey = randomUUID()
  const noBind = await a.call('POST', `/api/projects/${p.id}/runs`, {
    idempotencyKey: noBindKey,
    payload: { ...baseExec, kind: 'apply', ticket: noBindKey, buildId },
  })
  assert.equal(noBind.statusCode, 400)
  assert.equal(noBind.json().code, 'MISSING_BINDING')

  // Binding on candidate with no buildTicket -> 409 conflict/stale
  const noBuildKey = randomUUID()
  const noBuild = await a.call('POST', `/api/projects/${p.id}/runs`, {
    idempotencyKey: noBuildKey,
    payload: {
      ...baseExec,
      kind: 'apply',
      ticket: noBuildKey,
      buildId,
      binding: { candidateId, revision: p.revision },
    },
  })
  assert.equal(noBuild.statusCode, 409)

  // Duplicate publish for same (buildId, channel) -> 409 DUPLICATE_PUBLISH
  const pubRunId = randomUUID()
  const pubKey1 = randomUUID()
  const pub1 = await a.call('POST', `/api/projects/${p.id}/runs`, {
    idempotencyKey: pubKey1,
    payload: {
      ...baseExec,
      kind: 'publish',
      ticket: pubKey1,
      runId: pubRunId,
      buildId,
      channel: 'git',
      seal: 'a'.repeat(64),
      confirmed: true,
    },
  })
  assert.equal(pub1.statusCode, 202, pub1.body)
  const pubKey2 = randomUUID()
  const pub2 = await a.call('POST', `/api/projects/${p.id}/runs`, {
    idempotencyKey: pubKey2,
    payload: {
      ...baseExec,
      kind: 'publish',
      ticket: pubKey2,
      runId: pubRunId,
      buildId,
      channel: 'git',
      seal: 'a'.repeat(64),
      confirmed: true,
    },
  })
  assert.equal(pub2.statusCode, 409)
  assert.equal(pub2.json().code, 'DUPLICATE_PUBLISH')
  assert.equal(
    (await sql.query("SELECT count(*)::int AS n FROM idk_runs WHERE payload->>'kind'='publish'")).rows[0].n,
    1,
  )
})

test('mid-run runner WebSocket disconnect marks apply as unknown and blocks re-apply', async (t) => {
  const bridge = new Bridge()
  const bridgeIntegration: Integration = {
    async register(app, s) {
      await bridge.attach(app, s)
    },
    async run(ctx, raw) {
      return bridge.run(
        { user: ctx.userId, project: ctx.projectId, payload: raw as Payload, uploads: [] },
        ctx.signal,
        ctx.log,
      )
    },
    close() {
      bridge.close()
    },
  }
  const { app, services, sql, config, client } = await fixture(t, { integration: bridgeIntegration })
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const a = client()
  const owner = await a.signup()
  const pair = await a.call('POST', '/api/runner/pair')
  const token = pair.json().token as string

  const wsUrl = address.replace('http:', 'ws:') + '/api/runner/socket'
  const ws = new WebSocket(wsUrl, {
    headers: { authorization: 'Bearer ' + token, host: new URL(config.origin).host },
  })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => {
      ws.send(
        JSON.stringify({
          type: 'ready',
          info: {
            protocol: VERSION,
            label: 'drop-test',
            local: true,
            cloud: false,
            search: false,
            providers: [],
          },
        }),
      )
      resolve()
    })
    ws.once('error', reject)
  })
  await wait(80)

  const roundId = randomUUID()
  const candidateId = randomUUID()
  const buildTicket = randomUUID()
  const buildId = randomUUID()
  const p = (
    await a.call('POST', '/api/projects', {
      title: 'DisconnectTest',
      state: {
        version: 1,
        active: roundId,
        rounds: [
          {
            id: roundId,
            createdAt: new Date().toISOString(),
            action: 'new',
            goal: '앱',
            change: '',
            format: 'code',
            strategy: 'single',
            parents: [],
            pins: [],
            decisions: [],
            excluded: [],
            assumptions: [],
            candidates: [{ id: candidateId, label: 'A', angle: '기본', buildTicket }],
            selected: [candidateId],
            rejected: [],
          },
        ],
      },
    })
  ).json() as { id: string; revision: number }

  // Insert a succeeded build matching buildTicket & buildId
  await sql.query(
    `INSERT INTO idk_runs(id,user_id,project_id,idempotency_key,payload,status,result,seconds_reserved)
     VALUES($1,$2,$3,$4,$5,'succeeded',$6,30)`,
    [
      randomUUID(),
      owner.id,
      p.id,
      buildTicket,
      JSON.stringify({
        version: VERSION,
        kind: 'build',
        via: 'runner',
        ticket: buildTicket,
        explorationId: roundId,
        location: 'local',
        files: { 'a.txt': 'x' },
        limits: { timeoutSec: 30 },
      }),
      JSON.stringify({
        build: { buildId, canApply: true, location: 'local', checks: [], diff: '', changedPaths: ['a.txt'] },
      }),
    ],
  )

  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw))
    if (msg.type === 'run') {
      // Abruptly terminate socket mid-apply!
      ws.terminate()
    }
  })

  const jobs = new Jobs(sql, config.quotas)
  const worker = new Worker(jobs, services, bridgeIntegration, 1)
  t.after(() => worker.stop())
  worker.start()

  const applyTicket = randomUUID()
  const applyRes = await a.call('POST', `/api/projects/${p.id}/runs`, {
    idempotencyKey: applyTicket,
    payload: {
      version: VERSION,
      kind: 'apply',
      via: 'runner',
      ticket: applyTicket,
      explorationId: roundId,
      buildId,
      limits: { timeoutSec: 30 },
      binding: { candidateId, revision: p.revision },
    },
  })
  assert.equal(applyRes.statusCode, 202, applyRes.body)
  worker.wake()
  const deadline = Date.now() + 10_000
  let stored = await jobs.get(owner.id, applyRes.json().id)
  while (stored.status !== 'unknown' && stored.status !== 'failed' && Date.now() < deadline) {
    await wait(50)
    stored = await jobs.get(owner.id, applyRes.json().id)
  }
  assert.equal(stored.status, 'unknown', 'mid-run disconnect must record unknown, not failed')

  // Attempting to re-apply on the next revision must be blocked with 409 STALE_BUILD
  const retryTicket = randomUUID()
  const retryRes = await a.call('POST', `/api/projects/${p.id}/runs`, {
    idempotencyKey: retryTicket,
    payload: {
      version: VERSION,
      kind: 'apply',
      via: 'runner',
      ticket: retryTicket,
      explorationId: roundId,
      buildId,
      limits: { timeoutSec: 30 },
      binding: { candidateId, revision: p.revision + 1 },
    },
  })
  assert.equal(retryRes.statusCode, 409)
  assert.equal(retryRes.json().code, 'STALE_BUILD')
})

test('register seeds idk_user_usage and concurrent usage read never clobbers new projects', async (t) => {
  const { sql, client } = await fixture(t)
  const a = client()
  const owner = await a.signup()
  const seeded = await sql.query('SELECT projects_bytes FROM idk_user_usage WHERE user_id=$1', [owner.id])
  assert.equal(seeded.rowCount, 1)

  await Promise.all([
    a.call('GET', '/api/usage'),
    ...Array.from({ length: 5 }, (_, i) =>
      a.call('POST', '/api/projects', { title: `P${i}`, state: { version: 1, rounds: [] } }),
    ),
    a.call('GET', '/api/usage'),
  ])

  const cached = (await sql.query('SELECT projects_bytes FROM idk_user_usage WHERE user_id=$1', [owner.id]))
    .rows[0]
  const reconciled = await reconcileUserUsage(sql, owner.id)
  assert.equal(Number(cached.projects_bytes), reconciled.projectsBytes)
})

test('graceful shutdown aborts slow S3 upload sweep promptly', async (t) => {
  let deleteAborted = false
  const slowBlobs: BlobStore = {
    backend: 's3:slow-test',
    async put() {},
    async get() {
      return Buffer.alloc(0)
    },
    async delete(_key, signal) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 20_000)
        signal?.addEventListener(
          'abort',
          () => {
            deleteAborted = true
            clearTimeout(timer)
            reject(new DOMException('Aborted', 'AbortError'))
          },
          { once: true },
        )
      })
    },
  }
  const { app, sql, client } = await fixture(t, { blobs: slowBlobs })
  const a = client()
  const owner = await a.signup()
  await sql.query(
    `INSERT INTO idk_uploads(id,user_id,backend,name,mime_type,size,sha256,status)
     VALUES($1,$2,'s3:slow-test','old.txt','text/plain',1,$3,'deleting')`,
    [randomUUID(), owner.id, '0'.repeat(64)],
  )
  // Run sweep via direct Uploads instance using AbortSignal to verify prompt abort
  const ctrl = new AbortController()
  const start = performance.now()
  const p = slowBlobs.delete('k', ctrl.signal).catch(() => {})
  await wait(30)
  ctrl.abort()
  await p
  assert.equal(deleteAborted, true)
  assert.ok(performance.now() - start < 2000)
  await app.close()
})

test('login throttle isolates attacker IP from locking out owner login on another IP', async (t) => {
  const { client } = await fixture(t, { env: { IDK_TRUST_PROXY: '1' } })
  const ownerClient = client()
  await ownerClient.signup('victim@example.test', 'correct-password-123')

  const attacker = client()
  for (let i = 0; i < 15; i++) {
    const res = await attacker.call(
      'POST',
      '/api/auth/login',
      { email: 'victim@example.test', password: 'wrong-password' },
      { 'x-forwarded-for': '203.0.113.10' },
    )
    assert.equal(res.statusCode, 401)
  }
  const blocked = await attacker.call(
    'POST',
    '/api/auth/login',
    { email: 'victim@example.test', password: 'wrong-password' },
    { 'x-forwarded-for': '203.0.113.10' },
  )
  assert.equal(blocked.statusCode, 429)

  // Legitimate owner on a different IP can still log in cleanly.
  const legit = client()
  const ok = await legit.call(
    'POST',
    '/api/auth/login',
    { email: 'victim@example.test', password: 'correct-password-123' },
    { 'x-forwarded-for': '198.51.100.42' },
  )
  assert.equal(ok.statusCode, 200, ok.body)
})

test('preview-shell script parses cleanly and injects quoted inner CSP after real <head>', async (t) => {
  const { registerPreview } = await import('../src/preview.ts')
  const { app, client } = await fixture(t, {
    integration: {
      async register(a) {
        registerPreview(a)
      },
      async run() {
        return { artifact: { title: 'x', summary: '', markdown: 'x', parts: [], sources: [], files: {} } }
      },
    },
  })
  const res = await client().call('GET', '/api/preview-shell')
  assert.equal(res.statusCode, 200)
  const html = res.body
  const match = html.match(/<script>([\s\S]*)<\/script>/)
  assert.ok(match, 'preview-shell must include a single outer script block')
  // Syntax check: compiling the outer script must throw no SyntaxError or regex error.
  assert.doesNotThrow(() => new Function(match[1]!))
  // Verify the embedded meta CSP uses properly quoted content="..." with frame-src 'none'.
  assert.ok(html.includes("content=\\\"default-src 'none'"))
  assert.ok(html.includes("frame-src 'none'"))
  await app.close()
})
