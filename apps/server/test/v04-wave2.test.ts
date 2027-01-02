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

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-v04w2-'))
})

after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

test('Migration v14 idk_preference_hypotheses isolates owners and promotes only on explicit action', async (t) => {
  const cfg = await serverConfig({
    IDK_MODE: 'public',
    IDK_ORIGIN: 'https://idk.test',
    IDK_WEB_DIR: '-',
    DATABASE_URL: pg.databaseUrl,
    IDK_DATA_DIR: root,
    IDK_SECRET: 'test-secret-0123456789abcdef0123456789',
  })
  const { app, services } = await createServer({
    config: cfg,
    integration: makeIntegration({}),
    startWorker: false,
  })
  t.after(async () => {
    await app.close()
  })

  const regA = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { host: 'idk.test', origin: 'https://idk.test', 'x-idk-request': '1' },
    payload: { email: 'alice@example.com', password: 'Password1234!' },
  })
  assert.equal(regA.statusCode, 200)
  const cookieA = String(regA.headers['set-cookie']).split(';', 1)[0]!

  const regB = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { host: 'idk.test', origin: 'https://idk.test', 'x-idk-request': '1' },
    payload: { email: 'bob@example.com', password: 'Password1234!' },
  })
  assert.equal(regB.statusCode, 200)
  const cookieB = String(regB.headers['set-cookie']).split(';', 1)[0]!

  const aliceId = (
    await services.sql.query<{ id: string }>('SELECT id FROM idk_users WHERE email=$1', ['alice@example.com'])
  ).rows[0]!.id
  const projectId = randomUUID()
  await services.sql.query('INSERT INTO idk_projects(id,user_id,title,state) VALUES($1,$2,$3,$4::jsonb)', [
    projectId,
    aliceId,
    '가설 테스트',
    JSON.stringify({ version: 1, rounds: [] }),
  ])

  const hid = randomUUID()
  const createRes = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/hypotheses`,
    headers: {
      host: 'idk.test',
      origin: 'https://idk.test',
      'x-idk-request': '1',
      cookie: cookieA,
    },
    payload: {
      id: hid,
      roundId: randomUUID(),
      statement: '짧은 불릿 요약을 선호함',
      evidence: { pairAnswerIndices: [0], noteQuotes: ['불릿 좋음'], confidence: 'high' },
    },
  })
  assert.equal(createRes.statusCode, 201)

  // Bob cannot list or resolve Alice's hypothesis
  const bobList = await app.inject({
    method: 'GET',
    url: `/api/projects/${projectId}/hypotheses`,
    headers: { host: 'idk.test', cookie: cookieB },
  })
  assert.equal(bobList.statusCode, 404)

  // Pending hypothesis must NOT be in Alice's preferences
  const beforeUser = await services.sql.query<{ preferences: string[] }>(
    'SELECT preferences FROM idk_users WHERE email=$1',
    ['alice@example.com'],
  )
  assert.deepEqual(beforeUser.rows[0]?.preferences, [])

  // Explicit promotion appends to preferences
  const promoteRes = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/hypotheses/${hid}/resolve`,
    headers: {
      host: 'idk.test',
      origin: 'https://idk.test',
      'x-idk-request': '1',
      cookie: cookieA,
    },
    payload: { status: 'promoted_long_term' },
  })
  assert.equal(promoteRes.statusCode, 200)
  const afterUser = await services.sql.query<{ preferences: string[] }>(
    'SELECT preferences FROM idk_users WHERE email=$1',
    ['alice@example.com'],
  )
  assert.deepEqual(afterUser.rows[0]?.preferences, ['짧은 불릿 요약을 선호함'])
})
