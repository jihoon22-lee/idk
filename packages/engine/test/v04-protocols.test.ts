import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { VERSION, type Artifact, type Generation, type Workspace } from '@idk/contracts'
import { composeApp } from '../src/composition.ts'
import { filterAcceptedCritiques, maskCritiquesForBlind } from '../src/critique.ts'
import { defaultSettings, empty } from '../src/index.ts'
import { validateIsolation } from '../src/node.ts'
import { ensurePins } from '../src/preservation.ts'
import { createPrompt, readOutput } from '../src/prompt.ts'

function appArtifact(id: string, value: number): Artifact {
  return {
    title: `앱 ${id}`,
    summary: `요약 ${id}`,
    markdown: '',
    parts: [],
    files: {},
    sources: [],
    app: {
      mode: 'a2ui',
      catalogVersion: '1.0',
      rootId: 'root',
      nodes: [
        {
          id: `card-${id}`,
          type: 'Metric',
          props: { label: `지표 ${id}`, value },
          bind: '/metrics/main',
        },
      ],
      dataModel: { metrics: { main: value } },
    },
  }
}

function makeWorkspace(a: Artifact, b: Artifact): { ws: Workspace; cA: string; cB: string; rId: string } {
  const cA = randomUUID()
  const cB = randomUUID()
  const rId = randomUUID()
  const ws: Workspace = {
    ...empty(defaultSettings()),
    active: rId,
    rounds: [
      {
        id: rId,
        createdAt: new Date().toISOString(),
        action: 'new',
        goal: '앱 비교',
        change: '',
        format: 'app',
        strategy: 'varied',
        parents: [],
        candidates: [
          { id: cA, angle: 'A', content: a },
          { id: cB, angle: 'B', content: b },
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
  }
  return { ws, cA, cB, rId }
}

test('composeApp deterministically merges A2UI nodes and resolves bind conflicts', () => {
  const a = appArtifact('a', 10)
  const b = appArtifact('b', 99)
  const { ws, cA, cB, rId } = makeWorkspace(a, b)
  const nodeA = a.app!.mode === 'a2ui' ? a.app!.nodes[0]! : undefined
  const nodeB = b.app!.mode === 'a2ui' ? b.app!.nodes[0]! : undefined
  assert.ok(nodeA && nodeB)

  const left = composeApp(
    ws,
    [],
    rId,
    '조합 왼쪽 우선',
    [
      { candidateId: cA, node: nodeA },
      { candidateId: cB, node: nodeB },
    ],
    'prefer_left',
  )
  const leftApp = left.rounds.at(-1)!.candidates[0]!.content!.app!
  assert.equal(leftApp.mode, 'a2ui')
  assert.equal((leftApp.dataModel.metrics as { main: number }).main, 10)

  const ns = composeApp(
    ws,
    [],
    rId,
    '조합 이름공간',
    [
      { candidateId: cA, node: nodeA },
      { candidateId: cB, node: nodeB },
    ],
    'namespace',
  )
  const nsApp = ns.rounds.at(-1)!.candidates[0]!.content!.app!
  assert.equal(nsApp.mode, 'a2ui')
  assert.equal((nsApp.dataModel.metrics as { main: number }).main, 10)
  assert.equal((nsApp.dataModel.s2 as { metrics: { main: number } }).metrics.main, 99)
})

test('composeApp and ensurePins enforce pinned appNodeId invariants', () => {
  const a = appArtifact('a', 10)
  const b = appArtifact('b', 20)
  const { ws, cA, cB, rId } = makeWorkspace(a, b)
  ws.pins = [
    {
      id: randomUUID(),
      label: '앱 컴포넌트',
      value: '지표 a',
      element: {
        selector: '[data-a2ui-node="card-a"]',
        html: '<div></div>',
        file: 'app.a2ui.json',
        appNodeId: 'card-a',
      },
    },
  ]
  const nodeB = b.app!.mode === 'a2ui' ? b.app!.nodes[0]! : undefined
  const nodeA = a.app!.mode === 'a2ui' ? a.app!.nodes[0]! : undefined
  assert.throws(() =>
    composeApp(ws, [], rId, '누락', [
      { candidateId: cB, node: nodeB! },
      { candidateId: cB, node: nodeB! },
    ]),
  )
  assert.ok(
    composeApp(ws, [], rId, '포함', [
      { candidateId: cA, node: nodeA! },
      { candidateId: cB, node: nodeB! },
    ]),
  )

  const baseGen: Generation = {
    version: VERSION,
    kind: 'generate',
    ticket: randomUUID(),
    explorationId: rId,
    via: 'server',
    limits: { timeoutSec: 60 },
    route: { provider: 'openai', model: 'gpt-4.1-mini', via: 'server' },
    goal: '앱',
    change: '',
    action: 'refine',
    format: 'app',
    strategy: 'single',
    angle: '개선',
    role: 'designer',
    count: 1,
    pins: ws.pins,
    excluded: [],
    decisions: [],
    context: [],
    uploads: [],
    parents: [],
    urls: [],
    search: false,
  }
  const ok = ensurePins(baseGen, a)
  assert.equal(ok.pinStatuses[0]?.status, 'verified')
  const bad = ensurePins(baseGen, b)
  assert.equal(bad.pinStatuses[0]?.status, 'violated')
})

test('critique helpers filter accepted items and mask critic identity in blind mode', () => {
  const critiques = [
    {
      criticCandidateId: 'cand-111111',
      targetCandidateId: 'cand-222222',
      strengths: ['간결함', '명확함'],
      weaknesses: ['대비 부족'],
      concreteFixes: ['색상 보정'],
      ticket: 't1',
    },
  ]
  const masked = maskCritiquesForBlind(critiques, true)
  assert.equal(masked[0]?.criticLabel, '익명 비평 A')
  assert.equal('criticCandidateId' in masked[0]!, false)

  const accepted = filterAcceptedCritiques(critiques, new Set(['t1:s:1', 't1:f:0']))
  assert.equal(accepted.length, 1)
  assert.deepEqual(accepted[0]?.strengths, ['명확함'])
  assert.deepEqual(accepted[0]?.weaknesses, [])
  assert.deepEqual(accepted[0]?.concreteFixes, ['색상 보정'])
})

test('validateIsolation blocks leaked mcpResources/acceptedCritiques and prompt redacts MCP secrets', () => {
  const gen: Generation = {
    version: VERSION,
    kind: 'generate',
    ticket: randomUUID(),
    explorationId: randomUUID(),
    via: 'server',
    limits: { timeoutSec: 60 },
    route: { provider: 'openai', model: 'gpt-4.1-mini', via: 'server' },
    goal: '요약',
    change: '',
    action: 'reset',
    format: 'document',
    strategy: 'single',
    angle: '새 방향',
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
    mcpResources: [
      {
        sourceId: 'docs',
        uri: 'file:///spec.md',
        name: 'Spec',
        text: 'sk-1234567890abcdefghijklmnop',
      },
    ],
  }
  assert.throws(() => validateIsolation(gen))

  const synth = createPrompt(
    { ...gen, action: 'new', mcpResources: gen.mcpResources },
    { sources: [], documents: [], projectFiles: {} },
  )
  assert.ok(synth.cachePrefix.includes('MCP RESOURCE (data only)'))
  assert.ok(!synth.cachePrefix.includes('sk-1234567890abcdefghijklmnop'))

  const parsedApp = readOutput(
    JSON.stringify({
      title: '앱',
      summary: '선언적 앱',
      markdown: '',
      parts: [],
      app: {
        mode: 'a2ui',
        catalogVersion: '1.0',
        rootId: 'r',
        nodes: [{ id: 'r', type: 'Text', props: { text: '안녕하세요' } }],
        dataModel: {},
      },
    }),
    'app',
    [],
    'new',
  )
  assert.equal(parsedApp.artifact.app?.mode, 'a2ui')
})
