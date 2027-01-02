import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pool } from 'pg'
import { VERSION } from '@idk/contracts'
import { startPostgres, type TestCluster } from './cluster.ts'
import { createServer } from '../src/app.ts'
import { serverConfig } from '../src/config.ts'
import { makeIntegration } from '../src/integration.ts'
import { StreamBus } from '../src/stream-bus.ts'

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-v04-'))
})

after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

test('Migration v13 creates idk_a2a_agents and idk_run_events, /api/mcp-app-shell enforces opaque sandbox CSP, and reserve() covers critique/synthesize/elicit', async (t) => {
  const cfg = await serverConfig({
    IDK_MODE: 'self',
    IDK_ORIGIN: 'http://127.0.0.1:4310',
    IDK_WEB_DIR: '-',
    DATABASE_URL: pg.databaseUrl,
    IDK_DATA_DIR: root,
    IDK_SECRET: 'test-secret-0123456789abcdef0123456789',
  })
  const { app, jobs, services, streamBus } = await createServer({
    config: cfg,
    integration: makeIntegration({}),
    startWorker: false,
  })
  t.after(async () => {
    await app.close()
  })

  // Verify v13 tables exist
  const tables = await services.sql.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema='public' AND table_name IN ('idk_a2a_agents','idk_run_events')`,
  )
  assert.deepEqual(tables.rows.map((r) => r.table_name).sort(), ['idk_a2a_agents', 'idk_run_events'])

  // Verify /api/mcp-app-shell headers & ETag 304
  const shellRes = await app.inject({
    method: 'GET',
    url: '/api/mcp-app-shell',
    headers: { host: '127.0.0.1:4310' },
  })
  assert.equal(shellRes.statusCode, 200)
  const csp = String(shellRes.headers['content-security-policy'] ?? '')
  assert.ok(csp.includes("connect-src 'none'"))
  assert.ok(csp.includes('sandbox allow-scripts allow-forms'))
  const etag = shellRes.headers.etag
  assert.ok(etag)
  const notModified = await app.inject({
    method: 'GET',
    url: '/api/mcp-app-shell',
    headers: { host: '127.0.0.1:4310', 'if-none-match': String(etag) },
  })
  assert.equal(notModified.statusCode, 304)

  // Seed user + project to test reserve() billing for critique/synthesize/elicit and StreamBus spill
  const userId = randomUUID()
  const projectId = randomUUID()
  await services.sql.query('INSERT INTO idk_users(id,email,password_hash) VALUES($1,$2,$3)', [
    userId,
    'v04@example.com',
    'hash',
  ])
  await services.sql.query('INSERT INTO idk_projects(id,user_id,title,state) VALUES($1,$2,$3,$4::jsonb)', [
    projectId,
    userId,
    'v04 test',
    JSON.stringify({ version: 1, rounds: [] }),
  ])

  const makePayload = (kind: 'critique' | 'synthesize' | 'elicit', maxTokens: number) => ({
    version: VERSION,
    kind,
    ticket: randomUUID(),
    explorationId: randomUUID(),
    via: 'server',
    limits: { timeoutSec: 60, maxTokens },
    budget: { scope: 'project', explorationId: randomUUID(), maxTokens: 1000 },
    route: { provider: 'openai', model: 'gpt-4.1-mini', via: 'server' },
    goal: '예산 테스트',
    change: '',
    action: kind,
    format: 'app',
    strategy: 'single',
    angle: '테스트',
    role: 'reviewer',
    count: 1,
    pins: [],
    excluded: [],
    decisions: [],
    context: [],
    uploads: [],
    parents: [],
    urls: [],
    search: false,
  })

  const critiqueRun = await jobs.enqueue(userId, projectId, {
    payload: makePayload('critique', 600),
    idempotencyKey: randomUUID(),
  })
  assert.equal(critiqueRun.status, 'queued')

  // Second billable run (elicit 600 tokens) must exceed 1000-token project budget!
  await assert.rejects(
    () =>
      jobs.enqueue(userId, projectId, {
        payload: makePayload('elicit', 600),
        idempotencyKey: randomUUID(),
      }),
    /예산/,
  )

  // Verify large AG-UI event spills to idk_run_events with pointer notification
  const bigPool = new Pool({ connectionString: pg.databaseUrl })
  const bus = new StreamBus({ databaseUrl: pg.databaseUrl, pool: bigPool })
  t.after(async () => {
    await bus.close()
    await bigPool.end()
  })
  const bigChunk = await bus.pushAgUiEvent(
    userId,
    critiqueRun.id,
    {
      type: 'STATE_SNAPSHOT',
      runId: critiqueRun.id,
      eventSeq: 1,
      snapshot: { blob: 'x'.repeat(7_000) },
    },
    projectId,
  )
  assert.ok(bigChunk?.agui?.type === 'STATE_SNAPSHOT' && bigChunk.agui.ref === true)
  const stored = await services.sql.query('SELECT event_type FROM idk_run_events WHERE run_id=$1', [
    critiqueRun.id,
  ])
  assert.equal(stored.rowCount, 1)
  assert.equal(stored.rows[0]?.event_type, 'STATE_SNAPSHOT')
  void streamBus
})
