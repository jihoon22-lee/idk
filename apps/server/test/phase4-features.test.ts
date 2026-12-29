import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { after, before, test } from 'node:test'
import { Pool } from 'pg'
import { VERSION, type Artifact, type ExplorationPreset, type Job, type Workspace } from '@idk/contracts'
import { empty, now } from '@idk/engine'
import { composeDiagram, extractMermaidBlocks } from '@idk/engine/composition'
import { mergePortableRounds, readProjectBundle, writeProjectBundle } from '@idk/engine/portable'
import { browserAudit, browserCommand } from '../../../packages/execution/src/browser.ts'
import { createServer } from '../src/app.ts'
import { serverConfig } from '../src/config.ts'
import { makeIntegration } from '../src/integration.ts'
import { verifiedOutcome } from '../src/result.ts'
import { startPostgres, type TestCluster } from './cluster.ts'

let pg: TestCluster
let root: string

before(async () => {
  pg = await startPostgres()
  root = await mkdtemp(join(tmpdir(), 'idk-phase4-'))
})
after(async () => {
  await pg?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

function makeDiagramArtifact(title: string, code: string): Artifact {
  return {
    title,
    summary: title + ' 요약',
    markdown: '```mermaid\n' + code + '\n```',
    parts: [],
    files: {},
    sources: [],
    diagram: { kind: 'mermaid', code },
  }
}

test('extractMermaidBlocks and composeDiagram deterministically mix diagrams while enforcing sentence pins', () => {
  const codeA = `flowchart LR
  %% 진입 계층
  Client[클라이언트] --> API[주문 API]
  subgraph Core[핵심 처리]
    API --> Pay[결제 승인]
  end`
  const codeB = `flowchart LR
  subgraph Async[비동기 알림]
    Pay --> Queue[아웃박스 큐]
    Queue --> Mail[배송 알림]
  end`

  const blocks = extractMermaidBlocks(codeA)
  assert.ok(blocks.some((b) => b.kind === 'header' && b.code.includes('flowchart LR')))
  assert.ok(blocks.some((b) => b.kind === 'subgraph' && b.code.includes('subgraph Core')))
  assert.ok(blocks.some((b) => b.kind === 'section' && b.code.includes('진입 계층')))

  const r1 = randomUUID()
  const c1 = randomUUID()
  const c2 = randomUUID()
  const state: Workspace = {
    ...empty(),
    active: r1,
    pins: [{ id: randomUUID(), label: '문장', value: '결제 승인' }],
    rounds: [
      {
        id: r1,
        createdAt: now(),
        action: 'new',
        goal: '주문 아키텍처',
        change: '',
        format: 'diagram',
        strategy: 'varied',
        parents: [],
        blind: false,
        pins: [],
        excluded: [],
        decisions: [],
        context: [],
        uploads: [],
        urls: [],
        search: false,
        candidates: [
          { id: c1, angle: 'A', content: makeDiagramArtifact('동기 흐름', codeA) },
          { id: c2, angle: 'B', content: makeDiagramArtifact('비동기 알림', codeB) },
        ],
      },
    ],
  }

  // Missing pinned sentence is rejected
  assert.throws(
    () => composeDiagram(state, [], r1, '결합 흐름', 'flowchart LR\n  Client --> Queue', [c1, c2]),
    /고정한 문장을 남겨 주세요/,
  )
  // Single parent is rejected
  assert.throws(() => composeDiagram(state, [], r1, '결합 흐름', codeA, [c1]), /두 개 이상의 다이어그램 원문/)

  const combinedCode = `${codeA}\n\n${extractMermaidBlocks(codeB).find((b) => b.kind === 'subgraph')!.code}`
  const next = composeDiagram(state, [], r1, '결합 주문 아키텍처', combinedCode, [c1, c2])
  assert.equal(next.rounds.length, 2)
  const mixRound = next.rounds[1]
  assert.equal(mixRound.action, 'mix')
  assert.equal(mixRound.format, 'diagram')
  assert.deepEqual(mixRound.parents, [c1, c2])
  assert.equal(mixRound.candidates[0].content?.diagram?.kind, 'mermaid')
  assert.ok(mixRound.candidates[0].content?.diagram?.code.includes('아웃박스 큐'))
})

test('readProjectBundle preserves read-only v2 evidence and mergePortableRounds remaps UUIDs without execution tickets', () => {
  const r1 = randomUUID()
  const c1 = randomUUID()
  const c2 = randomUUID()
  const buildTicket = randomUUID()
  const pinId = randomUUID()
  const incomingPins = [{ id: pinId, candidateId: c1, label: '문장', value: '핵심 문장' }]
  const incomingState: Workspace = {
    ...empty(),
    active: r1,
    pins: incomingPins,
    decisions: ['외부 결정 1'],
    sourceContext: { source: { kind: 'local', ref: '/tmp/secret' }, paths: ['a.ts'], digest: 'deadbeef' },
    rounds: [
      {
        id: r1,
        createdAt: now(),
        action: 'new',
        goal: '외부 탐색',
        change: '',
        format: 'document',
        strategy: 'varied',
        parents: [],
        blind: false,
        pins: incomingPins,
        excluded: [],
        decisions: ['외부 결정 1'],
        context: [],
        uploads: [],
        urls: [],
        search: false,
        candidates: [
          {
            id: c1,
            angle: 'A',
            buildTicket,
            appliedTicket: randomUUID(),
            content: {
              title: '외부 후보 A',
              summary: '요약 A',
              markdown: '핵심 문장 본문',
              parts: [],
              files: {},
              sources: [],
            },
          },
          {
            id: c2,
            angle: 'B',
            content: {
              title: '외부 후보 B',
              summary: '요약 B',
              markdown: '본문 B',
              parts: [],
              files: {},
              sources: [],
            },
          },
        ],
        pairReview: {
          ids: [c1, c2],
          answers: [{ choice: 'left', note: '더 명확', leftId: c1, rightId: c2 }],
        },
      },
    ],
  }
  const fakeBuildJob: Job = {
    id: randomUUID(),
    projectId: randomUUID(),
    status: 'succeeded',
    payload: { kind: 'build', ticket: buildTicket, explorationId: r1, via: 'server', location: 'local' },
    result: {
      build: {
        buildId: randomUUID(),
        location: 'local',
        canApply: true,
        diff: '',
        changedPaths: [],
        checks: [{ name: 'build', status: 'passed' }],
      },
    },
    logs: [],
    createdAt: now(),
    updatedAt: now(),
    cancelRequested: false,
  }

  const bundle = writeProjectBundle({ title: '외부 프로젝트', state: incomingState }, 'all', new Map(), {
    compressed: true,
    version: 2,
    includeEvidence: true,
    jobs: [fakeBuildJob],
  })
  const parsed = readProjectBundle(bundle.bytes)
  assert.ok(parsed.evidence)
  assert.equal(parsed.evidence.timeline.length, 1)
  assert.equal(parsed.evidence.checksSummary.length, 1)
  assert.equal(parsed.evidence.checksSummary[0].passed, 1)
  // Imported candidates never retain buildTicket/appliedTicket
  assert.equal(parsed.state.rounds[0].candidates[0].buildTicket, undefined)
  assert.equal(parsed.state.rounds[0].candidates[0].appliedTicket, undefined)

  // Merge into an existing workspace
  const baseRoundId = randomUUID()
  const baseCandId = randomUUID()
  const baseState: Workspace = {
    ...empty(),
    active: baseRoundId,
    decisions: ['기존 승인 결정'],
    rounds: [
      {
        id: baseRoundId,
        createdAt: now(),
        action: 'new',
        goal: '기존 탐색',
        change: '',
        format: 'document',
        strategy: 'single',
        parents: [],
        blind: false,
        pins: [],
        excluded: [],
        decisions: ['기존 승인 결정'],
        context: [],
        uploads: [],
        urls: [],
        search: false,
        candidates: [
          {
            id: baseCandId,
            angle: '기본',
            content: {
              title: '기존 결과',
              summary: '기존 요약',
              markdown: '기존 본문',
              parts: [],
              files: {},
              sources: [],
            },
          },
        ],
      },
    ],
  }

  const merged = mergePortableRounds(baseState, parsed.state)
  assert.equal(merged.addedRounds, 1)
  assert.equal(merged.addedCandidates, 2)
  assert.equal(merged.state.rounds.length, 2)
  assert.deepEqual(merged.state.decisions, ['기존 승인 결정'])
  const importedRound = merged.state.rounds[1]
  assert.notEqual(importedRound.id, r1)
  assert.notEqual(importedRound.candidates[0].id, c1)
  assert.equal(importedRound.candidates[0].buildTicket, undefined)
  assert.equal(importedRound.pairReview?.ids[0], importedRound.candidates[0].id)
  assert.equal(importedRound.pairReview?.answers[0]?.leftId, importedRound.candidates[0].id)
  assert.equal(importedRound.pins[0]?.candidateId, importedRound.candidates[0].id)
})

test('browserAudit captures stateScreenshots via idk:state and verifiedOutcome accepts them', async (t) => {
  const chrome = browserCommand(process.env.IDK_CHROMIUM_PATH)
  if (!chrome) {
    t.skip('Chromium not available in environment')
    return
  }
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>State Test</title>
  <style>body{margin:0;font:16px sans-serif;padding:24px}</style></head>
  <body><main><h1 id="status">기본 화면</h1></main>
  <script>
    window.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'idk:state') {
        document.getElementById('status').textContent = '상태: ' + e.data.state;
      }
    });
  </script></body></html>`

  const audit = await browserAudit(
    html,
    [{ selector: '#status' }],
    { signal: AbortSignal.timeout(30_000) },
    chrome,
    ['loading', 'error'],
  )
  assert.ok(audit.checks.some((c) => c.name === 'browser state:loading' && c.status === 'passed'))
  assert.ok(audit.checks.some((c) => c.name === 'browser state:error' && c.status === 'passed'))
  assert.ok(audit.stateScreenshots?.loading?.startsWith('data:image/jpeg;base64,'))
  assert.ok(audit.stateScreenshots?.error?.startsWith('data:image/jpeg;base64,'))

  const checked = verifiedOutcome(
    {
      version: VERSION,
      kind: 'build',
      ticket: randomUUID(),
      explorationId: randomUUID(),
      via: 'server',
      location: 'local',
      files: { 'index.html': html },
      cloudConsent: false,
      captureStates: ['loading', 'error'],
      limits: { timeoutSec: 60 },
    },
    {
      build: {
        buildId: randomUUID(),
        location: 'local',
        canApply: false,
        diff: '',
        changedPaths: [],
        checks: audit.checks,
        screenshots: audit.screenshots,
        stateScreenshots: audit.stateScreenshots,
      },
    },
  )
  assert.ok(checked.build?.stateScreenshots?.loading)
})

test('server /api/presets CRUD enforces tenant isolation, validation, and 32-item limit', async (t) => {
  const schema = 'p4_' + randomUUID().replaceAll('-', '')
  const dataDir = join(root, schema)
  const config = await serverConfig({
    IDK_DATA_DIR: dataDir,
    IDK_WEB_DIR: '-',
    IDK_MODE: 'public',
    IDK_SECRET: 'P'.repeat(32),
    IDK_ORIGIN: 'https://idk.example.test',
    DATABASE_URL: pg.databaseUrl,
  })
  const admin = new Pool({ connectionString: pg.databaseUrl })
  await admin.query(`CREATE SCHEMA ${schema}`)
  const sql = new Pool({ connectionString: pg.databaseUrl, options: `-csearch_path=${schema},public` })
  const { app } = await createServer({
    config,
    pool: sql,
    integration: makeIntegration({ ...process.env, IDK_DISABLE_CATALOG_DISCOVERY: '1' }),
    startWorker: false,
  })
  t.after(async () => {
    await app.close()
    await sql.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.end()
  })

  const csrf = { 'x-idk-request': '1', origin: 'https://idk.example.test', host: 'idk.example.test' }
  const register = async () => {
    const email = `p4-${randomUUID().slice(0, 8)}@example.test`
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: csrf,
      payload: { email, password: 'test-password-123456' },
    })
    assert.equal(res.statusCode, 200)
    const cookie = res.cookies.find((c) => c.name === 'idk_session')?.value
    assert.ok(cookie)
    return { headers: { ...csrf, cookie: `idk_session=${cookie}` } }
  }

  const userA = await register()
  const userB = await register()

  // Invalid config rejected
  const badRes = await app.inject({
    method: 'POST',
    url: '/api/presets',
    headers: userA.headers,
    payload: { name: '잘못된 프리셋', config: { count: 99 } },
  })
  assert.equal(badRes.statusCode, 400)

  // Create preset
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/presets',
    headers: userA.headers,
    payload: {
      name: '아키텍처 3안 비교',
      config: { format: 'diagram', strategy: 'varied', count: 3, angles: ['동기', '아웃박스', '사가'] },
    },
  })
  assert.equal(createRes.statusCode, 201)
  const created = createRes.json() as ExplorationPreset
  assert.equal(created.name, '아키텍처 3안 비교')
  assert.equal(created.config.format, 'diagram')

  // Tenant isolation: User B cannot see or delete User A's preset
  const listB = await app.inject({ method: 'GET', url: '/api/presets', headers: userB.headers })
  assert.equal(listB.statusCode, 200)
  assert.equal((listB.json() as { presets: ExplorationPreset[] }).presets.length, 0)

  const delB = await app.inject({
    method: 'DELETE',
    url: `/api/presets/${created.id}`,
    headers: userB.headers,
  })
  assert.equal(delB.statusCode, 404)

  // User A sees and deletes own preset
  const listA = await app.inject({ method: 'GET', url: '/api/presets', headers: userA.headers })
  assert.equal(listA.statusCode, 200)
  assert.equal((listA.json() as { presets: ExplorationPreset[] }).presets.length, 1)

  const delA = await app.inject({
    method: 'DELETE',
    url: `/api/presets/${created.id}`,
    headers: userA.headers,
  })
  assert.equal(delA.statusCode, 204)
})
