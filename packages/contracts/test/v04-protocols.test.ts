import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  AGUI_INLINE_NOTIFY_MAX_BYTES,
  VERSION,
  a2aCardSchema,
  a2uiDocumentSchema,
  artifactSchema,
  critiqueEntrySchema,
  elicitationFormSchema,
  formats,
  isAgUiEventType,
  isBillableJobKind,
  jobSchema,
  mcpAppManifestSchema,
  runnerCapabilitiesSchema,
} from '../src/index.ts'

test('formats, billable kinds, and AG-UI event type guard include v0.4 contracts', () => {
  assert.equal(formats.app, '인터랙티브 앱')
  assert.equal(isBillableJobKind('generate'), true)
  assert.equal(isBillableJobKind('critique'), true)
  assert.equal(isBillableJobKind('synthesize'), true)
  assert.equal(isBillableJobKind('elicit'), true)
  assert.equal(isBillableJobKind('build'), false)
  assert.equal(isBillableJobKind('apply'), false)
  assert.equal(isAgUiEventType('TEXT_MESSAGE_CONTENT'), true)
  assert.equal(isAgUiEventType('ELICITATION_REQUESTED'), true)
  assert.equal(isAgUiEventType('UNKNOWN_EVENT'), false)
  assert.equal(AGUI_INLINE_NOTIFY_MAX_BYTES, 5_400)
})

test('a2uiDocumentSchema validates declarative trees and rejects excessive depth or invalid bindings', () => {
  const valid = a2uiDocumentSchema.safeParse({
    mode: 'a2ui',
    catalogVersion: '1.0',
    rootId: 'root',
    nodes: [
      {
        id: 'root',
        type: 'Column',
        children: [
          { id: 'kpi-1', type: 'Metric', props: { label: '매출', value: 42 }, bind: '/metrics/sales' },
          { id: 'btn-1', type: 'Button', props: { label: '확인' }, action: { name: 'confirm' } },
        ],
      },
    ],
    dataModel: { metrics: { sales: 42 } },
  })
  assert.equal(valid.success, true)

  const badBind = a2uiDocumentSchema.safeParse({
    mode: 'a2ui',
    catalogVersion: '1.0',
    rootId: 'root',
    nodes: [{ id: 'n1', type: 'Text', bind: 'no-leading-slash' }],
    dataModel: {},
  })
  assert.equal(badBind.success, false)

  // Depth 13 should be rejected (max depth is 12)
  let deep: Record<string, unknown> = { id: 'leaf', type: 'Text', props: { text: 'hi' } }
  for (let i = 0; i < 12; i++) {
    deep = { id: `d${i}`, type: 'Column', children: [deep] }
  }
  assert.equal(
    a2uiDocumentSchema.safeParse({
      mode: 'a2ui',
      catalogVersion: '1.0',
      rootId: 'd11',
      nodes: [deep],
      dataModel: {},
    }).success,
    false,
  )
})

test('mcpAppManifestSchema, a2aCardSchema, elicitationFormSchema, and artifactSchema accept valid payloads', () => {
  assert.equal(
    mcpAppManifestSchema.safeParse({
      mode: 'mcp_app',
      entryHtml: 'app.html',
      capabilities: ['state_sync', 'theme_tokens'],
      declaredActions: [{ name: 'refresh', label: '새로고침', schema: {} }],
      preferredHeight: 480,
      resourceUri: 'ui://dashboard/main',
    }).success,
    true,
  )

  assert.equal(
    mcpAppManifestSchema.safeParse({
      mode: 'mcp_app',
      entryHtml: '../escape.html',
      capabilities: [],
      declaredActions: [],
    }).success,
    false,
  )

  assert.equal(
    a2aCardSchema.safeParse({
      id: 'agent-1',
      name: 'Critic Agent',
      description: 'Independent reviewer',
      url: 'https://agent.example.com',
      protocolVersion: '0.2',
      capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: false },
      skills: [{ id: 'review', name: 'Review', tags: ['ux'] }],
      digest: 'a'.repeat(64),
    }).success,
    true,
  )

  const form = {
    id: 'elicit-1',
    questions: [
      {
        id: 'density',
        prompt: '정보 밀도를 고르세요',
        kind: 'single' as const,
        allowOther: false,
        options: [
          { id: 'calm', title: '여유롭게', summary: '핵심만 크게 표시' },
          { id: 'dense', title: '조밀하게', summary: '한 화면에 많은 정보' },
        ],
      },
    ],
  }
  assert.equal(elicitationFormSchema.safeParse(form).success, true)
  // Reject 4 options (must be 2-3)
  assert.equal(
    elicitationFormSchema.safeParse({
      ...form,
      questions: [
        {
          ...form.questions[0],
          options: [
            ...form.questions[0].options,
            { id: 'o3', title: '3', summary: '3' },
            { id: 'o4', title: '4', summary: '4' },
          ],
        },
      ],
    }).success,
    false,
  )

  const art = artifactSchema.safeParse({
    title: '사전 선택',
    summary: '',
    markdown: '',
    parts: [],
    files: {},
    sources: [],
    elicitation: form,
  })
  assert.equal(art.success, true)

  assert.equal(
    critiqueEntrySchema.safeParse({
      criticCandidateId: randomUUID(),
      targetCandidateId: randomUUID(),
      strengths: ['명확한 계층'],
      weaknesses: ['모바일 여백 부족'],
      concreteFixes: ['패딩 조정'],
      ticket: randomUUID(),
    }).success,
    true,
  )

  assert.equal(runnerCapabilitiesSchema.safeParse({ mcpRead: true, agui: true, a2a: false }).success, true)
})

test('jobSchema supports critique, synthesize, and elicit kinds with strict validation', () => {
  const base = {
    version: VERSION,
    ticket: randomUUID(),
    explorationId: randomUUID(),
    via: 'server' as const,
    limits: { timeoutSec: 60, maxTokens: 4096 },
    route: { provider: 'openai', model: 'gpt-4.1-mini', via: 'server' as const },
    goal: '대시보드 탐색',
    change: '',
    action: 'critique' as const,
    format: 'app' as const,
    strategy: 'single' as const,
    angle: '객관적 비평',
    role: 'reviewer' as const,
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
  assert.equal(jobSchema.safeParse({ ...base, kind: 'critique' }).success, true)
  assert.equal(jobSchema.safeParse({ ...base, kind: 'synthesize', action: 'synthesize' }).success, true)
  assert.equal(jobSchema.safeParse({ ...base, kind: 'elicit', action: 'elicit' }).success, true)
})
