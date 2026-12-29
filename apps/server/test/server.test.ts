import { after, before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { request, createServer as httpServer, Agent } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { once } from 'node:events'
import { Pool } from 'pg'
import { WebSocket } from 'ws'
import type { HTTPMethods } from 'fastify'
import { jobSchema, RELEASE, VERSION, type Generation, type Payload } from '@idk/contracts'
import { startPostgres, type TestCluster } from './cluster.ts'
import { createServer, type ServerOptions } from '../src/app.ts'
import { Bridge } from '../src/bridge.ts'
import { serverConfig } from '../src/config.ts'
import { migrate } from '../src/database.ts'
import { rateLimitIp } from '../src/guard.ts'
import { Jobs } from '../src/jobs.ts'
import { reconcileUserUsage } from '../src/history.ts'
import { StreamBus } from '../src/stream-bus.ts'
import { s3Backend, Uploads } from '../src/uploads.ts'
import type { Run, Integration } from '../src/ports.ts'
import { logLine, Worker } from '../src/worker.ts'
import { verifiedOutcome } from '../src/result.ts'

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-test-storage-'))
})
after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true })
})

const generated = {
  artifact: { title: 'Ready', summary: '', markdown: 'ready', parts: [], sources: [], files: {} },
}
const integration: Integration = {
  async register() {},
  async run() {
    return generated
  },
}
function event() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
type FixtureOpts = Partial<Omit<ServerOptions, 'config' | 'pool'>> & {
  env?: NodeJS.ProcessEnv
  static?: boolean
}
async function fixture(t: TestContext, options: FixtureOpts = {}) {
  const schema = 'suite_' + randomUUID().replaceAll('-', '')
  const privateData = join(root, schema)
  const webDir = join(privateData, 'dist')
  if (options.static) {
    await mkdir(webDir, { recursive: true })
    await writeFile(join(webDir, 'index.html'), '<!doctype html><title>idk Fixture</title>')
  }
  const config = await serverConfig({
    IDK_DATA_DIR: privateData,
    IDK_WEB_DIR: options.static ? webDir : '-',
    IDK_MODE: 'public',
    IDK_SECRET: 'X'.repeat(32),
    IDK_ORIGIN: 'https://idk.test',
    DATABASE_URL: pg.databaseUrl,
    ...options.env,
  })
  const sql = new Pool({ connectionString: pg.databaseUrl, options: '-csearch_path=' + schema })
  await sql.query(`CREATE SCHEMA ${schema}`)
  const opts: ServerOptions = { integration, startWorker: false, ...options, config, pool: sql }
  const { app, services } = await createServer(opts)
  t.after(async () => {
    await app.close()
    await sql.end()
  })
  const origin = config.origin
  const client = (initial = '') => {
    let cookie = initial
    const call = async (
      method: HTTPMethods,
      url: string,
      payload?: Record<string, unknown> | string | Buffer,
      headers: Record<string, string> = {},
    ) => {
      const response = await app.inject({
        method,
        url,
        payload,
        headers: {
          host: new URL(origin).host,
          origin,
          'x-idk-request': '1',
          cookie,
          ...headers,
        },
      })
      if (response.cookies.length) cookie = 'idk_session=' + response.cookies[0].value
      return response
    }
    const signup = async (email = 'owner@example.test') => {
      const r = await call('POST', '/api/auth/register', { email, password: 'unit-test-password' })
      assert.equal(r.statusCode, 200, r.body)
      return r.json().user as { id: string; email: string }
    }
    const project = async () => {
      const r = await call('POST', '/api/projects', {
        title: '새로운 생각',
        state: { version: 1, rounds: [] },
      })
      assert.equal(r.statusCode, 201, r.body)
      return r.json() as { id: string; title: string; revision: number }
    }
    return { call, signup, project, cookie: () => cookie }
  }
  return { app, config, sql, client, opts, services }
}

function payload(changes: Partial<Generation> = {}): Generation {
  return {
    version: 1,
    ticket: randomUUID(),
    explorationId: 'exp-1',
    kind: 'generate',
    route: { provider: 'compatible', via: 'server', model: 'fake' },
    via: 'server',
    limits: { timeoutSec: 30, maxTokens: 600, maxCostUsd: 0.02 },
    goal: '주제',
    change: '',
    action: 'new',
    format: 'idea',
    strategy: 'varied',
    angle: '빠른 방식',
    role: 'planner',
    count: 3,
    pins: [],
    excluded: [],
    decisions: [],
    context: [],
    uploads: [],
    parents: [],
    urls: [],
    search: false,
    ...changes,
  }
}
const job = (changes: Partial<Generation> = {}) => ({
  payload: payload(changes),
  idempotencyKey: randomUUID(),
})
async function untilRun(
  svc: Awaited<ReturnType<typeof fixture>>['services'],
  user: string,
  id: string,
  status: Run['status'],
) {
  const deadline = Date.now() + 20_000
  let current = await svc.getRun(user, id)
  while (current.status !== status && Date.now() < deadline) {
    await wait(60)
    current = await svc.getRun(user, id)
  }
  assert.equal(current.status, status, JSON.stringify(current))
  return current
}

function upload(content: string, filename = 'notes.md', mime = 'text/markdown') {
  return {
    body: Buffer.from(
      `--form\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n${content}\r\n--form--\r\n`,
    ),
    headers: { 'content-type': 'multipart/form-data; boundary=form' },
  }
}

test('safe configuration and stable first-use key', async () => {
  await assert.rejects(serverConfig({ IDK_MODE: 'public' }), /HTTPS/)
  await assert.rejects(
    serverConfig({ IDK_MODE: 'public', IDK_ORIGIN: 'https://app.test', IDK_SECRET: 'bad' }),
    /IDK_SECRET/,
  )
  await assert.rejects(serverConfig({ IDK_ORIGIN: 'https://user@idk.test' }), /IDK_ORIGIN/)
  const env = { IDK_DATA_DIR: join(root, 'key') }
  const [a, b] = await Promise.all([serverConfig(env), serverConfig(env)])
  assert.equal(a.secret.length, 32)
  assert.deepEqual(a.secret, b.secret)
  assert.deepEqual(await readFile(join(env.IDK_DATA_DIR, 'master.key')), a.secret)
})

test('future or incomplete migrations are never overwritten', async (t) => {
  const { sql } = await fixture(t)
  await sql.query('INSERT INTO idk_schema_versions(version) VALUES (999)')
  await assert.rejects(migrate(sql), /Unsupported/)
  assert.equal((await sql.query('SELECT max(version) AS v FROM idk_schema_versions')).rows[0].v, 999)
})

test('self-host bootstraps one administrator and rotates revocable HTTP-only sessions', async (t) => {
  const { client, config, sql } = await fixture(t, {
    env: { IDK_MODE: 'self', IDK_ORIGIN: 'http://localhost:4310' },
  })
  const { call, cookie } = client()
  assert.equal((await call('GET', '/api/session')).json().canRegister, true)
  assert.equal((await call('GET', '/api/projects')).statusCode, 401)
  const data = { email: 'One@Example.test', password: 'a-private-password' }
  assert.equal((await call('POST', '/api/auth/register', data, { 'x-idk-request': '' })).statusCode, 403)
  assert.equal(
    (await call('POST', '/api/auth/register', data, { origin: 'https://unexpected.test' })).statusCode,
    403,
  )
  assert.equal((await call('POST', '/api/auth/register', data, { host: 'unexpected.test' })).statusCode, 403)
  const created = await call('POST', '/api/auth/register', data)
  assert.equal(created.statusCode, 200)
  assert.equal(created.json().user.email, 'one@example.test')
  assert.equal(created.json().canRegister, false)
  assert.equal(created.cookies[0].httpOnly, true)
  assert.equal(created.cookies[0].sameSite, 'Lax')
  assert.notEqual(
    (await sql.query('SELECT password_hash FROM idk_users')).rows[0].password_hash,
    data.password,
  )
  assert.equal(
    (await call('POST', '/api/auth/register', { ...data, email: 'two@example.test' })).statusCode,
    403,
  )
  const oldCookie = cookie()
  const other = client(oldCookie)
  assert.equal((await call('POST', '/api/auth/logout')).statusCode, 204)
  assert.equal((await other.call('GET', '/api/projects')).statusCode, 401)
  assert.equal(
    (await call('POST', '/api/auth/login', { ...data, password: 'wrong-secret-string' })).statusCode,
    401,
  )
  const logged = await call('POST', '/api/auth/login', data, { origin: 'http://localhost:5173' })
  assert.equal(logged.statusCode, 200)
  assert.notEqual(cookie(), oldCookie)
  assert.equal(config.mode, 'self')
  assert.equal((await call('GET', '/api/projects')).statusCode, 200)
  await sql.query("UPDATE idk_sessions SET expires_at=now()-interval '1 second'")
  assert.equal((await call('GET', '/api/projects')).statusCode, 401)
})

test('public accounts, project snapshots, conflict handling and user-approved preferences stay isolated', async (t) => {
  const { client, services } = await fixture(t)
  const a = client(),
    b = client()
  const owner = await a.signup(),
    other = await b.signup('two@example.test')
  const p = await a.project()
  const path = '/api/projects/' + p.id
  assert.equal(p.revision, 1)
  const updates = await Promise.all(
    [0, 1].map((index) => a.call('PUT', path, { title: 'edited', revision: 1, state: { index } })),
  )
  assert.deepEqual(updates.map((r) => r.statusCode).sort(), [200, 409])
  const mine = await services.getProject(owner.id, p.id)
  assert.equal(mine.revision, 2)
  assert.deepEqual(mine.state, updates.find((r) => r.statusCode === 200)!.json().state)
  assert.equal((await a.call('GET', '/api/projects')).json().projects[0].state, undefined)
  assert.deepEqual((await b.call('GET', '/api/projects')).json(), { projects: [] })
  assert.equal((await b.call('GET', path)).statusCode, 404)
  assert.equal((await b.call('PUT', path, { title: 'bad', state: {}, revision: 2 })).statusCode, 404)
  assert.equal((await b.call('DELETE', path)).statusCode, 404)
  await assert.rejects(services.getProject(other.id, p.id))
  assert.deepEqual((await a.call('PUT', '/api/preferences', { items: [' concise ', 'concise'] })).json(), {
    items: ['concise'],
  })
  assert.deepEqual((await b.call('GET', '/api/preferences')).json(), { items: [] })
  assert.equal((await a.call('DELETE', path)).statusCode, 409)
  const deleted = await a.call('PATCH', path + '/filing', { bucket: 'trash', revision: 2 })
  assert.equal(deleted.statusCode, 200)
  assert.equal((await a.call('DELETE', path, { revision: deleted.json().revision })).statusCode, 204)
  assert.equal((await a.call('GET', path)).statusCode, 404)
})

test('OAuth state is single-use, scoped to one session and encrypted in storage', async (t) => {
  const token = 'fixture-provider-key-' + randomUUID()
  let exchanges = 0
  const { client, services, sql } = await fixture(t, {
    exchangeOpenRouter: async ({ verifier, expectedState, state, code }) => {
      exchanges++
      assert.equal(state, expectedState)
      assert.equal(verifier.length, 43)
      assert.equal(code, 'sample')
      return token
    },
  })
  const { call, signup } = client()
  const owner = await signup()
  const start = await call('POST', '/api/oauth/openrouter')
  const url = new URL(start.json().url)
  assert.equal(url.origin, 'https://openrouter.ai')
  assert.equal(url.searchParams.get('callback_url'), 'https://idk.test/api/oauth/openrouter/callback')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  const state = url.searchParams.get('state')
  const path = `/api/oauth/openrouter/callback?code=sample&state=${state}`
  assert.equal((await client().call('GET', path)).headers.location, '/?openrouter=failed')
  const second = client()
  await second.signup('other@example.test')
  assert.equal((await second.call('GET', path)).headers.location, '/?openrouter=failed')
  assert.equal((await call('GET', path + 'invalid')).headers.location, '/?openrouter=failed')
  assert.equal((await call('GET', path)).headers.location, '/?openrouter=connected')
  assert.equal((await call('GET', path)).headers.location, '/?openrouter=failed')
  assert.equal(exchanges, 1)
  const session = await call('GET', '/api/session')
  assert.equal(session.json().openrouter, true)
  assert.equal(session.body.includes(token), false)
  const stored = await sql.query('SELECT encrypted FROM idk_openrouter_keys')
  assert.equal(stored.rows[0].encrypted.includes(token), false)
  assert.equal(await services.getOpenRouterKey(owner.id), token)
  assert.equal((await call('DELETE', '/api/oauth/openrouter')).statusCode, 204)
  assert.equal(await services.getOpenRouterKey(owner.id), undefined)
  const fresh = new URL((await call('POST', '/api/oauth/openrouter')).json().url)
  await sql.query("UPDATE idk_sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1", [owner.id])
  const expired = '/api/oauth/openrouter/callback?code=sample&state=' + fresh.searchParams.get('state')
  assert.equal((await call('GET', expired)).headers.location, '/?openrouter=failed')
  assert.equal(exchanges, 1)
})

test('file ownership, quota, download disposition, digest failures and deletion', async (t) => {
  const { client, config, services } = await fixture(t, { env: { IDK_STORAGE_MB: '1' } })
  const a = client(),
    b = client()
  const owner = await a.signup()
  const other = await b.signup('reader@example.test')
  const data = upload('sample content', '../../notes.html', 'text/html')
  const sent = await a.call('POST', '/api/uploads', data.body, data.headers)
  assert.equal(sent.statusCode, 201, sent.body)
  const { id, name } = sent.json()
  assert.equal(name, 'notes.html')
  const path = '/api/uploads/' + id
  assert.equal((await b.call('GET', path)).statusCode, 404)
  await assert.rejects(services.getUpload(other.id, id))
  const result = await a.call('GET', path)
  assert.equal(result.statusCode, 200)
  assert.match(result.headers['content-disposition'] as string, /^attachment;/)
  assert.match(result.headers['content-security-policy'] as string, /sandbox/)
  assert.equal(result.body, 'sample content')
  assert.equal((await services.getUpload(owner.id, id)).name, 'notes.html')
  assert.equal((await a.call('GET', '/api/uploads')).json().uploads.length, 1)
  const large = upload('.'.repeat(1024 * 1024))
  assert.equal((await a.call('POST', '/api/uploads', large.body, large.headers)).statusCode, 429)
  await writeFile(join(config.dataDir, 'blobs', 'idk', 'uploads', owner.id, id), 'sample Content')
  assert.equal((await a.call('GET', path)).statusCode, 503)
  assert.equal((await b.call('DELETE', path)).statusCode, 404)
  assert.equal((await a.call('DELETE', path)).statusCode, 204)
  assert.equal((await a.call('GET', path)).statusCode, 404)
  assert.equal((await a.call('GET', '/api/uploads')).json().uploads.length, 0)
})

test('failed object writes do not publish broken metadata, a later sweep can finish cleanup', async (t) => {
  let failDelete = true
  const { client, sql, config } = await fixture(t)
  const owner = await client().signup()
  const blobs = new Uploads(sql, config, {
    backend: 'test-failure',
    async put() {
      throw new Error('simulated storage error')
    },
    async get() {
      throw new Error()
    },
    async delete() {
      if (failDelete) throw new Error()
    },
  })
  await assert.rejects(blobs.save(owner.id, 'text.txt', 'text/plain', Buffer.from('x')), /저장소/)
  assert.equal((await sql.query('SELECT status FROM idk_uploads')).rows[0].status, 'deleting')
  failDelete = false
  await blobs.sweep()
  assert.equal((await sql.query('SELECT * FROM idk_uploads')).rowCount, 0)
})

test('S3-compatible object transport round-trips private content at a dedicated local fixture', async (t) => {
  const data = new Map<string, Buffer>()
  const local = httpServer(async (req, res) => {
    const url = new URL(req.url!, 'http://service.test')
    if (!url.pathname.startsWith('/testbucket/idk/uploads/')) {
      res.writeHead(404).end()
      return
    }
    if (req.method === 'PUT') {
      const parts: Buffer[] = []
      for await (const part of req) parts.push(Buffer.from(part))
      data.set(url.pathname, Buffer.concat(parts))
      res.writeHead(200, { ETag: '"fixture"' }).end()
    } else if (req.method === 'GET' && data.has(url.pathname)) {
      const block = data.get(url.pathname)!
      res.writeHead(200, { 'Content-Length': block.length }).end(block)
    } else if (req.method === 'DELETE') {
      data.delete(url.pathname)
      res.writeHead(204).end()
    } else res.writeHead(404).end()
  })
  local.listen(0, '127.0.0.1')
  await once(local, 'listening')
  t.after(() => {
    local.closeAllConnections()
    local.close()
  })
  const bind = local.address()
  assert.ok(bind && typeof bind !== 'string')
  const backend = s3Backend(
    { endpoint: `http://127.0.0.1:${bind.port}`, region: 'us-west-2', bucket: 'testbucket' },
    { accessKeyId: 'test-key', secretAccessKey: 'test-secret' },
  )
  const { client } = await fixture(t, { blobs: backend })
  const { call, signup } = client()
  await signup()
  const sample = upload('stored test bytes')
  const saved = await call('POST', '/api/uploads', sample.body, sample.headers)
  assert.equal(saved.statusCode, 201, saved.body)
  const path = '/api/uploads/' + saved.json().id
  assert.equal((await call('GET', path)).body, 'stored test bytes')
  assert.equal((await call('DELETE', path)).statusCode, 204)
  assert.equal(data.size, 0)
})

test('atomic reservations protect parallel runs and account-scoped job access', async (t) => {
  const { client, sql, config } = await fixture(t)
  const a = client(),
    b = client()
  const owner = await a.signup()
  await b.signup('other@example.test')
  const p = await a.project()
  const path = `/api/projects/${p.id}/runs`
  const budget = {
    scope: 'exploration' as const,
    explorationId: 'exp-1',
    maxTokens: 1000,
    maxCostUsd: 0.05,
    maxSeconds: 70,
  }
  const input = job({ budget })
  const duplicate = await Promise.all([a.call('POST', path, input), a.call('POST', path, input)])
  const id = (duplicate[0].json() as Run).id
  assert.equal(duplicate[0].statusCode, 202, duplicate[0].body)
  assert.equal(duplicate[1].json().id, id)
  assert.equal((await a.call('POST', path, { ...input, idempotencyKey: randomUUID() })).json().id, id)
  const conflictingTicket = { payload: { ...input.payload, goal: 'changed' }, idempotencyKey: randomUUID() }
  assert.equal((await a.call('POST', path, conflictingTicket)).statusCode, 409)
  assert.equal((await a.call('POST', path, { ...input, payload: payload({ budget }) })).statusCode, 409)
  assert.equal((await a.call('POST', path, job({ budget }))).statusCode, 429)
  assert.equal(
    (await a.call('POST', path, job({ budget, limits: { timeoutSec: 30, maxTokens: 256 } }))).statusCode,
    422,
  )
  assert.equal((await a.call('POST', path, job({ budget, explorationId: 'other' }))).statusCode, 422)
  assert.equal((await b.call('GET', path)).statusCode, 404)
  assert.equal((await b.call('GET', '/api/runs/' + id)).statusCode, 404)
  assert.equal((await b.call('POST', path, job())).statusCode, 404)
  assert.equal((await b.call('POST', `/api/runs/${id}/cancel`)).statusCode, 404)
  assert.equal((await b.call('GET', `/api/runs/${id}/events`)).statusCode, 404)
  assert.equal((await a.call('DELETE', '/api/projects/' + p.id)).statusCode, 409)
  const jobs = new Jobs(sql, config.quotas)
  const first = await jobs.claim()
  assert.equal(first?.id, id)
  assert.equal(first?.userId, owner.id)
  assert.equal(await jobs.claim(), undefined)
  assert.equal(
    await jobs.finish(first!, {
      status: 'succeeded',
      logs: [],
      usage: { input: 15, output: 85, costUsd: 0.005 },
    }),
    true,
  )
  const same = await a.call('POST', path, input)
  assert.equal(same.json().id, id)
  assert.equal(same.json().status, 'succeeded')
  // One job fits now that measured usage replaced the 600-token reservation.
  const simultaneous = await Promise.all([
    a.call('POST', path, job({ budget })),
    a.call('POST', path, job({ budget })),
  ])
  assert.deepEqual(simultaneous.map((r) => r.statusCode).sort(), [202, 429])
  const secondId = simultaneous.find((r) => r.statusCode === 202)!.json().id
  const cancelled = await a.call('POST', `/api/runs/${secondId}/cancel`)
  assert.equal(cancelled.json().status, 'cancelled')
  assert.equal((await a.call('POST', path, job({ budget }))).statusCode, 202)
  assert.equal(
    (
      await a.call(
        'POST',
        path,
        job({ budget: { ...budget, scope: 'project', maxTokens: 3000, maxSeconds: 31 } }),
      )
    ).statusCode,
    429,
  )
  assert.equal(
    (
      await a.call(
        'POST',
        path,
        job({ budget: { ...budget, scope: 'project', maxTokens: 3000, maxCostUsd: 0.04 } }),
      )
    ).statusCode,
    429,
  )
  assert.equal(
    (await a.call('POST', path, job({ budget: { ...budget, explorationId: 'exp2' }, explorationId: 'exp2' })))
      .statusCode,
    202,
  )
  const list = (await a.call('GET', path + '?limit=2')).json()
  assert.equal(list.runs.length, 2)
  assert.ok(list.nextCursor)
  const rest = (await a.call('GET', path + '?cursor=' + list.nextCursor)).json()
  assert.equal(rest.runs.length, 2)
  assert.equal(new Set(list.runs.concat(rest.runs).map((r: Run) => r.id)).size, 4)
})

test('expired claims are never replayed or overwritten by a late completion', async (t) => {
  const { sql, config, client } = await fixture(t)
  const a = client()
  const user = await a.signup()
  const p = await a.project()
  const jobs = new Jobs(sql, { ...config.quotas, perUserParallel: 1 })
  const first = await jobs.enqueue(user.id, p.id, job())
  const second = await jobs.enqueue(user.id, p.id, job())
  const lease = await jobs.claim()
  assert.equal(lease?.id, first.id)
  assert.equal(await jobs.claim(), undefined)
  await sql.query("UPDATE idk_runs SET lease_until=clock_timestamp()-interval '1 min' WHERE id=$1", [
    first.id,
  ])
  assert.equal(await jobs.heartbeat(lease!), 'lost')
  assert.equal((await jobs.claim())?.id, second.id)
  assert.equal(await jobs.finish(lease!, { status: 'succeeded', logs: [] }), false)
  assert.equal((await jobs.get(user.id, first.id)).status, 'unknown')
  assert.equal(await jobs.claim(), undefined)
})

test('per-user limits cover backlog and daily work even across deleted projects', async (t) => {
  const { client } = await fixture(t, { env: { IDK_PENDING_RUNS: '1', IDK_RUNS_PER_DAY: '1' } })
  const a = client()
  await a.signup()
  const p = await a.project()
  const path = '/api/projects/' + p.id + '/runs'
  const start = await a.call('POST', path, job())
  assert.equal(start.statusCode, 202)
  assert.equal((await a.call('POST', path, job())).statusCode, 429)
  await a.call('POST', '/api/runs/' + start.json().id + '/cancel')
  const deleted = await a.call('PATCH', '/api/projects/' + p.id + '/filing', {
    bucket: 'trash',
    revision: p.revision,
  })
  assert.equal(deleted.statusCode, 200)
  assert.equal(
    (await a.call('DELETE', '/api/projects/' + p.id, { revision: deleted.json().revision })).statusCode,
    204,
  )
  const next = await a.project()
  assert.equal((await a.call('POST', '/api/projects/' + next.id + '/runs', job())).statusCode, 429)
})

test('a cancelled job waits for the runner, releases capacity and emits a final SSE snapshot', async (t) => {
  let calls = 0
  const entered = event()
  const ack = event()
  const { app, client, services } = await fixture(t, {
    startWorker: true,
    integration: {
      async register() {},
      async run(ctx) {
        calls++
        ctx.log('Authorization: Bearer hidden')
        entered.resolve()
        if (!ctx.signal.aborted) await once(ctx.signal, 'abort')
        await ack.promise
        ctx.signal.throwIfAborted()
        return { valid: false }
      },
    },
  })
  const a = client()
  const owner = await a.signup()
  const project = await a.project()
  const request = job()
  const path = `/api/projects/${project.id}/runs`
  const run = await a.call('POST', path, request)
  const id = run.json().id
  await entered.promise
  const cancel = await a.call('POST', `/api/runs/${id}/cancel`)
  assert.equal(cancel.json().status, 'running')
  assert.equal(cancel.json().cancelRequested, true)
  assert.equal((await services.getRun(owner.id, id)).status, 'running')
  ack.resolve()
  await untilRun(services, owner.id, id, 'cancelled')
  const sse = await a.call('GET', `/api/runs/${id}/events`)
  assert.equal(sse.statusCode, 200)
  assert.match(sse.headers['content-type'] as string, /text\/event-stream/)
  assert.equal(JSON.parse(sse.body.slice('data: '.length)).status, 'cancelled')
  assert.equal(sse.body.includes('hidden'), false)
  assert.equal((await a.call('POST', path, request)).json().id, id)
  assert.equal(calls, 1)
  assert.ok(app)
})

test('live SSE disconnect never cancels or duplicates running work', async (t) => {
  const go = event()
  let calls = 0
  const { app, client, services } = await fixture(t, {
    startWorker: true,
    integration: {
      async register() {},
      async run(ctx) {
        calls++
        await go.promise
        ctx.signal.throwIfAborted()
        return generated
      },
    },
  })
  const a = client()
  const owner = await a.signup()
  const p = await a.project()
  const id = (await a.call('POST', `/api/projects/${p.id}/runs`, job({ goal: 'SECRET_GOAL' }))).json().id
  await untilRun(services, owner.id, id, 'running')
  const progress = await a.call('GET', `/api/runs/${id}?view=progress`)
  assert.equal(progress.json().progress, true)
  assert.equal(progress.json().payload, undefined)
  assert.equal(progress.json().status, 'running')
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve, reject) => {
    const stream = request(
      url + `/api/runs/${id}/events?view=progress`,
      {
        headers: { host: 'idk.test', cookie: a.cookie(), origin: 'https://idk.test' },
      },
      (response) => {
        response.once('data', (chunk) => {
          try {
            assert.match(chunk.toString(), /"status":"running"/)
            assert.doesNotMatch(chunk.toString(), /SECRET_GOAL|payload/)
            assert.match(chunk.toString(), /"progress":true/)
            response.destroy()
            resolve()
          } catch (e) {
            reject(e)
          }
        })
      },
    )
    stream.on('error', reject)
    stream.end()
  })
  go.resolve()
  assert.deepEqual((await untilRun(services, owner.id, id, 'succeeded')).result, generated)
  const reconnect = await a.call('GET', `/api/runs/${id}/events?view=progress`)
  assert.match(reconnect.body, /ready/)
  const restored = JSON.parse(reconnect.body.slice('data: '.length))
  assert.equal(restored.payload.goal, 'SECRET_GOAL')
  assert.deepEqual(restored.result, generated)
  assert.equal(calls, 1)
})

test('failure of one candidate retains sibling results and completed check evidence', async (t) => {
  const { services, client } = await fixture(t, {
    startWorker: true,
    integration: {
      async register() {},
      async run(_ctx, job) {
        const status = (job.files as Record<string, string>)['input.txt']
        if (status === 'reject') throw new Error('Authorization: Bearer secret-value')
        if (status === 'malformed') return { success: true }
        const checks = [
          { name: 'browser', status },
          { name: 'cleanup', status: 'passed' },
        ]
        return {
          build: {
            buildId: randomUUID(),
            location: 'local',
            diff: '',
            changedPaths: [],
            canApply: true,
            checks,
            error: status === 'unknown' ? 'unconfirmed' : undefined,
          },
        }
      },
    },
  })
  const a = client()
  const owner = await a.signup()
  const p = await a.project()
  const statuses = ['succeeded', 'failed', 'unknown', 'failed', 'unknown', 'failed'] as const
  await Promise.all(
    ['passed', 'failed', 'unknown', 'reject', 'skipped', 'malformed'].map(async (goal, i) => {
      const r = await a.call('POST', `/api/projects/${p.id}/runs`, {
        idempotencyKey: randomUUID(),
        payload: {
          kind: 'build',
          ticket: randomUUID(),
          version: 1,
          explorationId: 'x',
          via: 'runner',
          location: 'local',
          limits: { timeoutSec: 30 },
          files: { 'input.txt': goal },
          cloudConsent: false,
        },
      })
      const result = await untilRun(services, owner.id, r.json().id, statuses[i])
      if (goal === 'reject') assert.equal(result.error?.includes('secret-value'), false)
      else if (goal === 'malformed') assert.equal(result.result, undefined)
      else {
        const { build } = result.result as { build: { checks: { status: string }[]; canApply: boolean } }
        assert.equal(build.checks[0].status, goal)
        assert.equal(build.canApply, goal === 'passed')
      }
    }),
  )
  assert.equal(logLine('token: abc; Authorization: Bearer redacted').includes('Bearer'), false)
  assert.equal(logLine('prompt: private-input').includes('private-input'), false)
  assert.equal(logLine('IDK_RUNNER_TOKEN=private-value').includes('private-value'), false)
})

test('SPA routes, isolated preview, JSON 404 and WebSocket origin checks', async (t) => {
  const { client, app } = await fixture(t, {
    static: true,
    integration: {
      async register(app) {
        app.get('/api/test-ws', { websocket: true }, (ws) => {
          ws.on('message', () => ws.send('ack'))
        })
        app.get('/api/preview-shell', async (_req, reply) =>
          reply
            .header('Content-Security-Policy', 'sandbox allow-scripts')
            .type('text/html')
            .send('<p>Preview</p>'),
        )
      },
      async run() {
        return null
      },
    },
  })
  const a = client()
  const spa = await a.call('GET', '/p/a', undefined, { accept: 'text/html' })
  assert.match(spa.body, /idk Fixture/)
  assert.match(spa.headers['content-security-policy'] as string, /frame-ancestors 'none'/)
  assert.match(spa.headers['content-security-policy'] as string, /worker-src 'self' blob:/)
  const shell = await a.call('GET', '/api/preview-shell')
  assert.equal(shell.headers['x-frame-options'], undefined)
  assert.equal(shell.headers['content-security-policy'], 'sandbox allow-scripts')
  const missing = await a.call('GET', '/api/unknown', undefined, { accept: 'text/html' })
  assert.equal(missing.statusCode, 404)
  assert.equal(missing.json().code, 'NOT_FOUND')
  await assert.rejects(
    app.injectWS('/api/test-ws', { headers: { host: 'idk.test', origin: 'https://other.test' } }),
  )
  const ws = await app.injectWS('/api/test-ws', { headers: { host: 'idk.test' } })
  const reply = once(ws, 'message')
  ws.send('ok')
  assert.equal(String((await reply)[0]), 'ack')
  for (const client of app.websocketServer.clients) client.terminate()
  ws.terminate()
})

test('operator cloud allowance is shared, answer retries are idempotent and local jobs still queue', async (t) => {
  const { client, sql } = await fixture(t, {
    env: { IDK_CLOUD_SECONDS_PER_DAY: '120', IDK_EXECUTION_TIMEOUT_MS: '120000' },
  })
  const a = client(),
    b = client()
  await a.signup()
  await b.signup('cloud-peer@example.test')
  const [pa, pb] = await Promise.all([a.project(), b.project()])
  const url = (p: { id: string }) => `/api/projects/${p.id}/runs`
  function build(cloudConsent: boolean, location: 'cloud' | 'local' = 'cloud') {
    return {
      payload: {
        kind: 'build',
        ticket: randomUUID(),
        version: 1,
        explorationId: 'x',
        via: 'server',
        location,
        limits: { timeoutSec: 20 },
        files: { 'README.md': 'test' },
        cloudConsent,
      },
      idempotencyKey: randomUUID(),
    }
  }
  assert.equal((await a.call('POST', url(pa), build(false))).statusCode, 422)
  const first = build(true)
  assert.equal((await a.call('POST', url(pa), first)).statusCode, 202)
  assert.equal((await a.call('POST', url(pa), first)).statusCode, 202)
  assert.equal((await b.call('POST', url(pb), build(true))).statusCode, 429)
  assert.equal((await b.call('POST', url(pb), job())).statusCode, 202)
  assert.equal(
    Number((await sql.query('SELECT seconds_reserved FROM idk_cloud_usage')).rows[0].seconds_reserved),
    120,
  )
})

test('server restart preserves credentials, runs pending jobs once, safely retains results', async (t) => {
  const { client, services, app, opts } = await fixture(t)
  const a = client()
  const user = await a.signup()
  const p = await a.project()
  const first = await a.call('POST', `/api/projects/${p.id}/runs`, job())
  const id = first.json().id
  assert.equal((await services.getRun(user.id, id)).status, 'queued')
  const adminCookie = a.cookie()
  await app.close()
  let calls = 0
  const replacement = await createServer({
    ...opts,
    startWorker: true,
    integration: {
      async register() {},
      async run() {
        calls++
        return generated
      },
    },
  })
  try {
    const run = await untilRun(replacement.services, user.id, id, 'succeeded')
    assert.equal(calls, 1)
    assert.deepEqual(run.result, generated)
    const r = await replacement.app.inject({
      method: 'GET',
      url: '/api/projects/' + p.id,
      headers: { cookie: adminCookie, host: 'idk.test' },
    })
    assert.equal(r.statusCode, 200)
    assert.equal(r.json().id, p.id)
  } finally {
    await replacement.app.close()
  }
})

test('history limits prevent new writes but preserve saved state and allow explicit removal', async (t) => {
  const { client } = await fixture(t, { env: { IDK_HISTORY_MB: '1' } })
  const a = client()
  await a.signup()
  const p = await a.project()
  const path = '/api/projects/' + p.id
  const giant = { title: 'Too large', state: { message: 'x'.repeat(1024 * 1024 + 20) }, revision: p.revision }
  const result = await a.call('PUT', path, giant)
  assert.equal(result.statusCode, 429)
  assert.equal(result.json().code, 'QUOTA')
  assert.equal((await a.call('GET', path)).json().revision, p.revision)
  assert.equal((await a.call('POST', path + '/runs', job())).statusCode, 429)
  const usage = (await a.call('GET', '/api/usage')).json()
  assert.equal(usage.today, 0)
  assert.equal(usage.active, 0)
  const deleted = await a.call('PATCH', path + '/filing', { bucket: 'trash', revision: p.revision })
  assert.equal(deleted.statusCode, 200)
  assert.equal((await a.call('DELETE', path, { revision: deleted.json().revision })).statusCode, 204)
})

test('admission includes generated search rows and rolls back a rejected edit and creation', async (t) => {
  const { client } = await fixture(t, { env: { IDK_HISTORY_MB: '1' } })
  const a = client()
  await a.signup()
  const p = await a.project()
  const path = '/api/projects/' + p.id
  const state = {
    version: 1,
    rounds: [{ id: 'round', goal: '다음 여행 계획', candidates: [{ id: 'one', notes: '비교 중' }] }],
    pad: '',
  }
  state.pad = 'x'.repeat(1024 * 1024 - 8 - Buffer.byteLength(JSON.stringify(state)))
  const before = (await a.call('GET', '/api/usage')).json()
  assert.equal((await a.call('PUT', path, { title: 'edit', state, revision: p.revision })).statusCode, 429)
  assert.equal((await a.call('POST', '/api/projects', { title: 'create', state })).statusCode, 429)
  assert.equal((await a.call('GET', path)).json().revision, p.revision)
  assert.equal((await a.call('GET', '/api/projects')).json().projects.length, 1)
  assert.equal((await a.call('GET', '/api/usage')).json().history, before.history)
  state.pad = state.pad.slice(8192)
  assert.equal(
    (await a.call('PUT', path, { title: 'within limit', state, revision: p.revision })).statusCode,
    200,
  )
})

test('server shutdown never marks an in-flight task complete or replays its instruction', async (t) => {
  const entered = event()
  let calls = 0
  const { app, client, services, opts } = await fixture(t, {
    startWorker: true,
    integration: {
      async register() {},
      async run(ctx) {
        calls++
        entered.resolve()
        if (!ctx.signal.aborted) await once(ctx.signal, 'abort')
        ctx.signal.throwIfAborted()
        return {}
      },
    },
  })
  const a = client()
  const owner = await a.signup()
  const p = await a.project()
  const r = await a.call('POST', '/api/projects/' + p.id + '/runs', job())
  await entered.promise
  await app.close()
  const id = r.json().id
  assert.equal((await services.getRun(owner.id, id)).status, 'unknown')
  const next = await createServer(opts)
  try {
    assert.equal((await next.services.getRun(owner.id, id)).status, 'unknown')
    assert.equal(calls, 1)
  } finally {
    await next.app.close()
  }
})

test('a disconnect during the authorization exchange cannot reconnect the revoked key', async (t) => {
  const started = event(),
    resume = event()
  const { client, services } = await fixture(t, {
    exchangeOpenRouter: async () => {
      started.resolve()
      await resume.promise
      return 'synthetic-key'
    },
  })
  const a = client()
  const user = await a.signup()
  const reply = await a.call('POST', '/api/oauth/openrouter')
  const state = new URL(reply.json().url).searchParams.get('state')
  const callback = a.call('GET', `/api/oauth/openrouter/callback?code=unit&state=${state}`)
  await started.promise
  try {
    assert.equal((await a.call('DELETE', '/api/oauth/openrouter')).statusCode, 204)
  } finally {
    resume.resolve()
  }
  assert.equal((await callback).headers.location, '/?openrouter=failed')
  assert.equal(await services.getOpenRouterKey(user.id), undefined)
})

test('a runner must return a usable result matching the chosen task', () => {
  assert.deepEqual(verifiedOutcome(payload(), { ...generated, notForClient: 'extra' }), generated)
  assert.throws(() => verifiedOutcome(payload(), {}))
  assert.throws(() => verifiedOutcome(payload({ format: 'decision' }), generated))
  assert.throws(() => verifiedOutcome(payload({ format: 'prototype' }), generated))
  assert.throws(() => verifiedOutcome(payload(), { ...generated, usage: { input: -20 } }))
  assert.throws(() =>
    verifiedOutcome(payload(), { artifact: { ...generated.artifact, files: { '../secret': 'none' } } }),
  )
  const { limits, version, ticket, explorationId, via } = payload()
  const head = { limits, version, ticket, explorationId, via }
  const buildId = randomUUID()
  const inspect = { inspect: { paths: ['file'], truncated: false, digest: 'x' } }
  const applied = { applied: { applied: ['file'], digest: 'x' } }
  assert.deepEqual(
    verifiedOutcome({ ...head, kind: 'inspect', source: { kind: 'local', ref: '/tmp/source' } }, inspect),
    inspect,
  )
  assert.deepEqual(verifiedOutcome({ ...head, kind: 'apply', buildId }, applied), applied)
  assert.throws(() =>
    verifiedOutcome(
      { ...head, kind: 'build', location: 'local', files: {}, cloudConsent: false },
      { build: { buildId, checks: [], changedPaths: [], diff: '', canApply: true, location: 'cloud' } },
    ),
  )
})

test('publication receipts bind the exact runner, build, target and proof of a Git ref', () => {
  const { limits, version, ticket, explorationId } = payload()
  const buildId = randomUUID(),
    seal = 'e'.repeat(64)
  const git = {
    limits,
    version,
    ticket,
    explorationId,
    kind: 'publish',
    via: 'runner',
    confirmed: true,
    buildId,
    runId: randomUUID(),
    seal,
    channel: 'git',
  } as const
  assert.deepEqual(jobSchema.parse(git), git)
  for (const change of [
    { via: 'server' },
    { confirmed: false },
    { confirmed: undefined },
    { channel: 'other' },
    { remote: 'other' },
    { buildId: 'not a uuid' },
  ]) {
    assert.equal(jobSchema.safeParse({ ...git, ...change }).success, false)
  }
  const published = { channel: git.channel, buildId, seal, revision: '4'.repeat(40) }
  assert.deepEqual(verifiedOutcome(git, { published }), { published })
  for (const change of [
    { buildId: randomUUID() },
    { seal: 'd'.repeat(64) },
    { channel: 'site' },
    { revision: undefined },
    { revision: 'bad' },
  ]) {
    assert.throws(() => verifiedOutcome(git, { published: { ...published, ...change } }))
  }
  const site = { channel: 'site', buildId, seal }
  assert.deepEqual(verifiedOutcome({ ...git, channel: 'site' }, { published: site }), { published: site })
})

test('configured personal owner and public registration limits are applied before any new account', async (t) => {
  const email = 'preconfigured@example.test'
  const password = randomUUID()
  const personal = await fixture(t, {
    env: {
      IDK_MODE: 'self',
      IDK_ORIGIN: 'http://localhost:4310',
      IDK_ADMIN_EMAIL: email,
      IDK_ADMIN_PASSWORD: password,
    },
  })
  const owner = personal.client()
  assert.equal((await owner.call('GET', '/api/session')).json().canRegister, false)
  assert.equal((await owner.call('POST', '/api/auth/register', { email, password })).statusCode, 403)
  assert.equal((await owner.call('POST', '/api/auth/login', { email, password })).json().user.email, email)
  const hosted = await fixture(t)
  const guest = hosted.client()
  for (let i = 0; i < 10; i++)
    assert.equal((await guest.call('POST', '/api/auth/register', {})).statusCode, 400)
  assert.equal((await guest.call('POST', '/api/auth/register', { email, password })).statusCode, 429)
  assert.equal((await hosted.sql.query('SELECT id FROM idk_users')).rowCount, 0)
})

test('failed requests do not turn uncertain charges into available budget', async (t) => {
  const { client, config, sql } = await fixture(t)
  const a = client()
  const user = await a.signup()
  const jobs = new Jobs(sql, config.quotas)
  for (const bounded of [true, false]) {
    const p = await a.project()
    const first = await jobs.enqueue(user.id, p.id, bounded ? job() : job({ limits: { timeoutSec: 30 } }))
    const lease = await jobs.claim()
    assert.equal(lease?.id, first.id)
    assert.equal(await jobs.finish(lease!, { status: 'failed', logs: [], error: 'No usage data' }), true)
    const budget = { scope: 'project' as const, explorationId: 'exp-1', maxCostUsd: bounded ? 0.03 : 100 }
    const refused = await a.call('POST', '/api/projects/' + p.id + '/runs', job({ budget }))
    assert.equal(refused.statusCode, 429)
    assert.equal((await jobs.list(user.id, p.id, {})).runs.length, 1)
  }
})

test('run index pages preserve order and accounting without shipping code, searches, or logs', async (t) => {
  const { client, sql } = await fixture(t)
  const a = client(),
    b = client()
  await a.signup()
  await b.signup('outsider@example.test')
  const project = await a.project()
  const path = '/api/projects/' + project.id + '/runs'
  const records = []
  for (let i = 0; i < 5; i++) {
    const res = await a.call('POST', path, job({ goal: 'unlisted-input-' + i }))
    assert.equal(res.statusCode, 202)
    const run = res.json()
    records.push(run)
    await sql.query(
      "UPDATE idk_runs SET result=$2::jsonb,logs=ARRAY['private-log'],status='succeeded',created_at='2025-01-01' WHERE id=$1",
      [
        run.id,
        JSON.stringify({
          artifact: {
            ...generated.artifact,
            title: '대안 ' + i,
            summary: '요약',
            files: { 'test.js': 'unlisted-body'.repeat(7000) },
          },
          model: 'chosen',
          usage: { input: 18, output: 19 },
        }),
      ],
    )
  }
  // An older deployment may have created rows before the projection column existed.
  await sql.query('UPDATE idk_runs SET overview=NULL WHERE id=$1', [records[0].id])
  const full = (await a.call('GET', path)).json<{ runs: import('@idk/contracts').Job[] }>()
  const seen: string[] = []
  let cursor = ''
  do {
    const sparse = await a.call('GET', path + '?view=index&limit=2' + (cursor ? '&cursor=' + cursor : ''))
    assert.equal(sparse.statusCode, 200)
    assert.ok(sparse.rawPayload.length < 2400)
    assert.doesNotMatch(sparse.body, /private-log|unlisted-|files|goal/)
    for (const entry of sparse.json().runs) {
      const match: import('@idk/contracts').Job = full.runs[seen.length]
      assert.equal(entry.id, match.id)
      assert.equal(entry.deferred, true)
      assert.equal(entry.caption, match.result!.artifact!.title)
      assert.equal(entry.payload.ticket, match.payload.ticket)
      assert.deepEqual(entry.result.usage, match.result!.usage)
      seen.push(entry.id)
    }
    cursor = sparse.json().nextCursor
  } while (cursor)
  assert.equal(new Set(seen).size, 5)
  assert.equal((await b.call('GET', path + '?view=index')).statusCode, 404)
  assert.equal((await b.call('GET', '/api/runs/' + seen[0])).statusCode, 404)
  assert.equal((await a.call('GET', path + '?view=unrecognized')).statusCode, 400)
  const resultPath = '/api/runs/' + seen[0] + '/artifact'
  assert.equal((await b.call('GET', resultPath)).statusCode, 404)
  const only = await a.call('GET', resultPath)
  assert.equal(only.statusCode, 200)
  assert.deepEqual(only.json(), {
    projectId: project.id,
    ticket: full.runs[0].payload.ticket,
    artifact: full.runs[0].result?.artifact,
  })
  assert.doesNotMatch(only.body, /private-log|unlisted-input|payload|model|usage/)
  await sql.query("UPDATE idk_runs SET status='failed' WHERE id=$1", [seen[0]])
  assert.equal((await a.call('GET', resultPath)).statusCode, 404)
})

test('small workspace patches replay the last receipt and never overwrite a newer revision', async (t) => {
  const { client } = await fixture(t)
  const a = client(),
    b = client()
  await a.signup()
  await b.signup('other@example.test')
  const p = await a.project()
  const url = '/api/projects/' + p.id
  const patch = {
    title: '한 줄',
    revision: p.revision,
    receipt: randomUUID(),
    edits: [
      { op: 'set', path: ['rounds', 0], value: { id: 'initial', goal: '알프스 일정', candidates: [] } },
      { op: 'set', path: ['active'], value: 'initial' },
    ],
  }
  const [x, y] = await Promise.all([a.call('PATCH', url, patch), a.call('PATCH', url, patch)])
  assert.equal(x.statusCode, 200, x.body)
  assert.deepEqual(x.json(), y.json())
  assert.equal(x.json().state, undefined)
  assert.equal(x.json().info.caption, '알프스 일정')
  assert.equal(x.json().revision, 2)
  assert.equal((await b.call('PATCH', url, patch)).statusCode, 404)
  assert.equal((await a.call('PATCH', url, { ...patch, title: '바뀜' })).statusCode, 409)
  const next = { ...patch, receipt: randomUUID(), revision: 2, edits: [{ op: 'remove', path: ['active'] }] }
  assert.equal((await a.call('PATCH', url, next)).statusCode, 200)
  assert.equal((await a.call('PATCH', url, patch)).statusCode, 409)
  for (const path of [
    ['absent', 1],
    ['rounds', 3],
    ['rounds', 'bad'],
    ['constructor', 'key'],
  ]) {
    const r = await a.call('PATCH', url, {
      ...next,
      revision: 3,
      receipt: randomUUID(),
      edits: [{ op: 'set', path, value: 3 }],
    })
    assert.equal(r.statusCode, 400, r.body)
  }
  const saved = (await a.call('GET', url)).json()
  assert.equal(saved.revision, 3)
  assert.deepEqual(saved.state, { version: 1, rounds: [patch.edits[0].value] })
})
test('named checkpoints preserve both sides of conflicts and restore without new queued work', async (t) => {
  const { client, sql } = await fixture(t)
  const a = client(),
    b = client()
  await a.signup()
  await b.signup('two@example.test')
  const p = await a.project()
  const project = '/api/projects/' + p.id
  const url = project + '/checkpoints'
  const frozen = await a.call('POST', url, { name: '기준', revision: 1 })
  assert.equal(frozen.statusCode, 201, frozen.body)
  const before = frozen.json()
  const state = { version: 1, rounds: [{ id: 'saved', goal: '나중에 바꾼 목표', candidates: [] }] }
  const after = await a.call('PUT', project, { revision: 1, title: 'new', state })
  assert.equal(after.statusCode, 200)
  assert.equal((await a.call('POST', url, { name: 'old', revision: 1 })).statusCode, 409)
  const rescue = await a.call('POST', url, {
    name: '로컬 사본',
    revision: 1,
    local: { title: '복구', state: { ...state, draft: 'unsaved' } },
  })
  assert.equal(rescue.statusCode, 201)
  assert.equal(rescue.json().kind, 'recovery')
  assert.equal((await a.call('GET', project)).json().revision, 2)
  const restore = url + '/' + before.id + '/restore'
  assert.equal((await a.call('POST', restore, { revision: 1 })).statusCode, 409)
  assert.equal((await b.call('GET', url)).statusCode, 404)
  assert.equal((await b.call('POST', restore, { revision: 2 })).statusCode, 404)
  assert.equal((await b.call('DELETE', url + '/' + before.id)).statusCode, 404)
  const restored = await a.call('POST', restore, { revision: 2 })
  assert.equal(restored.statusCode, 200, restored.body)
  assert.deepEqual(restored.json().state, { version: 1, rounds: [] })
  const list = (await a.call('GET', url)).json().items
  assert.equal(list.length, 3)
  assert.equal(list[0].state, undefined)
  assert.equal(list[0].kind, 'automatic')
  const undo = await a.call('POST', url + '/' + list[0].id + '/restore', { revision: 3 })
  assert.deepEqual(undo.json().state, state)
  assert.equal(undo.json().title, 'new')
  const recovered = await a.call('POST', url + '/' + rescue.json().id + '/restore', { revision: 4 })
  assert.equal(recovered.json().state.draft, 'unsaved')
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM idk_runs')).rows[0].n, 0)
  assert.equal((await a.call('DELETE', url + '/' + before.id)).statusCode, 204)
  const enqueued = await a.call('POST', project + '/runs', job())
  assert.equal(enqueued.statusCode, 202)
  assert.equal((await a.call('POST', url + '/' + list[0].id + '/restore', { revision: 5 })).statusCode, 409)
  assert.equal((await a.call('PATCH', project + '/filing', { bucket: 'trash', revision: 5 })).statusCode, 409)
})
test('favorites, archive, trash, restore and explicit permanent deletion respect account and revision', async (t) => {
  const { client, sql } = await fixture(t)
  const a = client(),
    b = client()
  await a.signup()
  await b.signup('outsider@example.org')
  const p = await a.project()
  const path = '/api/projects/' + p.id
  const filing = path + '/filing'
  assert.equal((await a.call('PATCH', filing, { starred: true })).json().starred, true)
  assert.equal((await b.call('PATCH', filing, { starred: true })).statusCode, 404)
  assert.equal((await a.call('POST', path + '/checkpoints', { name: 'first', revision: 1 })).statusCode, 201)
  assert.equal((await a.call('PATCH', filing, { bucket: 'archive', revision: 1 })).json().bucket, 'archive')
  assert.equal((await a.call('GET', '/api/projects')).json().projects.length, 0)
  assert.equal((await a.call('GET', '/api/projects?bucket=archive')).json().projects.length, 1)
  assert.equal((await b.call('GET', '/api/projects?bucket=all')).json().projects.length, 0)
  assert.equal((await a.call('PATCH', filing, { bucket: 'trash', revision: 2 })).json().bucket, 'trash')
  assert.equal((await a.call('POST', path + '/runs', job())).statusCode, 404)
  assert.equal((await a.call('GET', path)).statusCode, 404)
  assert.equal((await a.call('PATCH', filing, { bucket: 'active', revision: 3 })).json().revision, 4)
  assert.equal((await a.call('DELETE', path, { revision: 3 })).statusCode, 409)
  assert.equal((await a.call('GET', path + '/checkpoints')).json().items[0].name, 'first')
  assert.equal((await a.call('PATCH', filing, { bucket: 'trash', revision: 4 })).json().revision, 5)
  assert.equal((await a.call('DELETE', path)).statusCode, 400)
  assert.equal((await a.call('DELETE', path, { revision: 3 })).statusCode, 409)
  assert.equal((await a.call('DELETE', path, { revision: 5 })).statusCode, 204)
  assert.equal((await sql.query('SELECT * FROM idk_checkpoints')).rowCount, 0)
})

test('workspace search only finds the current owner’s saved rounds and excludes trash and orphaned jobs', async (t) => {
  const { client, sql } = await fixture(t)
  const a = client(),
    b = client()
  await a.signup()
  await b.signup('other-search@example.test')
  const project = await a.project()
  const base = '/api/projects/' + project.id
  const jobRecord = (await a.call('POST', base + '/runs', job())).json()
  await sql.query("UPDATE idk_runs SET status='succeeded',result=$2 WHERE id=$1", [
    jobRecord.id,
    JSON.stringify({
      artifact: { title: '수집한 첫 화면', summary: '브랜드 NorthWind', markdown: '미전송', files: {} },
    }),
  ])
  const query = (q: string) => ({ q })
  assert.deepEqual((await a.call('POST', '/api/find', query('northwind'))).json().items, [])
  const state = {
    version: 1,
    rounds: [
      {
        id: 'old',
        goal: '제품 기획',
        decisions: ['플랜 B'],
        candidates: [
          { id: 'c', ticket: jobRecord.payload.ticket, notes: '다시 읽기' },
          { id: 'd', content: { title: '실험 문서', files: { 'private.md': '비밀본문' } } },
        ],
      },
    ],
  }
  assert.equal((await a.call('PUT', base, { title: '내 작업', state, revision: 1 })).statusCode, 200)
  for (const word of ['제품', '플랜', 'northwind', '실험 문서', '다시 읽기', '내 작업']) {
    const found = await a.call('POST', '/api/find', query(word))
    assert.equal(found.statusCode, 200, found.body)
    assert.equal(found.json().items[0].id, project.id)
    assert.deepEqual((await b.call('POST', '/api/find', query(word))).json().items, [])
  }
  assert.equal((await a.call('POST', '/api/find', query('첫 화면'))).json().items[0].candidateId, 'c')
  assert.equal((await a.call('POST', '/api/find', query('비밀본문'))).json().items.length, 0)
  await a.call('PATCH', base + '/filing', { bucket: 'trash', revision: 2 })
  assert.equal((await a.call('POST', '/api/find', query('제품'))).json().items.length, 0)
})

test('a build or apply and its candidate commit together, including when the first response is lost', async (t) => {
  const { client, sql } = await fixture(t)
  const a = client()
  await a.signup()
  const candidateId = randomUUID(),
    explorationId = randomUUID()
  const before = {
    version: 1,
    active: explorationId,
    rounds: [{ id: explorationId, candidates: [{ id: candidateId }] }],
  }
  const p = (await a.call('POST', '/api/projects', { title: 'compile', state: before })).json()
  const url = '/api/projects/' + p.id
  const submit = (v: Record<string, unknown>) =>
    a.call('POST', url + '/runs', { payload: v, idempotencyKey: v.ticket })
  const current = async () => (await a.call('GET', url)).json()
  const common = { version: 1, via: 'server', limits: { timeoutSec: 120 }, explorationId }
  const build = {
    ...common,
    kind: 'build',
    ticket: randomUUID(),
    location: 'local',
    files: { 'index.html': '<p>Hello</p>' },
    cloudConsent: false,
    binding: { candidateId, revision: 1 },
  }
  assert.equal(
    (await submit({ ...build, binding: { candidateId: randomUUID(), revision: 1 } })).statusCode,
    409,
  )
  assert.equal((await submit({ ...build, location: 'cloud' })).statusCode, 422)
  assert.deepEqual((await current()).state, before)
  assert.equal((await current()).revision, 1)
  const [first, replay] = await Promise.all([submit(build), submit(build)])
  assert.equal(first.statusCode, 202, first.body)
  assert.equal(first.json().id, replay.json().id)
  let next = await current()
  assert.equal(next.state.rounds[0].candidates[0].buildTicket, build.ticket)
  assert.equal(next.revision, 2)
  assert.equal((await submit({ ...build, ticket: randomUUID() })).statusCode, 409)
  assert.equal(
    (await submit({ ...build, ticket: randomUUID(), binding: { candidateId, revision: 2 } })).statusCode,
    409,
  )
  const buildId = randomUUID()
  await sql.query("UPDATE idk_runs SET status='succeeded',result=$2 WHERE id=$1", [
    first.json().id,
    { build: { buildId, canApply: true } },
  ])
  const apply = {
    ...common,
    kind: 'apply',
    ticket: randomUUID(),
    buildId,
    binding: { candidateId, revision: 2 },
  }
  assert.equal((await submit({ ...apply, buildId: randomUUID() })).statusCode, 409)
  const result = await submit(apply)
  assert.equal(result.statusCode, 202, result.body)
  assert.equal((await submit(apply)).json().id, result.json().id)
  next = await current()
  assert.equal(next.revision, 3)
  assert.equal(next.state.rounds[0].candidates[0].appliedTicket, apply.ticket)
  await sql.query("UPDATE idk_runs SET status='unknown' WHERE id=$1", [result.json().id])
  assert.equal(
    (await submit({ ...apply, ticket: randomUUID(), binding: { candidateId, revision: 3 } })).statusCode,
    409,
  )
  assert.equal((await a.call('GET', url + '/runs')).json().runs.length, 2)
})

test('usage is owner-only, counts daily reservations and distinguishes unknown costs from zero', async (t) => {
  const { client, sql } = await fixture(t, { env: { IDK_RUNS_PER_DAY: '5' } })
  const a = client(),
    b = client()
  assert.equal((await b.call('GET', '/api/usage')).statusCode, 401)
  await a.signup()
  await b.signup('other-billing@example.test')
  const project = await a.project()
  const path = '/api/projects/' + project.id + '/runs'
  const values = [
    { input: 5, output: 2, costUsd: 0 },
    { input: 11, output: 6, costUsd: 0.25 },
    { input: 3 },
    undefined,
  ]
  for (const [i, value] of values.entries()) {
    const run = (await a.call('POST', path, job({ goal: 'UNSHARED_REQUEST' }))).json()
    if (i === 3) continue
    await sql.query('UPDATE idk_runs SET result=$2,status=$3 WHERE id=$1', [
      run.id,
      { ...generated, usage: value },
      i === 2 ? 'unknown' : 'succeeded',
    ])
    if (i === 1) await sql.query('UPDATE idk_runs SET overview=NULL WHERE id=$1', [run.id])
  }
  const info = await a.call('GET', '/api/usage')
  assert.equal(info.statusCode, 200, info.body)
  const data = info.json()
  assert.equal(data.today, 4)
  assert.equal(data.projects, 1)
  assert.equal(data.active, 1)
  assert.equal(data.limits.daily, 5)
  assert.equal(data.uploads, 0)
  assert.ok(data.history >= 12 * 1024 * 1024)
  assert.doesNotMatch(info.body, /UNSHARED_REQUEST|owner@example|Ready|payload/)
  assert.deepEqual(data.recent, [
    {
      date: data.date,
      total: 4,
      generated: 4,
      costUsd: 0.25,
      reportedCost: 2,
      input: 19,
      output: 8,
      cachedInput: 0,
      reportedTokens: 2,
      succeeded: 2,
      failed: 0,
      unknown: 1,
      cancelled: 0,
    },
  ])
  const other = (await b.call('GET', '/api/usage')).json()
  assert.equal(other.today, 0)
  assert.equal(other.history, 0)
  assert.equal(other.projects, 0)
  assert.deepEqual(other.recent, [])
  await sql.query("UPDATE idk_runs SET created_at=now()-interval '31 days' WHERE project_id=$1", [project.id])
  assert.deepEqual((await a.call('GET', '/api/usage')).json().recent, [])
})

test('creation receipts recover a compact result and cannot identify a project in a different account', async (t) => {
  const { client } = await fixture(t)
  const a = client(),
    b = client()
  await a.signup()
  await b.signup('separate@example.test')
  const creationReceipt = randomUUID()
  const input = {
    title: '중복 없는 사본',
    state: { version: 1, rounds: [], draft: 'x'.repeat(150000) },
    creationReceipt,
  }
  const create = () => a.call('POST', '/api/projects', input)
  const results = await Promise.all([create(), create()])
  assert.equal(results[0].statusCode, 201)
  assert.deepEqual(results[0].json(), results[1].json())
  assert.equal(results[0].json().state, undefined)
  assert.ok(results[0].rawPayload.length < 1000)
  const found = '/api/projects/created/' + creationReceipt
  assert.deepEqual((await a.call('GET', found)).json(), results[0].json())
  assert.equal((await b.call('GET', found)).statusCode, 404)
  assert.equal((await a.call('POST', '/api/projects', { ...input, title: 'another' })).statusCode, 409)
  assert.equal((await a.call('GET', '/api/projects')).json().projects.length, 1)
  const independent = await b.call('POST', '/api/projects', input)
  assert.equal(independent.statusCode, 201)
  assert.notEqual(independent.json().id, results[0].json().id)
  const path = '/api/projects/' + results[0].json().id
  await a.call('PATCH', path + '/filing', { bucket: 'trash', revision: 1 })
  assert.equal((await a.call('GET', found)).statusCode, 404)
  assert.equal((await create()).statusCode, 409)
})

test('32-checkpoint restore evicts oldest automatic backup or allows single pre-restore backup up to 33', async (t) => {
  const { client } = await fixture(t)
  const a = client()
  await a.signup()
  const p = await a.project()
  const base = '/api/projects/' + p.id
  const url = base + '/checkpoints'
  const manualIds: string[] = []
  for (let i = 0; i < 32; i++) {
    const res = await a.call('POST', url, { name: 'manual-' + i, revision: 1 })
    assert.equal(res.statusCode, 201, res.body)
    manualIds.push(res.json().id)
  }
  // Manual creation stays capped at 32.
  assert.equal((await a.call('POST', url, { name: 'overflow', revision: 1 })).statusCode, 429)
  // Mutate the project, then restore while at 32 manual checkpoints: succeeds up to 33.
  const mutated = await a.call('PUT', base, {
    title: 'edited-before-restore',
    revision: 1,
    state: { version: 1, rounds: [{ id: 'r1', goal: 'changed', candidates: [] }] },
  })
  assert.equal(mutated.statusCode, 200)
  const firstRestore = await a.call('POST', `${url}/${manualIds[0]}/restore`, { revision: 2 })
  assert.equal(firstRestore.statusCode, 200, firstRestore.body)
  assert.deepEqual(firstRestore.json().state, { version: 1, rounds: [] })
  let items = (await a.call('GET', url)).json().items as Array<{ id: string; kind: string }>
  assert.equal(items.length, 33)
  assert.equal(items[0].kind, 'automatic')
  const firstAutoId = items[0].id
  // Restoring another manual checkpoint evicts the previous automatic backup instead of exceeding 33.
  const secondRestore = await a.call('POST', `${url}/${manualIds[1]}/restore`, { revision: 3 })
  assert.equal(secondRestore.statusCode, 200, secondRestore.body)
  items = (await a.call('GET', url)).json().items
  assert.equal(items.length, 33)
  assert.equal(
    items.some((c) => c.id === firstAutoId),
    false,
  )
  // At 32 checkpoints with an existing automatic checkpoint, restore evicts the oldest automatic and stays at 32.
  assert.equal((await a.call('DELETE', `${url}/${manualIds[31]}`)).statusCode, 204)
  items = (await a.call('GET', url)).json().items
  assert.equal(items.length, 32)
  const autoBefore = items.find((c) => c.kind === 'automatic')!.id
  const thirdRestore = await a.call('POST', `${url}/${manualIds[2]}/restore`, { revision: 4 })
  assert.equal(thirdRestore.statusCode, 200, thirdRestore.body)
  items = (await a.call('GET', url)).json().items
  assert.equal(items.length, 32)
  assert.equal(
    items.some((c) => c.id === autoBefore),
    false,
  )
})

test('PATCH accepts splice edits to delete and insert array items and rejects invalid splices', async (t) => {
  const { client } = await fixture(t)
  const a = client()
  await a.signup()
  const initialState = {
    version: 1,
    rounds: [
      { id: 'r1', goal: '첫째', candidates: [] },
      { id: 'r2', goal: '둘째', candidates: [] },
      { id: 'r3', goal: '셋째', candidates: [] },
    ],
  }
  const created = await a.call('POST', '/api/projects', { title: 'splice test', state: initialState })
  assert.equal(created.statusCode, 201)
  const url = '/api/projects/' + created.json().id
  const deleted = await a.call('PATCH', url, {
    title: 'splice test',
    revision: 1,
    receipt: randomUUID(),
    edits: [{ op: 'splice', path: ['rounds'], index: 1, deleteCount: 1 }],
  })
  assert.equal(deleted.statusCode, 200, deleted.body)
  assert.deepEqual(
    (await a.call('GET', url)).json().state.rounds.map((r: { id: string }) => r.id),
    ['r1', 'r3'],
  )
  const inserted = await a.call('PATCH', url, {
    title: 'splice test',
    revision: 2,
    receipt: randomUUID(),
    edits: [
      {
        op: 'splice',
        path: ['rounds'],
        index: 1,
        deleteCount: 0,
        items: [{ id: 'r2b', goal: '교체', candidates: [] }],
      },
    ],
  })
  assert.equal(inserted.statusCode, 200, inserted.body)
  assert.deepEqual(
    (await a.call('GET', url)).json().state.rounds.map((r: { id: string }) => r.id),
    ['r1', 'r2b', 'r3'],
  )
  for (const bad of [
    { op: 'splice', path: ['rounds'], index: 99, deleteCount: 1 },
    { op: 'splice', path: ['rounds'], index: -1, deleteCount: 0 },
    { op: 'splice', path: ['version'], index: 0, deleteCount: 0 },
  ]) {
    const r = await a.call('PATCH', url, {
      title: 'splice test',
      revision: 3,
      receipt: randomUUID(),
      edits: [bad],
    })
    assert.equal(r.statusCode, 400, r.body)
  }
})

test('GET /api/ready reports release info, permits probe hosts, and returns 503 when draining or DB fails', async (t) => {
  const entered = event()
  const release = event()
  const { app, client, sql } = await fixture(t, {
    startWorker: true,
    integration: {
      async register() {},
      async run(ctx) {
        entered.resolve()
        if (!ctx.signal.aborted) await once(ctx.signal, 'abort')
        await release.promise
        ctx.signal.throwIfAborted()
        return generated
      },
    },
  })
  const ok = await app.inject({ method: 'GET', url: '/api/ready', headers: { host: 'probe.internal' } })
  assert.equal(ok.statusCode, 200, ok.body)
  const readyBody = ok.json()
  assert.equal(readyBody.ok, true)
  assert.equal(readyBody.release, RELEASE)
  assert.equal(readyBody.protocol, VERSION)
  assert.equal(typeof readyBody.streamBus?.listening, 'boolean')
  assert.equal(typeof readyBody.db?.total, 'number')
  assert.equal(typeof readyBody.db?.waiting, 'number')
  const health = await app.inject({ method: 'GET', url: '/api/health', headers: { host: 'probe.internal' } })
  assert.equal(health.statusCode, 200)
  assert.deepEqual(health.json(), { ok: true, release: RELEASE, protocol: VERSION })
  // Simulate transient DB failure on readiness probe.
  const origQuery = sql.query.bind(sql)
  let failReady = true
  ;(sql as unknown as { query: typeof sql.query }).query = ((...args: unknown[]) => {
    if (failReady && args[0] === 'SELECT 1') return Promise.reject(new Error('db down'))
    return (origQuery as (...a: unknown[]) => unknown)(...args)
  }) as typeof sql.query
  const dbDown = await app.inject({ method: 'GET', url: '/api/ready', headers: { host: 'idk.test' } })
  assert.equal(dbDown.statusCode, 503)
  assert.equal(dbDown.json().ok, false)
  failReady = false
  ;(sql as unknown as { query: typeof sql.query }).query = origQuery
  // While draining during shutdown, /api/ready over an active keep-alive connection must return 503.
  const addr = await app.listen({ host: '127.0.0.1', port: 0 })
  const agent = new Agent({ keepAlive: true })
  t.after(() => agent.destroy())
  const httpGet = (path: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request(addr + path, { agent, headers: { host: 'idk.test' } }, (res) => {
        res.resume()
        res.once('end', () => resolve(res.statusCode ?? 0))
      })
      req.on('error', reject)
      req.end()
    })
  assert.equal(await httpGet('/api/ready'), 200)
  const a = client()
  await a.signup()
  const p = await a.project()
  const submitted = await a.call('POST', `/api/projects/${p.id}/runs`, job())
  assert.equal(submitted.statusCode, 202)
  await entered.promise
  const closing = app.close()
  try {
    await wait(50)
    assert.equal(await httpGet('/api/ready'), 503)
  } finally {
    release.resolve()
    agent.destroy()
  }
  await closing
})

test('IDK_TRUST_PROXY supports numeric hop counts and CIDR lists, and IDK_MAX_RUN_SECONDS caps at 1800', async (t) => {
  const dir = join(root, 'trust-proxy-cfg')
  const hops1 = await serverConfig({ IDK_DATA_DIR: dir, IDK_TRUST_PROXY: '1' })
  assert.equal(hops1.trustProxy, 1)
  const hops2 = await serverConfig({ IDK_DATA_DIR: dir, IDK_TRUST_PROXY: ' 2 ' })
  assert.equal(hops2.trustProxy, 2)
  const cidrs = await serverConfig({ IDK_DATA_DIR: dir, IDK_TRUST_PROXY: '127.0.0.1, 10.0.0.0/8' })
  assert.deepEqual(cidrs.trustProxy, ['127.0.0.1', '10.0.0.0/8'])
  const empty = await serverConfig({ IDK_DATA_DIR: dir, IDK_TRUST_PROXY: '  ' })
  assert.equal(empty.trustProxy, undefined)
  await assert.rejects(serverConfig({ IDK_DATA_DIR: dir, IDK_TRUST_PROXY: '0' }), /IDK_TRUST_PROXY/)
  await assert.rejects(serverConfig({ IDK_DATA_DIR: dir, IDK_TRUST_PROXY: '-1' }), /IDK_TRUST_PROXY/)
  await assert.rejects(
    serverConfig({ IDK_DATA_DIR: dir, IDK_MAX_RUN_SECONDS: '1801' }),
    /IDK_MAX_RUN_SECONDS/,
  )
  assert.equal(
    (await serverConfig({ IDK_DATA_DIR: dir, IDK_MAX_RUN_SECONDS: '1800' })).quotas.maxRunSeconds,
    1800,
  )
  // Verify numeric hop count actually resolves client IP through Fastify trustProxy.
  let seenIp = ''
  const { client } = await fixture(t, {
    env: { IDK_TRUST_PROXY: '1' },
    integration: {
      async register(app) {
        app.get('/api/test-ip', async (req) => {
          seenIp = req.ip
          return { ip: req.ip }
        })
      },
      async run() {
        return generated
      },
    },
  })
  const r = await client().call('GET', '/api/test-ip', undefined, {
    'x-forwarded-for': '198.51.100.9, 203.0.113.42',
  })
  assert.equal(r.statusCode, 200)
  assert.equal(seenIp, '203.0.113.42')
})

test('guard sets HSTS on HTTPS only, avoids immutable cache on 404 assets, normalizes IPv6 /64, and sends Retry-After on 429', async (t) => {
  assert.equal(rateLimitIp('203.0.113.5'), '203.0.113.5')
  assert.equal(rateLimitIp('::ffff:203.0.113.5'), '203.0.113.5')
  assert.equal(rateLimitIp('::ffff:cb00:7105'), '203.0.113.5')
  assert.equal(rateLimitIp('2001:db8:abcd:0012::1'), '2001:db8:abcd:12::/64')
  assert.equal(rateLimitIp('2001:0db8:abcd:12:ffff:1:2:3'), '2001:db8:abcd:12::/64')
  assert.equal(rateLimitIp('fe80::1%eth0'), 'fe80:0:0:0::/64')
  assert.equal(rateLimitIp(undefined), 'unknown')

  const { client, config } = await fixture(t, {
    static: true,
    env: { IDK_TRUST_PROXY: '1' },
  })
  assert.ok(config.webDir)
  await mkdir(join(config.webDir, 'assets'), { recursive: true })
  await writeFile(join(config.webDir, 'assets', 'app-12345678.js'), 'console.log("ok")')
  const guest = client()
  const hit = await guest.call('GET', '/assets/app-12345678.js')
  assert.equal(hit.statusCode, 200)
  assert.equal(hit.headers['cache-control'], 'public, max-age=31536000, immutable')
  assert.equal(hit.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains')
  const miss = await guest.call('GET', '/assets/missing-12345678.js')
  assert.equal(miss.statusCode, 404)
  assert.equal(miss.headers['cache-control'], 'private, no-store')
  assert.equal(miss.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains')

  // Plain HTTP self-host origin does not emit HSTS.
  const local = await fixture(t, { env: { IDK_MODE: 'self', IDK_ORIGIN: 'http://localhost:4310' } })
  const plain = await local.client().call('GET', '/api/health')
  assert.equal(plain.statusCode, 200)
  assert.equal(plain.headers['strict-transport-security'], undefined)

  // Different IPv6 addresses in the same /64 share a rate-limit bucket and receive Retry-After on 429.
  for (let i = 0; i < 10; i++) {
    const r = await guest.call(
      'POST',
      '/api/auth/register',
      {},
      { 'x-forwarded-for': `2001:db8:abcd:0012::${i + 1}` },
    )
    assert.equal(r.statusCode, 400)
  }
  const throttled = await guest.call(
    'POST',
    '/api/auth/register',
    {},
    { 'x-forwarded-for': '2001:db8:abcd:12:dead:beef::1' },
  )
  assert.equal(throttled.statusCode, 429)
  assert.ok(Number(throttled.headers['retry-after']) >= 1)
  // A different /64 is unaffected.
  const otherSubnet = await guest.call(
    'POST',
    '/api/auth/register',
    {},
    { 'x-forwarded-for': '2001:db8:abcd:0013::1' },
  )
  assert.equal(otherSubnet.statusCode, 400)

  // Unmatched 404 /api/... routes are still subject to the /api/ rate limit.
  for (let i = 0; i < 600; i++) {
    const r = await guest.call('GET', '/api/nonexistent-probe-' + i, undefined, {
      'x-forwarded-for': '198.51.100.77',
    })
    assert.equal(r.statusCode, 404)
  }
  const apiThrottled = await guest.call('GET', '/api/nonexistent-probe-601', undefined, {
    'x-forwarded-for': '198.51.100.77',
  })
  assert.equal(apiThrottled.statusCode, 429)
  assert.ok(Number(apiThrottled.headers['retry-after']) >= 1)
})

test('POST /api/find uses idk_runs_ticket expression index and migration 9 creates formal runner table and indexes', async (t) => {
  const { client, sql } = await fixture(t)
  const a = client()
  const owner = await a.signup()
  const project = await a.project()
  const run = (await a.call('POST', `/api/projects/${project.id}/runs`, job())).json()
  await sql.query("UPDATE idk_runs SET status='succeeded',result=$2 WHERE id=$1", [
    run.id,
    JSON.stringify({ artifact: { title: 'IndexHit', summary: 'FastLookup', markdown: 'body', files: {} } }),
  ])
  await a.call('PUT', `/api/projects/${project.id}`, {
    title: 'IndexProject',
    revision: 1,
    state: {
      version: 1,
      rounds: [{ id: 'r1', goal: 'Search', candidates: [{ id: 'c1', ticket: run.payload.ticket }] }],
    },
  })
  const found = await a.call('POST', '/api/find', { q: 'FastLookup' })
  assert.equal(found.statusCode, 200)
  assert.equal(found.json().items[0].candidateId, 'c1')

  // Populate enough runs for the cost planner and verify EXPLAIN uses idk_runs_ticket.
  await sql.query(
    `INSERT INTO idk_runs(id,user_id,project_id,idempotency_key,payload,exploration_id,seconds_reserved)
    SELECT gen_random_uuid(),$1,$2,'bulk-'||g,jsonb_build_object('ticket','bulk-ticket-'||g),'exp-1',30
    FROM generate_series(1,300) AS g`,
    [owner.id, project.id],
  )
  await sql.query('ANALYZE idk_runs')
  await sql.query('ANALYZE idk_projects')
  const db = await sql.connect()
  try {
    await db.query('BEGIN')
    await db.query('SET LOCAL enable_seqscan = off')
    await db.query('SET LOCAL enable_hashjoin = off')
    await db.query('SET LOCAL enable_mergejoin = off')
    await db.query('SET LOCAL enable_material = off')
    const plan = await db.query(
      `EXPLAIN (FORMAT JSON)
      SELECT p.id, j.id
      FROM idk_projects p
      CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.catalog,idk_catalog(p.state))) WITH ORDINALITY AS entry(e,ord)
      LEFT JOIN idk_runs j ON j.project_id=p.id AND j.user_id=p.user_id AND j.payload->>'ticket'=entry.e->>'t'
      WHERE p.user_id=$1 AND p.bucket<>'trash'`,
      [owner.id],
    )
    await db.query('ROLLBACK')
    assert.match(JSON.stringify(plan.rows[0]), /idk_runs_ticket/)
  } finally {
    db.release()
  }

  // Verify migration 9 schema artifacts: idk_runners exists, idk_runs_recency dropped, new indexes exist.
  const runnerTable = await sql.query("SELECT to_regclass('idk_runners') AS reg")
  assert.ok(runnerTable.rows[0].reg)
  const droppedIndex = await sql.query("SELECT to_regclass('idk_runs_recency') AS reg")
  assert.equal(droppedIndex.rows[0].reg, null)
  for (const idx of [
    'idk_runs_running_lease',
    'idk_uploads_reaper',
    'idk_uploads_owner_created',
    'idk_sessions_user',
    'idk_auth_attempts_expiry',
    'idk_openrouter_auth_expiry',
    'idk_daily_jobs_day',
  ]) {
    const check = await sql.query('SELECT to_regclass($1) AS reg', [idx])
    assert.ok(check.rows[0].reg, `expected index ${idx} to exist`)
  }
})

test('server shutdown cancels in-flight runner jobs over open WebSocket before closing sockets', async (t) => {
  const bridge = new Bridge()
  const { app, client, services } = await fixture(t, {
    startWorker: true,
    env: { IDK_MODE: 'self', IDK_ORIGIN: 'http://127.0.0.1:4310' },
    integration: {
      async register(instance, svc) {
        await bridge.attach(instance, svc)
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
    },
  })
  const addr = await app.listen({ host: '127.0.0.1', port: 0 })
  const a = client()
  const owner = await a.signup()
  const p = await a.project()
  const pair = await a.call('POST', '/api/runner/pair')
  assert.equal(pair.statusCode, 200, pair.body)
  const token = pair.json<{ token: string }>().token

  const wsUrl = addr.replace(/^http/, 'ws') + '/api/runner/socket'
  const ws = new WebSocket(wsUrl, {
    headers: { host: '127.0.0.1:4310', authorization: `Bearer ${token}` },
  })
  t.after(() => ws.terminate())
  await once(ws, 'open')
  ws.send(
    JSON.stringify({
      type: 'ready',
      info: {
        protocol: VERSION,
        release: RELEASE,
        label: 'shutdown-test',
        local: false,
        cloud: false,
        search: false,
        providers: [],
      },
    }),
  )
  await wait(50)

  const events: string[] = []
  const started = event()
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw))
    if (msg.type === 'run') {
      events.push('run')
      started.resolve()
    } else if (msg.type === 'cancel') {
      events.push('cancel')
      ws.send(JSON.stringify({ type: 'cancelled', id: msg.id }))
    }
  })
  ws.on('close', () => {
    events.push('close')
  })

  const enqueued = await a.call(
    'POST',
    `/api/projects/${p.id}/runs`,
    job({ via: 'runner', route: { provider: 'compatible', via: 'runner', model: 'fake' } }),
  )
  assert.equal(enqueued.statusCode, 202, enqueued.body)
  const runId = enqueued.json().id
  await started.promise

  await app.close()
  if (!events.includes('close')) await once(ws, 'close')
  assert.deepEqual(events, ['run', 'cancel', 'close'])
  const finalRun = await services.getRun(owner.id, runId)
  assert.equal(finalRun.status, 'unknown')
})

test('uploads sweep isolates per-row purge errors so later rows in the batch are still deleted', async (t) => {
  const { client, sql, config } = await fixture(t)
  const owner = await client().signup()
  const failingId = randomUUID()
  const okId1 = randomUUID()
  const okId2 = randomUUID()
  const deletedKeys: string[] = []
  const silentLog = { error() {} }
  const blobs = new Uploads(
    sql,
    config,
    {
      backend: 'sweep-resilience',
      async put() {},
      async get() {
        throw new Error('unused')
      },
      async delete(key) {
        if (key.endsWith('/' + failingId)) throw new Error('simulated transient delete error')
        deletedKeys.push(key)
      },
    },
    silentLog,
  )
  for (const id of [failingId, okId1, okId2]) {
    await sql.query(
      `INSERT INTO idk_uploads(id,user_id,backend,name,mime_type,size,sha256,status)
      VALUES ($1,$2,'sweep-resilience','f.txt','text/plain',4,'deadbeef','deleting')`,
      [id, owner.id],
    )
  }
  await blobs.sweep()
  assert.equal(deletedKeys.length, 2)
  const remaining = await sql.query('SELECT id,status FROM idk_uploads WHERE user_id=$1', [owner.id])
  assert.deepEqual(remaining.rows, [{ id: failingId, status: 'deleting' }])
})

test('result verification accepts extended outcome fields and jobs/worker handle notCharged and transient heartbeat errors', async (t) => {
  const { limits, version, ticket, explorationId, via } = payload()
  const head = { limits, version, ticket, explorationId, via }
  const buildId = randomUUID()
  const genWithPins = {
    ...generated,
    usage: { input: 10, output: 20, cachedInput: 5, reasoningTokens: 3, durationMs: 250 },
    pinStatuses: [{ id: 'p1', label: 'Keep header', status: 'verified' as const }],
  }
  assert.deepEqual(verifiedOutcome(payload(), genWithPins), genWithPins)
  const buildExtended = {
    build: {
      buildId,
      location: 'local' as const,
      canApply: true,
      diff: '',
      checks: [{ name: 'browser', status: 'passed' as const }],
      changedPaths: ['index.html'],
      screenshots: { desktop: 'data:image/png;base64,AAAA', mobile: 'data:image/png;base64,BBBB' },
      consoleErrors: ['ReferenceError: x is not defined'],
      brokenImages: ['https://example.test/missing.png'],
      a11yViolations: [{ id: 'color-contrast', impact: 'serious', help: 'Ensure contrast', count: 2 }],
    },
  }
  assert.deepEqual(
    verifiedOutcome(
      { ...head, kind: 'build', location: 'local', files: {}, cloudConsent: false },
      buildExtended,
    ),
    buildExtended,
  )
  assert.throws(() =>
    verifiedOutcome(
      { ...head, kind: 'build', location: 'local', files: {}, cloudConsent: false },
      { build: { ...buildExtended.build, changedPaths: ['../escape.txt'] } },
    ),
  )

  // Verify Jobs.finish releases reservations only when notCharged=true AND status='failed'.
  const { client, sql, config } = await fixture(t)
  const a = client()
  const user = await a.signup()
  const p = await a.project()
  const jobs = new Jobs(sql, config.quotas)
  const budget = { scope: 'project' as const, explorationId: 'exp-1', maxTokens: 600, maxCostUsd: 0.02 }
  const preFlight = await jobs.enqueue(user.id, p.id, job({ budget }))
  const lease1 = await jobs.claim()
  assert.equal(lease1?.id, preFlight.id)
  assert.equal(
    await jobs.finish(lease1!, { status: 'failed', logs: [], error: 'runner offline', notCharged: true }),
    true,
  )
  // Full 600 tokens / $0.02 budget is available again!
  const retryRun = await jobs.enqueue(user.id, p.id, job({ budget }))
  const lease2 = await jobs.claim()
  assert.equal(lease2?.id, retryRun.id)
  // Even if notCharged were passed with status='unknown', reservation MUST NOT be released.
  assert.equal(
    await jobs.finish(lease2!, { status: 'unknown', logs: [], error: 'uncertain', notCharged: true }),
    true,
  )
  assert.equal((await a.call('POST', `/api/projects/${p.id}/runs`, job({ budget }))).statusCode, 429)

  // Verify Worker tolerates 2 transient heartbeat DB errors before succeeding, and interrupts on 3 consecutive errors.
  const p2 = await a.project()
  const runOk = await jobs.enqueue(user.id, p2.id, job())
  const originalHeartbeat = jobs.heartbeat.bind(jobs)
  let transientFailures = 2
  jobs.heartbeat = async (lease, logs) => {
    if (transientFailures > 0) {
      transientFailures--
      throw new Error('transient pg connection blip')
    }
    return originalHeartbeat(lease, logs)
  }
  const silentLog = { error() {}, warn() {} }
  const w = new Worker(
    jobs,
    {
      mode: config.mode,
      origin: config.origin,
      sql,
      requireUser: async () => user,
      getOpenRouterKey: async () => undefined,
      getUpload: async () => {
        throw new Error('unused')
      },
      getProject: async () => {
        throw new Error('unused')
      },
      getRun: (u, id) => jobs.get(u, id),
    },
    {
      async register() {},
      async run(ctx) {
        await wait(1900)
        ctx.signal.throwIfAborted()
        return generated
      },
    },
    1,
    silentLog,
  )
  w.start()
  try {
    const deadline = Date.now() + 10_000
    let current = await jobs.get(user.id, runOk.id)
    while (['queued', 'running'].includes(current.status) && Date.now() < deadline) {
      await wait(60)
      current = await jobs.get(user.id, runOk.id)
    }
    assert.equal(current.status, 'succeeded')
    assert.equal(transientFailures, 0)
  } finally {
    await w.stop()
  }
})

test('SSE streams live event: delta frames, supports Last-Event-ID replay, and Bridge caps oversized deltas', async (t) => {
  // Unit-check StreamBus ring buffer cap (512 chunks / 256 KiB), replay, and LISTEN fallback resilience.
  const bus = new StreamBus({
    databaseUrl: 'postgresql://127.0.0.1:1/nonexistent',
    logger: { warn() {}, error() {} },
  })
  await bus.start() // Must never reject on unreachable PG LISTEN target.
  for (let i = 1; i <= 520; i++) {
    bus.pushDelta('run-cap', { text: `t${i}` })
  }
  const capped = bus.replay('run-cap', 0)
  assert.equal(capped.length, 512)
  assert.equal(capped[0].seq, 9)
  assert.equal(capped.at(-1)?.seq, 520)
  assert.deepEqual(
    bus.replay('run-cap', 518).map((c) => c.seq),
    [519, 520],
  )
  // Byte cap (256 KiB): push 25 chunks of 16 KiB each (> 256 KiB) -> oldest evicted.
  for (let i = 0; i < 25; i++) {
    bus.pushDelta('run-bytes', { text: 'a'.repeat(16_384) })
  }
  const byteCapped = bus.replay('run-bytes', 0)
  const totalBytes = byteCapped.reduce((acc, c) => acc + Buffer.byteLength(c.text ?? ''), 0)
  assert.ok(totalBytes <= 256 * 1024, `expected <= 256 KiB, got ${totalBytes}`)
  assert.ok(byteCapped.length >= 1 && byteCapped.length <= 16)
  await bus.close()

  // End-to-end SSE streaming + Last-Event-ID replay over real HTTP.
  const firstClientReady = event()
  const afterReplayDelta = event()
  const finishRun = event()
  t.after(() => {
    firstClientReady.resolve()
    afterReplayDelta.resolve()
    finishRun.resolve()
  })
  const waitBarrier = (barrier: Promise<void>, signal: AbortSignal) =>
    signal.aborted ? Promise.resolve() : Promise.race([barrier, once(signal, 'abort').then(() => {})])
  const { app, client, services } = await fixture(t, {
    startWorker: true,
    integration: {
      async register() {},
      async run(ctx) {
        ctx.onStream?.({ text: 'chunk-1 ' })
        ctx.onStream?.({ reasoning: 'think-2' })
        await waitBarrier(firstClientReady.promise, ctx.signal)
        ctx.signal.throwIfAborted()
        ctx.onStream?.({ text: 'chunk-3 ' })
        await waitBarrier(afterReplayDelta.promise, ctx.signal)
        ctx.signal.throwIfAborted()
        ctx.onStream?.({ text: 'chunk-4' })
        await waitBarrier(finishRun.promise, ctx.signal)
        ctx.signal.throwIfAborted()
        return generated
      },
    },
  })
  const a = client()
  const owner = await a.signup()
  const p = await a.project()
  const url = await app.listen({ host: '127.0.0.1', port: 0 })

  const submitted = await a.call('POST', `/api/projects/${p.id}/runs`, job())
  assert.equal(submitted.statusCode, 202, submitted.body)
  const runId = submitted.json().id as string
  await untilRun(services, owner.id, runId, 'running')

  type SseFrame = { id?: string; event?: string; data: string }
  function openSse(path: string, extraHeaders: Record<string, string> = {}) {
    const frames: SseFrame[] = []
    let buffer = ''
    let ended = false
    let resRef: import('node:http').IncomingMessage | undefined
    const req = request(
      url + path,
      { headers: { host: 'idk.test', cookie: a.cookie(), origin: 'https://idk.test', ...extraHeaders } },
      (res) => {
        resRef = res
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          buffer += chunk
          for (;;) {
            const sep = buffer.indexOf('\n\n')
            if (sep === -1) break
            const raw = buffer.slice(0, sep)
            buffer = buffer.slice(sep + 2)
            if (!raw.trim() || raw.startsWith(':')) continue
            const frame: SseFrame = { data: '' }
            for (const line of raw.split('\n')) {
              if (line.startsWith('id: ')) frame.id = line.slice(4)
              else if (line.startsWith('event: ')) frame.event = line.slice(7)
              else if (line.startsWith('data: ')) frame.data += (frame.data ? '\n' : '') + line.slice(6)
            }
            frames.push(frame)
          }
        })
        res.on('end', () => {
          ended = true
        })
      },
    )
    req.on('error', () => {})
    req.end()
    const waitForFrames = async (pred: (f: SseFrame[]) => boolean, label: string) => {
      const deadline = Date.now() + 10_000
      while (!pred(frames) && Date.now() < deadline) await wait(25)
      assert.ok(pred(frames), `timed out waiting for ${label}: ${JSON.stringify(frames)}`)
    }
    const waitEnd = async () => {
      const deadline = Date.now() + 10_000
      while (!ended && Date.now() < deadline) await wait(25)
      assert.equal(ended, true, 'SSE stream did not close on terminal status')
    }
    const close = () => {
      resRef?.destroy()
      req.destroy()
    }
    return { frames, waitForFrames, waitEnd, close }
  }

  // First client connects, gets snapshot + replayed deltas 1 & 2, then live delta 3.
  const firstStream = openSse(`/api/runs/${runId}/events?view=progress`)
  t.after(() => firstStream.close())
  await firstStream.waitForFrames(
    (fs) => fs.filter((f) => f.event === 'delta').length >= 2,
    'initial replayed deltas',
  )
  firstClientReady.resolve()
  await firstStream.waitForFrames((fs) => fs.filter((f) => f.event === 'delta').length >= 3, 'live delta 3')
  const firstDeltas = firstStream.frames
    .filter((f) => f.event === 'delta')
    .map((f) => ({ eventId: f.id, ...JSON.parse(f.data) }))
  assert.deepEqual(firstDeltas, [
    { eventId: '1', id: runId, seq: 1, text: 'chunk-1 ' },
    { eventId: '2', id: runId, seq: 2, reasoning: 'think-2' },
    { eventId: '3', id: runId, seq: 3, text: 'chunk-3 ' },
  ])
  firstStream.close()

  // Emit delta 4 while client is disconnected, then reconnect with Last-Event-ID: 2.
  afterReplayDelta.resolve()
  await wait(80)
  const reconnected = openSse(`/api/runs/${runId}/events?view=progress`, { 'last-event-id': '2' })
  t.after(() => reconnected.close())
  await reconnected.waitForFrames(
    (fs) => fs.filter((f) => f.event === 'delta').length >= 2,
    'replayed deltas 3 & 4',
  )
  const replayed = reconnected.frames
    .filter((f) => f.event === 'delta')
    .map((f) => ({ eventId: f.id, ...JSON.parse(f.data) }))
  assert.deepEqual(replayed, [
    { eventId: '3', id: runId, seq: 3, text: 'chunk-3 ' },
    { eventId: '4', id: runId, seq: 4, text: 'chunk-4' },
  ])

  // Finish the run and confirm terminal full snapshot arrives immediately and closes the stream.
  finishRun.resolve()
  await reconnected.waitEnd()
  const lastSnapshot = reconnected.frames.filter((f) => !f.event).at(-1)
  assert.ok(lastSnapshot)
  const finalPayload = JSON.parse(lastSnapshot.data)
  assert.equal(finalPayload.status, 'succeeded')
  assert.deepEqual(finalPayload.result, generated)

  // Verify Bridge handles runner delta frames safely and caps text/reasoning at 16_384 chars.
  const bridge = new Bridge()
  const receivedDeltas: Array<{ text?: string; reasoning?: string }> = []
  const bridgeFixture = await fixture(t, {
    startWorker: true,
    env: { IDK_MODE: 'self', IDK_ORIGIN: 'http://127.0.0.1:4310' },
    integration: {
      async register(instance, svc) {
        await bridge.attach(instance, svc)
      },
      async run(ctx, raw) {
        return bridge.run(
          { user: ctx.userId, project: ctx.projectId, payload: raw as Payload, uploads: [] },
          ctx.signal,
          ctx.log,
          (delta) => {
            receivedDeltas.push(delta)
            ctx.onStream?.(delta)
          },
        )
      },
      close() {
        bridge.close()
      },
    },
  })
  const bAddr = await bridgeFixture.app.listen({ host: '127.0.0.1', port: 0 })
  const ba = bridgeFixture.client()
  const bOwner = await ba.signup()
  const bp = await ba.project()
  const pair = await ba.call('POST', '/api/runner/pair')
  const token = pair.json<{ token: string }>().token
  const ws = new WebSocket(bAddr.replace(/^http/, 'ws') + '/api/runner/socket', {
    headers: { host: '127.0.0.1:4310', authorization: `Bearer ${token}` },
  })
  t.after(() => ws.terminate())
  await once(ws, 'open')
  ws.send(
    JSON.stringify({
      type: 'ready',
      info: {
        protocol: VERSION,
        release: RELEASE,
        label: 'delta-cap-test',
        local: false,
        cloud: false,
        search: false,
        providers: [],
      },
    }),
  )
  await wait(50)
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw))
    if (msg.type === 'run') {
      ws.send(
        JSON.stringify({
          type: 'delta',
          id: msg.id,
          seq: 1,
          text: 'X'.repeat(20_000),
          reasoning: 'R'.repeat(20_000),
        }),
      )
      ws.send(JSON.stringify({ type: 'done', id: msg.id, result: generated }))
    }
  })
  const enq = await ba.call(
    'POST',
    `/api/projects/${bp.id}/runs`,
    job({ via: 'runner', route: { provider: 'compatible', via: 'runner', model: 'fake' } }),
  )
  assert.equal(enq.statusCode, 202, enq.body)
  await untilRun(bridgeFixture.services, bOwner.id, enq.json().id, 'succeeded')
  assert.equal(receivedDeltas.length, 1)
  assert.equal(receivedDeltas[0].text?.length, 16_384)
  assert.equal(receivedDeltas[0].reasoning?.length, 16_384)
})

test('idk_user_usage tracks incremental quotas with rollback, size_bytes trigger, starred lock avoidance, and dbPoolMax', async (t) => {
  // Verify dbPoolMax config defaults and validation.
  const cfgDir = join(root, 'pool-cfg')
  const defCfg = await serverConfig({ IDK_DATA_DIR: cfgDir })
  assert.equal(defCfg.dbPoolMax, 16)
  const scaledCfg = await serverConfig({ IDK_DATA_DIR: cfgDir, IDK_WORKERS: '10' })
  assert.equal(scaledCfg.dbPoolMax, 30)
  const cappedCfg = await serverConfig({ IDK_DATA_DIR: cfgDir, IDK_WORKERS: '20' })
  assert.equal(cappedCfg.dbPoolMax, 40)
  const customCfg = await serverConfig({ IDK_DATA_DIR: cfgDir, IDK_DB_POOL_MAX: '75' })
  assert.equal(customCfg.dbPoolMax, 75)
  await assert.rejects(serverConfig({ IDK_DATA_DIR: cfgDir, IDK_DB_POOL_MAX: '101' }), /IDK_DB_POOL_MAX/)

  const { client, sql, config } = await fixture(t, { env: { IDK_HISTORY_MB: '20' } })
  const a = client()
  const owner = await a.signup()
  const p = await a.project()
  const path = `/api/projects/${p.id}`

  const readUsageRow = async () => {
    const q = await sql.query(
      'SELECT projects_bytes, checkpoints_bytes, runs_bytes FROM idk_user_usage WHERE user_id=$1',
      [owner.id],
    )
    assert.equal(q.rowCount, 1)
    return {
      projectsBytes: Number(q.rows[0].projects_bytes),
      checkpointsBytes: Number(q.rows[0].checkpoints_bytes),
      runsBytes: Number(q.rows[0].runs_bytes),
    }
  }
  const assertMatchesReconciled = async (label: string) => {
    const incremental = await readUsageRow()
    const reconciled = await reconcileUserUsage(sql, owner.id)
    assert.deepEqual(incremental, reconciled, `usage mismatch after ${label}`)
  }

  await assertMatchesReconciled('project create')

  // Update project via PUT and PATCH.
  const putRes = await a.call('PUT', path, {
    title: 'Updated',
    revision: 1,
    state: {
      version: 1,
      rounds: [{ id: 'r1', goal: '테스트 목표', candidates: [] }],
      pad: 'z'.repeat(20_000),
    },
  })
  assert.equal(putRes.statusCode, 200, putRes.body)
  await assertMatchesReconciled('project PUT')

  const patchRes = await a.call('PATCH', path, {
    title: 'Patched',
    revision: 2,
    receipt: randomUUID(),
    edits: [{ op: 'set', path: ['draft'], value: 'd'.repeat(5_000) }],
  })
  assert.equal(patchRes.statusCode, 200, patchRes.body)
  await assertMatchesReconciled('project PATCH')

  // Create and delete checkpoint.
  const cpRes = await a.call('POST', `${path}/checkpoints`, { name: 'snap', revision: 3 })
  assert.equal(cpRes.statusCode, 201, cpRes.body)
  await assertMatchesReconciled('checkpoint create')

  const cpDel = await a.call('DELETE', `${path}/checkpoints/${cpRes.json().id}`)
  assert.equal(cpDel.statusCode, 204)
  await assertMatchesReconciled('checkpoint delete')

  // Enqueue and finish a run; verify size_bytes trigger populated size_bytes and usage matches.
  const jobs = new Jobs(sql, config.quotas)
  const run1 = await jobs.enqueue(owner.id, p.id, job())
  const sizeRow = await sql.query('SELECT size_bytes FROM idk_runs WHERE id=$1', [run1.id])
  assert.ok(Number(sizeRow.rows[0].size_bytes) > 0, 'size_bytes trigger should populate size_bytes')
  await assertMatchesReconciled('run enqueue')

  const lease1 = await jobs.claim()
  assert.equal(lease1?.id, run1.id)
  assert.equal(await jobs.finish(lease1!, { status: 'succeeded', logs: ['line-1'], result: generated }), true)
  const sizeAfter = await sql.query('SELECT size_bytes FROM idk_runs WHERE id=$1', [run1.id])
  assert.ok(Number(sizeAfter.rows[0].size_bytes) > Number(sizeRow.rows[0].size_bytes))
  await assertMatchesReconciled('run finish')

  // Enqueue and cancel a queued run.
  const run2 = await jobs.enqueue(owner.id, p.id, job())
  await assertMatchesReconciled('run2 enqueue')
  await jobs.cancel(owner.id, run2.id)
  await assertMatchesReconciled('run2 cancel')

  // Verify over-quota rollback leaves idk_user_usage completely unchanged!
  const tightFixture = await fixture(t, { env: { IDK_HISTORY_MB: '1' } })
  const ta = tightFixture.client()
  const tOwner = await ta.signup()
  const tp = await ta.project()
  const beforeTight = (
    await tightFixture.sql.query(
      'SELECT projects_bytes, checkpoints_bytes, runs_bytes FROM idk_user_usage WHERE user_id=$1',
      [tOwner.id],
    )
  ).rows[0]
  const rejected = await ta.call('PUT', `/api/projects/${tp.id}`, {
    title: 'too-big',
    revision: 1,
    state: { version: 1, rounds: [], huge: 'x'.repeat(1024 * 1024 + 100) },
  })
  assert.equal(rejected.statusCode, 429)
  const afterTight = (
    await tightFixture.sql.query(
      'SELECT projects_bytes, checkpoints_bytes, runs_bytes FROM idk_user_usage WHERE user_id=$1',
      [tOwner.id],
    )
  ).rows[0]
  assert.deepEqual(afterTight, beforeTight)

  // Verify PATCH /api/projects/:id/filing { starred } does NOT lock idk_users FOR UPDATE.
  const lockClient = await sql.connect()
  try {
    await lockClient.query('BEGIN')
    await lockClient.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [owner.id])
    const starRes = await Promise.race([
      a.call('PATCH', `${path}/filing`, { starred: true }),
      wait(2_000).then(() => 'timed_out' as const),
    ])
    if (starRes === 'timed_out') {
      throw new Error('starred update should not wait on idk_users row lock')
    }
    assert.equal(starRes.statusCode, 200)
    assert.equal(starRes.json().starred, true)
    await lockClient.query('ROLLBACK')
  } finally {
    lockClient.release()
  }

  // Delete project (with runs) and verify cascaded usage drops to 0.
  const trashed = await a.call('PATCH', `${path}/filing`, { bucket: 'trash', revision: 3 })
  assert.equal(trashed.statusCode, 200)
  const deleted = await a.call('DELETE', path, { revision: trashed.json().revision })
  assert.equal(deleted.statusCode, 204)
  assert.deepEqual(await readUsageRow(), { projectsBytes: 0, checkpointsBytes: 0, runsBytes: 0 })
  await assertMatchesReconciled('project delete cascade')
})

test('cursor pagination works on GET /api/projects, GET /api/uploads, and POST /api/find while preserving default behavior', async (t) => {
  const { client } = await fixture(t)
  const a = client()
  await a.signup()

  // 1. GET /api/projects pagination
  const createdProjects: Array<{ id: string; title: string }> = []
  for (let i = 0; i < 5; i++) {
    const r = await a.call('POST', '/api/projects', {
      title: `Pagination Project ${i}`,
      state: {
        version: 1,
        rounds: [
          {
            id: `r-${i}`,
            goal: `Pagination Goal ${i}`,
            candidates: [{ id: `c-${i}`, notes: `Pagination Note ${i}` }],
          },
        ],
      },
    })
    assert.equal(r.statusCode, 201, r.body)
    createdProjects.push(r.json())
  }

  const allProjects = (await a.call('GET', '/api/projects')).json()
  assert.equal(allProjects.projects.length, 5)
  assert.equal('nextCursor' in allProjects, false)

  const pagedProjectIds: string[] = []
  let pCursor: string | undefined
  for (;;) {
    const qs = pCursor ? `?limit=2&cursor=${encodeURIComponent(pCursor)}` : '?limit=2'
    const res = await a.call('GET', '/api/projects' + qs)
    assert.equal(res.statusCode, 200, res.body)
    const body = res.json()
    assert.ok(body.projects.length <= 2)
    for (const proj of body.projects) pagedProjectIds.push(proj.id)
    pCursor = body.nextCursor
    if (!pCursor) break
  }
  assert.deepEqual(
    pagedProjectIds,
    allProjects.projects.map((p: { id: string }) => p.id),
  )
  assert.equal((await a.call('GET', '/api/projects?cursor=not-valid-base64')).statusCode, 400)

  // 2. GET /api/uploads pagination
  for (let i = 0; i < 5; i++) {
    const file = upload(`payload-${i}`, `file-${i}.txt`, 'text/plain')
    const r = await a.call('POST', '/api/uploads', file.body, file.headers)
    assert.equal(r.statusCode, 201, r.body)
  }
  const allUploads = (await a.call('GET', '/api/uploads')).json()
  assert.equal(allUploads.uploads.length, 5)
  assert.equal('nextCursor' in allUploads, false)

  const pagedUploadIds: string[] = []
  let uCursor: string | undefined
  for (;;) {
    const qs = uCursor ? `?limit=2&cursor=${encodeURIComponent(uCursor)}` : '?limit=2'
    const res = await a.call('GET', '/api/uploads' + qs)
    assert.equal(res.statusCode, 200, res.body)
    const body = res.json()
    assert.ok(body.uploads.length <= 2)
    for (const u of body.uploads) pagedUploadIds.push(u.id)
    uCursor = body.nextCursor
    if (!uCursor) break
  }
  assert.deepEqual(
    pagedUploadIds,
    allUploads.uploads.map((u: { id: string }) => u.id),
  )
  assert.equal((await a.call('GET', '/api/uploads?cursor=bad-cursor')).statusCode, 400)

  // 3. POST /api/find pagination across title matches (pos=0) and catalog entry matches (pos>0)
  const allFound = (await a.call('POST', '/api/find', { q: 'Pagination' })).json()
  // 5 titles + 5 rounds + 5 candidates = 15 matches
  assert.equal(allFound.items.length, 15)
  assert.equal(allFound.more, false)
  assert.equal('nextCursor' in allFound, false)

  const pagedFound: Array<{ id: string; label: string; roundId: string | null; candidateId: string | null }> =
    []
  let fCursor: string | undefined
  let pages = 0
  for (;;) {
    const res = await a.call('POST', '/api/find', {
      q: 'Pagination',
      limit: 4,
      ...(fCursor ? { cursor: fCursor } : {}),
    })
    assert.equal(res.statusCode, 200, res.body)
    const body = res.json()
    pages++
    assert.ok(body.items.length <= 4)
    pagedFound.push(...body.items)
    if (body.more) {
      assert.ok(typeof body.nextCursor === 'string' && body.nextCursor.length > 0)
      fCursor = body.nextCursor
    } else {
      assert.equal('nextCursor' in body, false)
      break
    }
  }
  assert.equal(pages, 4)
  assert.deepEqual(pagedFound, allFound.items)
  assert.equal((await a.call('POST', '/api/find', { q: 'Pagination', cursor: 'bad-cursor' })).statusCode, 400)
})
