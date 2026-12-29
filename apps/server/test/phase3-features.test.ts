import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pool } from 'pg'
import {
  supportsImageModel,
  type Artifact,
  type Generation,
  type Job,
  type UsageReport,
} from '@idk/contracts'
import { ensurePins, prepareMaterial } from '../../../packages/engine/src/preservation.ts'
import { notebook } from '@idk/engine/notebook'
import { verifiedOutcome } from '../src/result.ts'
import { createServer } from '../src/app.ts'
import { serverConfig } from '../src/config.ts'
import { makeIntegration } from '../src/integration.ts'
import { startPostgres, type TestCluster } from './cluster.ts'

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-phase3-'))
})
after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

test('supportsImageModel distinguishes model-level image generation capability', () => {
  assert.equal(supportsImageModel('openai', 'gpt-image-1'), true)
  assert.equal(supportsImageModel('openai', 'gpt-4.1-mini'), false)
  assert.equal(supportsImageModel('gemini', 'gemini-2.5-flash-image'), true)
  assert.equal(supportsImageModel('gemini', 'gemini-3.5-flash'), false)
  assert.equal(supportsImageModel('openrouter', 'black-forest-labs/flux.1-pro'), true)
  assert.equal(supportsImageModel('openrouter', 'anthropic/claude-sonnet-4.6'), false)
  assert.equal(supportsImageModel('anthropic', 'claude-sonnet-4-6'), false)
})

test('verifiedOutcome accepts markdown concept fallback for format=image when model lacks imageGeneration', () => {
  const payload = {
    version: 1,
    kind: 'generate',
    ticket: randomUUID(),
    explorationId: randomUUID(),
    via: 'server',
    limits: { timeoutSec: 60 },
    route: { via: 'server', provider: 'anthropic', model: 'claude-sonnet-4-6' },
    goal: '앱 아이콘 디자인',
    change: '',
    action: 'new',
    format: 'image',
    strategy: 'single',
    angle: '미니멀',
    role: 'designer',
    count: 1,
    pins: [],
    excluded: [],
    decisions: [],
    context: [],
    uploads: [],
    parents: [],
    urls: [],
    search: false,
  } as Generation

  const ok = verifiedOutcome(payload, {
    artifact: {
      title: '미니멀 아이콘 콘셉트',
      summary: '프롬프트 기반 콘셉트 문서',
      markdown: '## 시각 콘셉트\n둥근 보라색 배경에 흰색 기하학 마크',
      parts: [],
      files: {},
      sources: [],
    },
  })
  assert.equal(ok.artifact?.title, '미니멀 아이콘 콘셉트')
})

test('preservation handles diagram SVG assets, diagram.code sentence checks, and format-transition unverified status', () => {
  const bigB64 = 'A'.repeat(320)
  const dataUri = `data:image/png;base64,${bigB64}`
  const parentDiagram = `<svg viewBox="0 0 10 10"><image href="${dataUri}"/></svg>`
  const gen = {
    version: 1,
    kind: 'generate',
    ticket: randomUUID(),
    explorationId: randomUUID(),
    via: 'server',
    limits: { timeoutSec: 60 },
    route: { via: 'server', provider: 'openai', model: 'gpt-4.1-mini' },
    goal: '흐름도',
    change: '',
    action: 'refine',
    format: 'diagram',
    strategy: 'single',
    angle: '단순화',
    role: 'planner',
    count: 1,
    pins: [
      { id: 'pin-in-diagram', label: '문장', value: '결제 승인 단계' },
      { id: 'pin-missing-ok', label: '문장', value: '다른 포맷 원문 문구' },
    ],
    excluded: [],
    decisions: [],
    context: [],
    uploads: [],
    parents: [
      {
        id: 'p1',
        title: '이전 흐름도',
        summary: '',
        markdown: '',
        files: {},
        diagram: { kind: 'svg', code: parentDiagram },
      },
    ],
    urls: [],
    search: false,
  } as Generation

  const prepared = prepareMaterial(gen, {})
  const aliasMatch = prepared.generation.parents[0].diagram?.code.match(/idk-asset:[\w-]+/)
  assert.ok(aliasMatch, 'diagram SVG data URI should be aliased')

  const out: Artifact = {
    title: '새 흐름도',
    summary: '',
    markdown: '',
    parts: [],
    files: {},
    sources: [],
    diagram: { kind: 'mermaid', code: `flowchart LR\n  A[결제 승인 단계] --> B[${aliasMatch[0]}]` },
  }
  const restored = prepared.restore(out)
  assert.ok(restored.diagram?.code.includes(dataUri), 'aliased asset should restore into diagram.code')

  const checked = ensurePins(gen, restored)
  assert.equal(checked.pinStatuses.find((p) => p.id === 'pin-in-diagram')?.status, 'verified')
  assert.equal(checked.pinStatuses.find((p) => p.id === 'pin-missing-ok')?.status, 'unverified')
})

test('notebook records cross-round pair reviews with criterion, leftId/rightId, and BT rating', () => {
  const r1Id = randomUUID()
  const r2Id = randomUUID()
  const c1 = randomUUID()
  const c2 = randomUUID()
  const now = new Date().toISOString()
  const round2 = {
    id: r2Id,
    createdAt: now,
    action: 'refine' as const,
    goal: '2차 목표',
    change: '개선',
    format: 'document' as const,
    strategy: 'varied' as const,
    parents: [c1],
    pins: [],
    excluded: [],
    decisions: [],
    context: [],
    blind: false,
    uploads: [],
    urls: [],
    search: false,
    candidates: [{ id: c2, angle: '2차 대표' }],
    pairReview: {
      ids: [c1, c2],
      criteria: ['명확성'],
      answers: [
        { choice: 'right' as const, note: '더 간결함', leftId: c1, rightId: c2, criterion: '명확성' },
      ],
    },
  }
  const result = notebook(
    {
      title: '크로스 라운드 비교 테스트',
      state: {
        version: 1,
        active: r2Id,
        pins: [],
        excluded: [],
        decisions: [],
        context: [],
        selection: [],
        draft: '',
        settings: {
          location: 'local',
          via: 'server',
          strategy: 'varied',
          count: 2,
          blind: false,
          roles: {},
          alternatives: [],
          timeoutSec: 60,
          autoPersonalize: false,
        },
        rounds: [
          {
            id: r1Id,
            createdAt: now,
            action: 'new',
            goal: '1차 목표',
            change: '',
            format: 'document',
            strategy: 'varied',
            parents: [],
            pins: [],
            excluded: [],
            decisions: [],
            context: [],
            blind: false,
            uploads: [],
            urls: [],
            search: false,
            candidates: [{ id: c1, angle: '1차 대표' }],
          },
          round2,
        ],
      },
    },
    round2,
    [] as Job[],
  )
  assert.match(result.markdown, /명확성.*1차 A \/ A → A · 더 간결함/)
  assert.match(result.markdown, /BT 평점/)
})

test('server exposes /api/providers/probe, checkpoint counts, and server-aggregated /api/usage breakdowns', async (t) => {
  const schema = 'p3_' + randomUUID().replaceAll('-', '')
  const dataDir = join(root, schema)
  const config = await serverConfig({
    IDK_DATA_DIR: dataDir,
    IDK_WEB_DIR: '-',
    IDK_MODE: 'self',
    IDK_SECRET: 'P'.repeat(32),
    IDK_ORIGIN: 'http://127.0.0.1:4310',
    DATABASE_URL: pg.databaseUrl,
  })
  const admin = new Pool({ connectionString: pg.databaseUrl })
  await admin.query(`CREATE SCHEMA ${schema}`)
  const sql = new Pool({ connectionString: pg.databaseUrl, options: `-csearch_path=${schema},public` })
  const integration = makeIntegration({ ...process.env, IDK_DISABLE_CATALOG_DISCOVERY: '1' })
  const { app, services } = await createServer({ config, pool: sql, integration })
  t.after(async () => {
    await app.close()
    await sql.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.end()
  })

  const email = `phase3-${randomUUID().slice(0, 8)}@example.test`
  const baseHeaders = {
    'x-idk-request': '1',
    origin: 'http://127.0.0.1:4310',
    host: '127.0.0.1:4310',
  }
  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: baseHeaders,
    payload: { email, password: 'phase3-strong-password' },
  })
  assert.equal(reg.statusCode, 200)
  const cookie = reg.headers['set-cookie']
  const headers = { ...baseHeaders, cookie: Array.isArray(cookie) ? cookie[0] : String(cookie) }

  // 1. Non-billable provider probe
  const probeRes = await app.inject({
    method: 'POST',
    url: '/api/providers/probe',
    headers,
    payload: { provider: 'openai', via: 'server' },
  })
  assert.equal(probeRes.statusCode, 200)
  const probed = probeRes.json()
  assert.equal(probed.id, 'openai')
  assert.ok(['unconfigured', 'configured', 'handshake', 'error'].includes(probed.status))

  // 2. Checkpoint metadata returns candidates/pins/decisions counts
  const projectRes = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers,
    payload: {
      title: '체크포인트 메타 테스트',
      state: {
        version: 1,
        active: 'r1',
        pins: [{ id: 'p1', label: '문장', value: '핵심 문장' }],
        excluded: [],
        decisions: ['결정 1', '결정 2'],
        context: [],
        selection: [],
        draft: '',
        rounds: [
          {
            id: 'r1',
            candidates: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
          },
        ],
      },
    },
  })
  assert.equal(projectRes.statusCode, 201)
  const proj = projectRes.json()

  const cpRes = await app.inject({
    method: 'POST',
    url: `/api/projects/${proj.id}/checkpoints`,
    headers,
    payload: { revision: proj.revision, name: 'v1 스냅샷' },
  })
  assert.equal(cpRes.statusCode, 201)
  const cp = cpRes.json()
  assert.equal(cp.rounds, 1)
  assert.equal(cp.candidates, 3)
  assert.equal(cp.pins, 1)
  assert.equal(cp.decisions, 2)

  // 3. Server-aggregated /api/usage?period=7 returns byModel, byProject, and cachedInput
  const userId = (await services.sql.query('SELECT id FROM idk_users WHERE email=$1', [email])).rows[0].id
  await services.sql.query(
    `INSERT INTO idk_runs(id,user_id,project_id,idempotency_key,status,payload,result,seconds_reserved)
     VALUES($1,$2,$3,$4,'succeeded',$5::jsonb,$6::jsonb,60)`,
    [
      randomUUID(),
      userId,
      proj.id,
      randomUUID(),
      JSON.stringify({
        kind: 'generate',
        route: { via: 'server', provider: 'anthropic', model: 'claude-sonnet-4-6' },
      }),
      JSON.stringify({
        model: 'claude-sonnet-4-6',
        usage: { input: 1200, output: 400, cachedInput: 900, costUsd: 0.012 },
      }),
    ],
  )

  const usageRes = await app.inject({
    method: 'GET',
    url: '/api/usage?period=7',
    headers,
  })
  assert.equal(usageRes.statusCode, 200)
  const usage = usageRes.json() as UsageReport
  assert.ok(usage.byModel?.some((m) => m.key === 'anthropic/claude-sonnet-4-6' && m.cachedInput === 900))
  assert.ok(usage.byProject?.some((p) => p.key === proj.id && p.label === '체크포인트 메타 테스트'))
  assert.ok(usage.recent.some((d) => (d.cachedInput ?? 0) === 900))
})
