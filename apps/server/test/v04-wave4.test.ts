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
  root = await mkdtemp(join(tmpdir(), 'idk-v04w4-'))
})

after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

test('Migration v16 idk_external_ballots & idk_mcp_tokens enforce digest check, owner isolation, and scoped MCP', async (t) => {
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
  const roundId = randomUUID()
  await services.sql.query('INSERT INTO idk_projects(id,user_id,title,state) VALUES($1,$2,$3,$4::jsonb)', [
    projectId,
    aliceId,
    'Interop Project',
    JSON.stringify({
      version: 1,
      active: roundId,
      selection: [],
      decisions: ['Keep concise copy'],
      pins: [{ id: 'p1', label: 'Tone', value: 'Friendly' }],
      context: [],
      rounds: [
        {
          id: roundId,
          goal: 'Compare landing headlines',
          format: 'document',
          action: 'new',
          parents: [],
          at: new Date().toISOString(),
          blind: true,
          candidates: [],
          exchanges: [{ question: 'SECRET_CHAT', at: new Date().toISOString(), ticket: 't1', parents: [] }],
        },
      ],
    }),
  ])

  const digest = 'a'.repeat(64)
  // 1. Ballot digest mismatch rejected with 422
  const badBallot = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/ballots/import`,
    headers: { host: 'idk.test', origin: 'https://idk.test', 'x-idk-request': '1', cookie: cookieA },
    payload: {
      expectedBallotId: 'ballot-1',
      expectedDigest: digest,
      votes: {
        kind: 'idk.votes',
        version: 1,
        ballotId: 'ballot-1',
        ballotDigest: 'b'.repeat(64),
        submittedAt: '2027-01-02T00:00:00Z',
        answers: [{ choice: 'left', note: '', leftId: 'c1', rightId: 'c2' }],
      },
    },
  })
  assert.equal(badBallot.statusCode, 422)

  // 2. Valid ballot import succeeds; Bob cannot read Alice's ballots
  const goodBallot = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/ballots/import`,
    headers: { host: 'idk.test', origin: 'https://idk.test', 'x-idk-request': '1', cookie: cookieA },
    payload: {
      expectedBallotId: 'ballot-1',
      expectedDigest: digest,
      votes: {
        kind: 'idk.votes',
        version: 1,
        ballotId: 'ballot-1',
        ballotDigest: digest,
        voterAlias: 'reviewer-1',
        submittedAt: '2027-01-02T00:00:00Z',
        answers: [{ choice: 'left', note: '', leftId: 'c1', rightId: 'c2' }],
      },
    },
  })
  assert.equal(goodBallot.statusCode, 201)

  const bobBallots = await app.inject({
    method: 'GET',
    url: `/api/projects/${projectId}/ballots`,
    headers: { host: 'idk.test', cookie: cookieB },
  })
  assert.equal(bobBallots.statusCode, 404)

  // 3. Mint project-scoped idk-mcp token (returns secret once, stores SHA-256 digest only)
  const mintRes = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/mcp-tokens`,
    headers: { host: 'idk.test', origin: 'https://idk.test', 'x-idk-request': '1', cookie: cookieA },
    payload: { label: 'Local Agent', scopes: ['submit_candidate', 'read_round_summary'] },
  })
  assert.equal(mintRes.statusCode, 201)
  const { token, summary } = mintRes.json() as { token: string; summary: { id: string } }
  assert.match(token, /^idkm_[a-f0-9]{48}$/)

  // Read round summary excludes chat logs (SECRET_CHAT)
  const sumRes = await app.inject({
    method: 'GET',
    url: '/api/mcp/round-summary',
    headers: { host: 'idk.test', authorization: `Bearer ${token}` },
  })
  assert.equal(sumRes.statusCode, 200)
  assert.equal(sumRes.body.includes('SECRET_CHAT'), false)
  assert.deepEqual(sumRes.json().decisions, ['Keep concise copy'])

  // Missing scope await_pick returns 403
  const awaitRes = await app.inject({
    method: 'GET',
    url: '/api/mcp/await-pick',
    headers: { host: 'idk.test', authorization: `Bearer ${token}` },
  })
  assert.equal(awaitRes.statusCode, 403)

  // Submit candidate (0 LLM cost)
  const submitRes = await app.inject({
    method: 'POST',
    url: '/api/mcp/submit-candidate',
    headers: { host: 'idk.test', authorization: `Bearer ${token}` },
    payload: {
      angle: 'External Draft',
      artifact: {
        title: 'Agent Headline',
        summary: 'Short',
        markdown: 'Try this headline',
        parts: [],
        files: {},
        sources: [],
      },
    },
  })
  assert.equal(submitRes.statusCode, 201)

  // Revoking token immediately blocks reuse
  const revokeRes = await app.inject({
    method: 'DELETE',
    url: `/api/projects/${projectId}/mcp-tokens/${summary.id}`,
    headers: { host: 'idk.test', origin: 'https://idk.test', 'x-idk-request': '1', cookie: cookieA },
  })
  assert.equal(revokeRes.statusCode, 200)
  const afterRevoke = await app.inject({
    method: 'GET',
    url: '/api/mcp/round-summary',
    headers: { host: 'idk.test', authorization: `Bearer ${token}` },
  })
  assert.equal(afterRevoke.statusCode, 401)
})
