import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startPostgres, type TestCluster } from './cluster.ts'
import { createServer } from '../src/app.ts'
import { serverConfig } from '../src/config.ts'
import { makeIntegration } from '../src/integration.ts'
import { Jobs } from '../src/jobs.ts'

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-v04w3-'))
})

after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

test('Migration v15 idk_eval_gates, COOP/COEP scoping on /api/webcontainer-shell, and summed race slot billing', async (t) => {
  const cfg = await serverConfig({
    IDK_MODE: 'public',
    IDK_ORIGIN: 'https://idk.test',
    IDK_WEB_DIR: '-',
    DATABASE_URL: pg.databaseUrl,
    IDK_DATA_DIR: root,
    IDK_SECRET: 'test-secret-0123456789abcdef0123456789',
    IDK_ENABLE_WEBCONTAINERS: '1',
  })
  const { app, services } = await createServer({
    config: cfg,
    integration: makeIntegration({}),
    startWorker: false,
  })
  t.after(async () => {
    await app.close()
  })

  // 1. COOP/COEP MUST be scoped strictly to /api/webcontainer-shell, NEVER on main origin
  const shellRes = await app.inject({
    method: 'GET',
    url: '/api/webcontainer-shell',
    headers: { host: 'idk.test' },
  })
  assert.equal(shellRes.statusCode, 200)
  assert.equal(shellRes.headers['cross-origin-opener-policy'], 'same-origin')
  assert.equal(shellRes.headers['cross-origin-embedder-policy'], 'credentialless')
  assert.ok(String(shellRes.headers['content-security-policy']).includes('wasm-unsafe-eval'))

  const rootRes = await app.inject({
    method: 'GET',
    url: '/api/health',
    headers: { host: 'idk.test' },
  })
  assert.equal(rootRes.headers['cross-origin-opener-policy'], undefined)
  assert.equal(rootRes.headers['cross-origin-embedder-policy'], undefined)

  // 2. Register user and seed project
  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { host: 'idk.test', origin: 'https://idk.test', 'x-idk-request': '1' },
    payload: { email: 'race@example.com', password: 'Password1234!' },
  })
  assert.equal(reg.statusCode, 200)
  const userId = (
    await services.sql.query<{ id: string }>('SELECT id FROM idk_users WHERE email=$1', ['race@example.com'])
  ).rows[0]!.id
  const projectId = randomUUID()
  const roundId = randomUUID()
  await services.sql.query('INSERT INTO idk_projects(id,user_id,title,state) VALUES($1,$2,$3,$4::jsonb)', [
    projectId,
    userId,
    'Wave 3 Test',
    JSON.stringify({ version: 1, rounds: [] }),
  ])

  // 3. Summed race slot billing in jobs.ts:reserve()
  const baseRace = (maxTokensBudget: number, maxCostBudget: number) => ({
    payload: {
      version: 1,
      kind: 'race',
      via: 'runner',
      ticket: randomUUID(),
      explorationId: roundId,
      sandbox: 'docker',
      networkMode: 'none',
      maxIterations: 3,
      confirmed: true,
      source: { kind: 'local', ref: '/repo' },
      sourceDigest: '0'.repeat(64),
      commands: { test: ['node', '--test'] },
      limits: { timeoutSec: 60 },
      budget: {
        scope: 'exploration',
        explorationId: roundId,
        maxTokens: maxTokensBudget,
        maxCostUsd: maxCostBudget,
      },
      slots: [
        {
          candidateId: randomUUID(),
          route: { provider: 'openai', model: 'model-a', via: 'runner' },
          angle: 'Approach A',
          maxTokens: 1500,
          maxCostUsd: 0.25,
        },
        {
          candidateId: randomUUID(),
          route: { provider: 'anthropic', model: 'model-b', via: 'runner' },
          angle: 'Approach B',
          maxTokens: 2000,
          maxCostUsd: 0.35,
        },
      ],
    },
    idempotencyKey: randomUUID(),
  })

  const jobs = new Jobs(services.sql, cfg.quotas)
  // Budget below sum (3000 < 1500 + 2000) MUST be rejected
  await assert.rejects(() => jobs.enqueue(userId, projectId, baseRace(3000, 1.0)), /토큰/)
  // Budget below cost sum (0.50 < 0.25 + 0.35) MUST be rejected
  await assert.rejects(() => jobs.enqueue(userId, projectId, baseRace(4000, 0.5)), /비용/)
  // Budget meeting exact sum (3500 tokens, 0.60 USD) succeeds and reserves summed caps
  const run = await jobs.enqueue(userId, projectId, baseRace(3500, 0.6))
  const reserved = await services.sql.query<{ tokens_reserved: string; cost_reserved: string }>(
    'SELECT tokens_reserved, cost_reserved FROM idk_runs WHERE id=$1',
    [run.id],
  )
  assert.equal(Number(reserved.rows[0]?.tokens_reserved), 3500)
  assert.equal(Number(reserved.rows[0]?.cost_reserved), 0.6)

  // 4. Migration v15: idk_eval_gates insert + cascade delete check
  const gateId = randomUUID()
  const candId = randomUUID()
  await services.sql.query(
    `INSERT INTO idk_eval_gates(id, user_id, project_id, run_id, candidate_id, vitals, security_checks, acceptance_results, replay_steps)
     VALUES($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb)`,
    [
      gateId,
      userId,
      projectId,
      run.id,
      candId,
      JSON.stringify({ domNodes: 42, jsBytes: 2048 }),
      JSON.stringify([{ name: 'security:eval', status: 'passed' }]),
      JSON.stringify([{ id: 'a1', label: 'Hero', status: 'passed' }]),
      JSON.stringify([{ id: 's1', atMs: 5, kind: 'click', selector: '#go' }]),
    ],
  )
  const gateRow = await services.sql.query('SELECT vitals FROM idk_eval_gates WHERE id=$1', [gateId])
  assert.equal(gateRow.rowCount, 1)

  // Deleting project cascades to idk_eval_gates
  await services.sql.query('DELETE FROM idk_projects WHERE id=$1', [projectId])
  const afterDel = await services.sql.query('SELECT id FROM idk_eval_gates WHERE id=$1', [gateId])
  assert.equal(afterDel.rowCount, 0)
})
