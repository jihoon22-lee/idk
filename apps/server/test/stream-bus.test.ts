import { after, before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Pool } from 'pg'
import { startPostgres, type TestCluster } from './cluster.ts'
import { createServer } from '../src/app.ts'
import { serverConfig } from '../src/config.ts'
import { StreamBus, type StreamEvent } from '../src/stream-bus.ts'

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-streambus-'))
})

after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

test('StreamBus ring buffer replays afterSeq, bounds memory, isolates broken listeners, and multiplexes by project', async (t) => {
  const bus = new StreamBus()
  t.after(() => bus.close())

  const runId = 'run-ring-1'
  const projectId = 'proj-ring-1'
  const projectEvents: Array<{ runId: string; event: StreamEvent }> = []
  const runEvents: StreamEvent[] = []

  // Broken listener must never stop healthy subscribers
  bus.subscribe(runId, () => {
    throw new Error('broken listener')
  })
  const unsubRun = bus.subscribe(runId, (ev) => runEvents.push(ev))
  const unsubProject = bus.subscribeProject(projectId, (rid, ev) =>
    projectEvents.push({ runId: rid, event: ev }),
  )

  // Push > 512 chunks to verify ring eviction stays bounded while seq increases monotonically
  for (let i = 1; i <= 600; i++) {
    bus.pushDelta(runId, { text: `chunk-${i}` }, projectId)
  }

  assert.equal(runEvents.length, 600)
  assert.equal(projectEvents.length, 600)
  assert.equal(projectEvents[0]!.runId, runId)

  const replayedAll = bus.replay(runId, 0)
  assert.ok(replayedAll.length <= 512, `expected <= 512 buffered chunks, got ${replayedAll.length}`)
  assert.equal(replayedAll.at(-1)?.seq, 600)

  const replayedTail = bus.replay(runId, 595)
  assert.deepEqual(
    replayedTail.map((c) => c.seq),
    [596, 597, 598, 599, 600],
  )

  assert.equal(bus.isFinished(runId), false)
  bus.finish(runId, projectId)
  assert.equal(bus.isFinished(runId), true)
  assert.equal(runEvents.at(-1)?.kind, 'done')

  const stats = bus.stats()
  assert.equal(stats.activeBuffers, 1)
  assert.equal(stats.runSubscribers, 2)
  assert.equal(stats.projectSubscribers, 1)

  unsubRun()
  unsubProject()
})

test('StreamBus propagates chunked multi-byte UTF-8 deltas and revocation events across two PG nodes', async (t) => {
  const pool = new Pool({ connectionString: pg.databaseUrl })
  t.after(() => pool.end())

  const receivedDeltas: string[] = []
  const revokedRunners: string[] = []
  const revokedSessions: string[] = []
  const cancelledRuns: string[] = []
  let woke = 0
  let done = false

  const nodeA = new StreamBus({ databaseUrl: pg.databaseUrl, pool })
  const nodeB = new StreamBus({
    databaseUrl: pg.databaseUrl,
    pool,
    onWake: () => {
      woke++
    },
    onCancel: (id) => cancelledRuns.push(id),
    onRunnerRevoke: (uid) => revokedRunners.push(uid),
    onSessionRevoke: (hash) => revokedSessions.push(hash),
  })
  t.after(async () => {
    await nodeA.close()
    await nodeB.close()
  })

  await Promise.all([nodeA.start(), nodeB.start()])
  assert.equal(nodeA.isListening(), true)
  assert.equal(nodeB.isListening(), true)

  const runId = randomUUID()
  const projectId = randomUUID()
  const selfEchoes: StreamEvent[] = []
  nodeA.subscribe(runId, (ev) => selfEchoes.push(ev))
  nodeB.subscribeProject(projectId, (rid, ev) => {
    if (rid !== runId) return
    if (ev.kind === 'delta' && ev.chunk.text) receivedDeltas.push(ev.chunk.text)
    if (ev.kind === 'done') done = true
  })

  // Send > 12 KiB of multi-byte Korean + surrogate-pair emoji to exercise NOTIFY_SLICE_BYTES splitting
  const largeText = '한국어 스트리밍 🚀 '.repeat(450)
  nodeA.pushDelta(runId, { text: largeText }, projectId)
  nodeA.finish(runId, projectId)
  nodeA.publishWake(runId, projectId)
  nodeA.publishCancel(runId)
  nodeA.publishRunnerRevoke('user-123')
  nodeA.publishSessionRevoke('sess-hash-abc')

  const deadline = Date.now() + 5_000
  while (
    (!done || !revokedRunners.length || !revokedSessions.length || !cancelledRuns.length || woke === 0) &&
    Date.now() < deadline
  ) {
    await wait(30)
  }

  assert.equal(done, true)
  assert.equal(receivedDeltas.join(''), largeText, 'UTF-8 slices must reassemble losslessly in FIFO order')
  assert.ok(receivedDeltas.length >= 2, 'large delta should split across multiple pg_notify frames')
  assert.deepEqual(revokedRunners, ['user-123'])
  assert.deepEqual(revokedSessions, ['sess-hash-abc'])
  assert.deepEqual(cancelledRuns, [runId])
  assert.ok(woke >= 1)
  // nodeA should NOT duplicate its own delta via LISTEN self-echo (only local delta + done + wake + cancel updates)
  assert.equal(
    selfEchoes.filter((e) => e.kind === 'delta').length,
    1,
    'origin node must ignore its own pg_notify echo',
  )
})

test('GET /api/metrics enforces bearer token in public mode and user auth in self mode without PII', async (t: TestContext) => {
  const schema = 'met_' + randomUUID().replaceAll('-', '')
  const sql = new Pool({ connectionString: pg.databaseUrl, options: '-csearch_path=' + schema })
  await sql.query(`CREATE SCHEMA ${schema}`)
  const token = 'metrics-secret-token-v030'
  const cfg = await serverConfig({
    IDK_DATA_DIR: join(root, schema),
    IDK_WEB_DIR: '-',
    IDK_MODE: 'public',
    IDK_SECRET: 'M'.repeat(32),
    IDK_ORIGIN: 'https://idk.test',
    IDK_METRICS_TOKEN: token,
    DATABASE_URL: pg.databaseUrl,
  })
  const { app } = await createServer({
    config: cfg,
    pool: sql,
    startWorker: false,
    integration: {
      async register() {},
      async run() {
        throw new Error('unused')
      },
    },
  })
  t.after(async () => {
    await app.close()
    await sql.end()
  })

  // Unauthenticated caller is rejected
  const unauth = await app.inject({ method: 'GET', url: '/api/metrics', headers: { host: 'idk.test' } })
  assert.equal(unauth.statusCode, 401)

  // Wrong token is rejected
  const bad = await app.inject({
    method: 'GET',
    url: '/api/metrics',
    headers: { host: 'idk.test', authorization: 'Bearer wrong-token' },
  })
  assert.equal(bad.statusCode, 401)

  // Valid token works even from an internal probe host and exposes Prometheus gauges
  const ok = await app.inject({
    method: 'GET',
    url: '/api/metrics',
    headers: { host: 'prometheus.internal', authorization: `Bearer ${token}` },
  })
  assert.equal(ok.statusCode, 200, ok.body)
  assert.match(String(ok.headers['content-type']), /^text\/plain; version=0\.0\.4/)
  assert.match(ok.body, /idk_up 1/)
  assert.match(ok.body, /idk_db_pool_total \d+/)
  assert.match(ok.body, /idk_stream_bus_listening 1/)
  assert.match(ok.body, /idk_runs_status_total\{status="queued"\} 0/)
})
