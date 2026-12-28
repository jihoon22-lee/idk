import { after, before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { request, createServer as httpServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { once } from 'node:events'
import { Pool } from 'pg'
import type { HTTPMethods } from 'fastify'
import { jobSchema, type Generation } from '@idk/contracts'
import { startPostgres, type TestCluster } from './cluster.ts'
import { createServer, type ServerOptions } from '../src/app.ts'
import { serverConfig } from '../src/config.ts'
import { migrate } from '../src/database.ts'
import { Jobs } from '../src/jobs.ts'
import { s3Backend, Uploads } from '../src/uploads.ts'
import type { Run, Integration } from '../src/ports.ts'
import { logLine } from '../src/worker.ts'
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
