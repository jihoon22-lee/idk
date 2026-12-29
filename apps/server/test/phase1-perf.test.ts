import { after, before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Pool } from 'pg'
import { WebSocket } from 'ws'
import { VERSION, type Payload } from '@idk/contracts'
import { startPostgres, type TestCluster } from './cluster.ts'
import { createServer, type ServerOptions } from '../src/app.ts'
import { Bridge } from '../src/bridge.ts'
import { serverConfig } from '../src/config.ts'
import type { Integration } from '../src/ports.ts'
import { StreamBus } from '../src/stream-bus.ts'

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-phase1-perf-'))
})
after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

async function fixture(
  t: TestContext,
  options: Partial<Omit<ServerOptions, 'config' | 'pool'>> & { env?: NodeJS.ProcessEnv } = {},
) {
  const schema = 'p1_' + randomUUID().replaceAll('-', '')
  const dataDir = join(root, schema)
  const config = await serverConfig({
    IDK_DATA_DIR: dataDir,
    IDK_WEB_DIR: '-',
    IDK_MODE: 'public',
    IDK_SECRET: 'Q'.repeat(32),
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
  const { app, services, jobs, streamBus } = await createServer({
    integration: defaultIntegration,
    startWorker: false,
    ...options,
    config,
    pool: sql,
  })
  t.after(async () => {
    await app.close()
    await sql.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {})
    await sql.end()
  })
  return { app, services, jobs, streamBus, sql, config }
}

async function signup(
  app: Awaited<ReturnType<typeof createServer>>['app'],
  email = 'u@example.test',
  password = 'valid-passphrase-123',
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: {
      'x-idk-request': '1',
      origin: 'https://idk.test',
      host: 'idk.test',
      'x-forwarded-proto': 'https',
    },
    payload: { email, password },
  })
  assert.equal(res.statusCode, 200)
  const cookie = res.cookies.find((c) => c.name === 'idk_session')
  assert.ok(cookie)
  const body = res.json() as { user: { id: string; email: string } }
  return {
    user: body.user,
    headers: {
      cookie: `idk_session=${cookie.value}`,
      'x-idk-request': '1',
      'x-idk-account': body.user.id,
      origin: 'https://idk.test',
      host: 'idk.test',
      'x-forwarded-proto': 'https',
    },
  }
}

function makeState(title: string, extraText = '') {
  return {
    version: 1 as const,
    active: 'r1',
    rounds: [
      {
        id: 'r1',
        createdAt: new Date().toISOString(),
        action: 'new' as const,
        goal: title + ' ' + extraText,
        change: '',
        format: 'document' as const,
        strategy: 'varied' as const,
        parents: [],
        candidates: [
          {
            id: 'c1',
            angle: 'alpha_100%_angle',
            content: {
              title: 'Alpha Special_50% Card',
              summary: 'Summary ' + extraText,
              markdown: '# ' + title + '\n' + extraText,
              parts: [],
              sources: [],
              files: {},
            },
          },
        ],
        pins: [],
        excluded: [],
        decisions: [],
        context: [],
        blind: false,
        uploads: [],
        urls: [],
        search: false,
      },
    ],
    settings: {
      location: 'local' as const,
      via: 'server' as const,
      strategy: 'varied' as const,
      count: 1,
      blind: false,
      roles: {},
      alternatives: [],
      timeoutSec: 60,
      autoPersonalize: false,
    },
    pins: [],
    excluded: [],
    decisions: [],
    context: [],
    selection: [],
    draft: '',
  }
}

test('normalized idk_project_search powers /api/find with escaped LIKE wildcards and ETag 304 on projects', async (t) => {
  const { app } = await fixture(t)
  const { headers } = await signup(app)
  const bigPadding = 'x'.repeat(2500)
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers,
    payload: { title: 'Phase1 Searchable', state: makeState('Phase1 Searchable', bigPadding) },
  })
  assert.equal(created.statusCode, 201, created.body)
  const project = created.json() as { id: string; revision: number }

  // Literal wildcard characters (% and _) must be escaped rather than matching everything
  const literalHit = await app.inject({
    method: 'POST',
    url: '/api/find',
    headers,
    payload: { q: 'special_50%' },
  })
  assert.equal(literalHit.statusCode, 200, literalHit.body)
  const literalBody = literalHit.json() as { items: { id: string; candidateId?: string }[] }
  assert.ok(
    literalBody.items.some((m) => m.id === project.id && m.candidateId === 'c1'),
    'expected candidate match, got ' + JSON.stringify(literalBody),
  )

  const bogusWildcard = await app.inject({
    method: 'POST',
    url: '/api/find',
    headers,
    payload: { q: 'specialX50%' },
  })
  assert.equal(bogusWildcard.statusCode, 200)
  assert.equal((bogusWildcard.json() as { items: unknown[] }).items.length, 0)

  // ETag + 304 on GET /api/projects/:id + compression on large JSON
  const firstGet = await app.inject({
    method: 'GET',
    url: `/api/projects/${project.id}`,
    headers: { ...headers, 'accept-encoding': 'br, gzip' },
  })
  assert.equal(firstGet.statusCode, 200)
  const etag = firstGet.headers.etag
  assert.equal(etag, `W/"v${project.revision}"`)
  assert.ok(
    firstGet.headers['content-encoding'] === 'br' || firstGet.headers['content-encoding'] === 'gzip',
    'expected compressed project response, got ' + String(firstGet.headers['content-encoding']),
  )

  const cachedGet = await app.inject({
    method: 'GET',
    url: `/api/projects/${project.id}`,
    headers: { ...headers, 'if-none-match': String(etag) },
  })
  assert.equal(cachedGet.statusCode, 304)

  // Auth/session routes must set no-transform and never compress (BREACH protection)
  const authRes = await app.inject({
    method: 'GET',
    url: '/api/session',
    headers: { ...headers, 'accept-encoding': 'br, gzip' },
  })
  assert.equal(authRes.statusCode, 200)
  assert.match(String(authRes.headers['cache-control'] ?? ''), /no-transform/)
  assert.equal(authRes.headers['content-encoding'], undefined)
})

test('StreamBus propagates >6KB UTF-8 deltas across instances via chunked pg_notify and revokes runners', async (t) => {
  const schema = 'p1bus_' + randomUUID().replaceAll('-', '')
  const sql = new Pool({ connectionString: pg.databaseUrl, options: '-csearch_path=' + schema })
  await sql.query(`CREATE SCHEMA ${schema}`)
  const busA = new StreamBus({ databaseUrl: pg.databaseUrl, pool: sql })
  const receivedDeltas: string[] = []
  const revokedUsers: string[] = []
  const busB = new StreamBus({
    databaseUrl: pg.databaseUrl,
    pool: sql,
    onRunnerRevoke: (userId) => revokedUsers.push(userId),
  })
  t.after(async () => {
    await Promise.all([busA.close(), busB.close()])
    await sql.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {})
    await sql.end()
  })

  await Promise.all([busA.start(), busB.start()])
  assert.equal(busA.isListening(), true)
  assert.equal(busB.isListening(), true)

  const runId = 'run-' + randomUUID()
  const projectId = 'proj-' + randomUUID()
  const unsub = busB.subscribeProject(projectId, (id, ev) => {
    if (id === runId && ev.kind === 'delta' && ev.chunk.text) receivedDeltas.push(ev.chunk.text)
  })
  t.after(unsub)

  // >12 KiB of multi-byte Korean text (exceeds PostgreSQL 8,000-byte pg_notify limit)
  const payloadText = '한글스트림청크테스트🚀'.repeat(400)
  busA.pushDelta(runId, { text: payloadText }, projectId)
  busA.publishRunnerRevoke('user-42')

  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if (receivedDeltas.join('') === payloadText && revokedUsers.includes('user-42')) break
    await wait(30)
  }
  assert.equal(receivedDeltas.join(''), payloadText)
  assert.deepEqual(revokedUsers, ['user-42'])
})

test('jobs.claim routes runner jobs to the instance owning that user runner connection', async (t) => {
  const { app, jobs, sql } = await fixture(t)
  const { user, headers } = await signup(app)
  const proj = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers,
      payload: { title: 'Runner Cluster', state: makeState('Runner Cluster') },
    })
  ).json() as { id: string }

  // Simulate user's runner being connected to instance-A
  await sql.query(
    `INSERT INTO idk_runners(user_id, digest, connected_instance, connected_at)
     VALUES ($1, $2, $3, NOW())`,
    [user.id, 'hash-' + randomUUID(), 'instance-A'],
  )

  const payload: Payload = {
    version: VERSION,
    kind: 'generate',
    ticket: 't-runner-1',
    explorationId: 'r1',
    via: 'runner',
    limits: { timeoutSec: 60 },
    route: { via: 'runner', provider: 'openai', model: 'gpt-4.1-mini' },
    goal: 'test',
    change: '',
    action: 'new',
    format: 'document',
    strategy: 'single',
    angle: 'a',
    role: 'planner',
    count: 1,
    pins: [],
    excluded: [],
    decisions: [],
    context: [],
    uploads: [],
    parents: [],
    urls: [],
    search: false,
  }
  const created = await app.inject({
    method: 'POST',
    url: `/api/projects/${proj.id}/runs`,
    headers,
    payload: { payload, idempotencyKey: 't-runner-1' },
  })
  assert.equal(created.statusCode, 202, created.body)

  // instance-B must NOT claim a runner job whose runner is connected to instance-A
  const wrongClaim = await jobs.claim('instance-B')
  assert.equal(wrongClaim, undefined)

  // instance-A claims it immediately
  const rightClaim = await jobs.claim('instance-A')
  assert.ok(rightClaim)
  assert.equal(rightClaim.userId, user.id)
})

test('multiplexed GET /api/projects/:id/events streams deltas from 6 concurrent runs on one SSE connection', async (t) => {
  const { app, streamBus } = await fixture(t)
  const { headers } = await signup(app)
  const proj = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers,
      payload: { title: 'Mux SSE', state: makeState('Mux SSE') },
    })
  ).json() as { id: string }

  const runIds: string[] = []
  for (let i = 0; i < 6; i++) {
    const payload: Payload = {
      version: VERSION,
      kind: 'generate',
      ticket: `mux-${i}`,
      explorationId: 'r1',
      via: 'server',
      limits: { timeoutSec: 60 },
      route: { via: 'server', provider: 'openai', model: 'gpt-4.1-mini' },
      goal: 'mux test',
      change: '',
      action: 'new',
      format: 'document',
      strategy: 'varied',
      angle: `angle-${i}`,
      role: 'planner',
      count: 6,
      pins: [],
      excluded: [],
      decisions: [],
      context: [],
      uploads: [],
      parents: [],
      urls: [],
      search: false,
    }
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${proj.id}/runs`,
      headers,
      payload: { payload, idempotencyKey: `mux-${i}` },
    })
    assert.equal(res.statusCode, 202, res.body)
    runIds.push((res.json() as { id: string }).id)
  }

  const { get } = await import('node:http')
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const seenRuns = new Set<string>()
  await new Promise<void>((resolve, reject) => {
    const req = get(
      `${address}/api/projects/${proj.id}/events?view=progress`,
      {
        headers: {
          cookie: headers.cookie,
          accept: 'text/event-stream',
          host: 'idk.test',
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error('Expected 200 SSE status, got ' + String(res.statusCode)))
          res.resume()
          return
        }
        let buf = ''
        const timer = setTimeout(() => {
          req.destroy()
          resolve()
        }, 5_000)
        // Emit live deltas across all 6 runs shortly after SSE subscribes
        setTimeout(() => {
          for (let i = 0; i < runIds.length; i++) {
            streamBus.pushDelta(runIds[i]!, { text: `chunk-${i}` }, proj.id)
          }
        }, 100)
        res.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8')
          const parts = buf.split('\n\n')
          buf = parts.pop() ?? ''
          for (const block of parts) {
            if (!block.includes('event: delta')) continue
            const dataLine = block.split('\n').find((l) => l.startsWith('data: '))
            if (!dataLine) continue
            const parsed = JSON.parse(dataLine.slice(6)) as { id?: string; text?: string }
            if (parsed.id && parsed.text?.startsWith('chunk-')) seenRuns.add(parsed.id)
          }
          if (seenRuns.size >= 6) {
            clearTimeout(timer)
            req.destroy()
            resolve()
          }
        })
        res.on('error', () => {
          clearTimeout(timer)
          resolve()
        })
      },
    )
    req.on('error', (err) => {
      if (seenRuns.size >= 6) resolve()
      else reject(err)
    })
  })
  assert.equal(seenRuns.size, 6, 'expected deltas from all 6 concurrent runs on 1 SSE stream')
})

test('runner WebSocket tracks connected_instance and closes remote socket on revoke broadcast', async (t) => {
  let bridge: Bridge | undefined
  const { app, streamBus, sql, config } = await fixture(t, {
    integration: {
      async register(fastify, services, bus) {
        bridge = new Bridge()
        bridge.attach(fastify, services, bus)
      },
      async run() {
        return {
          artifact: { title: 'Ok', summary: '', markdown: 'ok', parts: [], sources: [], files: {} },
        }
      },
    },
  })
  const { user, headers } = await signup(app)
  const pairRes = await app.inject({ method: 'POST', url: '/api/runner/pair', headers })
  assert.equal(pairRes.statusCode, 200, pairRes.body)
  const { token } = pairRes.json() as { token: string }

  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const wsUrl = address.replace('http://', 'ws://') + '/api/runner/socket'
  const ws = new WebSocket(wsUrl, {
    headers: { authorization: `Bearer ${token}`, host: new URL(config.origin).host },
  })
  const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)))
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  ws.send(
    JSON.stringify({
      type: 'ready',
      info: {
        protocol: VERSION,
        label: 'local-test',
        providers: [],
        local: true,
        cloud: false,
        search: false,
      },
    }),
  )
  const deadline = Date.now() + 3_000
  let connectedInstance: string | null = null
  while (Date.now() < deadline) {
    const row = (
      await sql.query<{ connected_instance: string | null }>(
        'SELECT connected_instance FROM idk_runners WHERE user_id = $1',
        [user.id],
      )
    ).rows[0]
    if (row?.connected_instance) {
      connectedInstance = row.connected_instance
      break
    }
    await wait(30)
  }
  assert.equal(connectedInstance, streamBus.instanceId)

  // Simulate another instance revoking this runner via Bridge.revokeLocal
  assert.ok(bridge)
  bridge.revokeLocal(user.id)
  const code = await closed
  assert.equal(code, 4001)
})
