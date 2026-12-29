import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PORTABLE_VERSION,
  STATE_VERSION,
  WIRE_VERSION,
  artifactSchema,
  bindExecution,
  isActive,
  jobSchema,
  safePathSchema,
  tableSchema,
  ticketOf,
  type ExecutionRequest,
  type Job,
  type Workspace,
} from '../src/index.ts'

const uuid = () => crypto.randomUUID()
const seal = 'a'.repeat(64)

function baseCommon(ticket = 't-1', explorationId = 'round-1', via: 'server' | 'runner' = 'server') {
  return {
    version: WIRE_VERSION,
    ticket,
    explorationId,
    via,
    limits: { timeoutSec: 60 },
  }
}

test('version constants are aligned', () => {
  assert.equal(WIRE_VERSION, 1)
  assert.equal(STATE_VERSION, 1)
  assert.equal(PORTABLE_VERSION, 1)
})

test('safePathSchema accepts safe relative paths and rejects traversal, Windows drives, null bytes, .git and prototype keys', () => {
  for (const valid of ['index.html', 'src/app.ts', 'a/b-c_1.test.tsx', '한글/파일.md', 'dir/.env.example']) {
    assert.equal(safePathSchema.safeParse(valid).success, true, valid)
  }
  for (const bad of [
    '',
    'a'.repeat(501),
    '/etc/passwd',
    'a/b/',
    'a//b',
    'a\\b.ts',
    'C:/Windows/System32',
    'c:file.txt',
    'D:nested/file.ts',
    'a\0b.ts',
    'a\nb.ts',
    'a\rb.ts',
    'a\uD800b.ts',
    '.',
    '..',
    './a.ts',
    '../secret.txt',
    'a/../b.ts',
    '.git',
    '.git/config',
    'sub/.git/HEAD',
    '__proto__',
    'a/__proto__/b',
    'prototype',
    'a/prototype/b',
    'constructor',
    'a/constructor',
  ]) {
    assert.equal(safePathSchema.safeParse(bad).success, false, bad)
  }
})

test('tableSchema enforces column/row bounds, matching widths and nonnegative weights', () => {
  assert.equal(
    tableSchema.safeParse({
      columns: ['옵션', '속도', '비용'],
      rows: [
        ['A', '4', '3'],
        ['B', '5', '2'],
      ],
      weights: [1, 2],
    }).success,
    true,
  )
  assert.equal(tableSchema.safeParse({ columns: ['하나'], rows: [['1']] }).success, false)
  assert.equal(tableSchema.safeParse({ columns: ['A', 'B'], rows: [] }).success, false)
  assert.equal(tableSchema.safeParse({ columns: ['A', 'B'], rows: [['only-one']] }).success, false)
  assert.equal(
    tableSchema.safeParse({ columns: ['A', 'B'], rows: [['1', '2']], weights: [-1] }).success,
    false,
  )
  assert.equal(
    tableSchema.safeParse({
      columns: Array.from({ length: 25 }, (_, i) => 'c' + i),
      rows: [Array.from({ length: 25 }, () => '1')],
    }).success,
    false,
  )
  assert.equal(tableSchema.safeParse({ columns: ['A', 'B'], rows: [['ok', 'bad\0cell']] }).success, false)
})

test('artifactSchema requires concrete content and validates files, citations and rich fields', () => {
  const emptyArtifact = {
    title: '제목',
    summary: '   ',
    markdown: '  ',
    parts: [],
    files: {},
    sources: [],
  }
  assert.equal(artifactSchema.safeParse(emptyArtifact).success, false)
  assert.equal(artifactSchema.safeParse({ ...emptyArtifact, markdown: '본문' }).success, true)
  assert.equal(artifactSchema.safeParse({ ...emptyArtifact, summary: '요약' }).success, true)
  assert.equal(
    artifactSchema.safeParse({ ...emptyArtifact, files: { 'index.html': '<h1>ok</h1>' } }).success,
    true,
  )
  assert.equal(
    artifactSchema.safeParse({
      ...emptyArtifact,
      table: { columns: ['A', 'B'], rows: [['1', '2']] },
    }).success,
    true,
  )
  assert.equal(
    artifactSchema.safeParse({
      ...emptyArtifact,
      media: [{ src: 'data:image/png;base64,AA==', alt: 'img' }],
    }).success,
    true,
  )
  assert.equal(
    artifactSchema.safeParse({
      ...emptyArtifact,
      diagram: { kind: 'mermaid', code: 'graph TD; A-->B;' },
    }).success,
    true,
  )
  assert.equal(
    artifactSchema.safeParse({
      ...emptyArtifact,
      slides: [{ id: 's1', title: '표지', body: '내용', layout: 'cover' }],
    }).success,
    true,
  )
  assert.equal(artifactSchema.safeParse({ ...emptyArtifact, files: { 'C:/bad.ts': 'x' } }).success, false)
  assert.equal(
    artifactSchema.safeParse({
      ...emptyArtifact,
      markdown: '본문',
      sources: [{ url: 'http://insecure.example', title: 'bad' }],
    }).success,
    false,
  )
})

test('jobSchema validates all 5 kinds, sources up to 60 and execution bindings', () => {
  const candidateId = uuid()
  const buildId = uuid()
  const runId = uuid()
  const binding = { candidateId, revision: 1 }

  // 1. inspect
  assert.equal(
    jobSchema.safeParse({
      ...baseCommon(),
      kind: 'inspect',
      source: { kind: 'local', ref: '/workspace/app' },
    }).success,
    true,
  )

  // 2. publish (strict, runner-only, confirmed: true)
  const validPublish = {
    ...baseCommon('t-pub', 'round-1', 'runner'),
    kind: 'publish',
    channel: 'git',
    buildId,
    runId,
    seal,
    confirmed: true,
  }
  assert.equal(jobSchema.safeParse(validPublish).success, true)
  assert.equal(jobSchema.safeParse({ ...validPublish, via: 'server' }).success, false)
  assert.equal(jobSchema.safeParse({ ...validPublish, confirmed: false }).success, false)
  assert.equal(jobSchema.safeParse({ ...validPublish, extra: true }).success, false)

  // 3. apply (with binding)
  assert.equal(
    jobSchema.safeParse({
      ...baseCommon('t-apply', 'round-1', 'runner'),
      kind: 'apply',
      binding,
      buildId,
      paths: ['src/index.ts'],
    }).success,
    true,
  )
  assert.equal(
    jobSchema.safeParse({
      ...baseCommon('t-apply', 'round-1', 'runner'),
      kind: 'apply',
      binding: { ...binding, extra: 1 },
      buildId,
    }).success,
    false,
  )

  // 4. build (with binding & deletePaths)
  assert.equal(
    jobSchema.safeParse({
      ...baseCommon('t-build', 'round-1', 'runner'),
      kind: 'build',
      binding,
      location: 'local',
      files: { 'src/app.ts': 'export const ok = true' },
      deletePaths: ['src/old.ts'],
      cloudConsent: false,
      commands: { build: ['pnpm', 'build'], port: 3000 },
    }).success,
    true,
  )
  assert.equal(
    jobSchema.safeParse({
      ...baseCommon('t-build', 'round-1', 'runner'),
      kind: 'build',
      location: 'local',
      files: {},
      deletePaths: ['../outside.ts'],
      cloudConsent: false,
    }).success,
    false,
  )

  // 5. generate (with 60 sources allowed, 61 rejected; 80 excluded allowed, 81 rejected)
  const makeSources = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ url: `https://example.org/doc-${i}`, title: `Doc ${i}` }))
  const baseGenerate = {
    ...baseCommon('t-gen', 'round-1', 'server'),
    kind: 'generate' as const,
    route: { provider: 'compatible', model: 'fixture', via: 'server' as const },
    goal: '목표',
    change: '',
    action: 'mix' as const,
    format: 'research' as const,
    strategy: 'varied' as const,
    angle: '관점',
    role: 'planner' as const,
    count: 3,
    pins: [],
    excluded: Array.from({ length: 80 }, (_, i) => `ex-${i}`),
    decisions: [],
    context: [],
    uploads: [],
    parents: [
      {
        id: 'p1',
        title: '부모',
        summary: '요약',
        markdown: '본문',
        files: {},
        sources: makeSources(60),
      },
    ],
    urls: [],
    search: false,
  }
  assert.equal(jobSchema.safeParse(baseGenerate).success, true)
  assert.equal(
    jobSchema.safeParse({
      ...baseGenerate,
      parents: [{ ...baseGenerate.parents[0], sources: makeSources(61) }],
    }).success,
    false,
  )
  assert.equal(
    jobSchema.safeParse({
      ...baseGenerate,
      excluded: Array.from({ length: 81 }, (_, i) => `ex-${i}`),
    }).success,
    false,
  )
})

test('bindExecution advances buildTicket and appliedTicket immutably and guards preconditions', () => {
  const roundId = uuid()
  const candidateId = uuid()
  const rejectedId = uuid()
  const state: Workspace = {
    version: 1,
    active: roundId,
    rounds: [
      {
        id: roundId,
        createdAt: new Date().toISOString(),
        action: 'new',
        goal: '구현',
        change: '',
        format: 'code',
        strategy: 'single',
        parents: [],
        candidates: [
          { id: candidateId, angle: 'a', appliedTicket: 'old-apply' },
          { id: rejectedId, angle: 'b', rejected: true },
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
      location: 'local',
      via: 'runner',
      strategy: 'single',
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

  const applyBeforeBuild: ExecutionRequest = {
    ...baseCommon('apply-1', roundId, 'runner'),
    kind: 'apply',
    binding: { candidateId, revision: 1 },
    buildId: uuid(),
  }
  assert.equal(bindExecution(state, applyBeforeBuild), undefined)

  const buildReq: ExecutionRequest = {
    ...baseCommon('build-1', roundId, 'runner'),
    kind: 'build',
    binding: { candidateId, revision: 1 },
    location: 'local',
    files: { 'a.ts': 'export const a = 1' },
    cloudConsent: false,
  }
  const built = bindExecution(state, buildReq)
  assert.ok(built)
  assert.equal(built.rounds[0].candidates[0].buildTicket, 'build-1')
  assert.equal(built.rounds[0].candidates[0].appliedTicket, undefined)
  assert.equal(state.rounds[0].candidates[0].buildTicket, undefined)
  assert.equal(state.rounds[0].candidates[0].appliedTicket, 'old-apply')

  const applied = bindExecution(built, applyBeforeBuild)
  assert.ok(applied)
  assert.equal(applied.rounds[0].candidates[0].buildTicket, 'build-1')
  assert.equal(applied.rounds[0].candidates[0].appliedTicket, 'apply-1')

  // Rejects missing binding, inactive round, and rejected candidate.
  assert.equal(bindExecution(state, { ...buildReq, binding: undefined }), undefined)
  assert.equal(bindExecution(state, { ...buildReq, explorationId: uuid() }), undefined)
  assert.equal(
    bindExecution(state, { ...buildReq, binding: { candidateId: rejectedId, revision: 1 } }),
    undefined,
  )
})

test('ticketOf and isActive reflect job payload and lifecycle status', () => {
  const makeJob = (status: Job['status'], ticket?: unknown): Job => ({
    id: 'j1',
    projectId: 'p1',
    status,
    payload: ticket === undefined ? {} : { ticket },
    logs: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    cancelRequested: false,
  })
  assert.equal(ticketOf(makeJob('queued', 't-42')), 't-42')
  assert.equal(ticketOf(makeJob('queued')), '')
  assert.equal(isActive(makeJob('queued')), true)
  assert.equal(isActive(makeJob('running')), true)
  for (const status of ['succeeded', 'failed', 'cancelled', 'unknown'] as const) {
    assert.equal(isActive(makeJob(status)), false, status)
  }
})
