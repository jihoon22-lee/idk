import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { empty } from '../src/lite.ts'
import { buildOfflineReportHtml } from '../src/report.ts'
import {
  buildOfflineBallotHtml,
  exportLensRecipe,
  normalizeIdkClip,
  verifyAndMergeVotes,
} from '../src/ballot.ts'
import type { Artifact, Candidate, Round } from '@idk/contracts/lite'

test('buildOfflineReportHtml pins exact CSP SHA-256 hash and strips secrets/emails/paths/pending hypotheses', () => {
  const state = empty()
  state.decisions = ['Keep minimal nav · contact owner@company.com with sk-proj-1234567890abcdefghijklmnop']
  state.pins = [{ id: 'p1', label: 'Path', value: 'Stored at /home/alice/secret/project' }]
  state.hypotheses = [
    {
      id: 'h-pending',
      statement: 'PENDING_SECRET_HYPOTHESIS',
      evidence: { pairAnswerIndices: [0], noteQuotes: [], confidence: 'low' },
      status: 'pending',
      createdAt: '2027-01-02T00:00:00Z',
    },
    {
      id: 'h-approved',
      statement: 'APPROVED_ROUND_HYPOTHESIS',
      evidence: { pairAnswerIndices: [0], noteQuotes: [], confidence: 'high' },
      status: 'accepted_round',
      createdAt: '2027-01-02T00:00:00Z',
    },
  ]
  state.rounds = [
    {
      id: 'r1',
      createdAt: '2027-01-02T00:00:00Z',
      goal: 'Design header',
      change: '',
      format: 'document',
      strategy: 'varied',
      action: 'new',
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
        {
          id: '11111111-1111-4111-8111-111111111111',
          angle: 'Clean',
          selected: true,
        },
      ],
    },
  ]

  const { html, cspHash, filename } = buildOfflineReportHtml(state, [], { title: 'Header Decision' })
  assert.equal(filename, 'Header-Decision.idk.report.html')

  // Verify inline script hash matches Node crypto SHA-256 exactly
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html)
  assert.ok(scriptMatch?.[1])
  const expectedHash = createHash('sha256').update(scriptMatch[1], 'utf8').digest('base64')
  assert.equal(cspHash, expectedHash)
  assert.ok(html.includes(`script-src 'sha256-${expectedHash}'`))

  // Sensitive values & pending hypotheses must be stripped
  assert.equal(html.includes('sk-proj-1234567890abcdefghijklmnop'), false)
  assert.equal(html.includes('owner@company.com'), false)
  assert.equal(html.includes('/home/alice/secret/project'), false)
  assert.equal(html.includes('11111111-1111-4111-8111-111111111111'), false)
  assert.equal(html.includes('PENDING_SECRET_HYPOTHESIS'), false)
  assert.ok(html.includes('APPROVED_ROUND_HYPOTHESIS'))
})

test('buildOfflineBallotHtml strips model/route/ticket and verifyAndMergeVotes rejects mismatched digests', () => {
  const c1: Candidate = {
    id: 'cand-a',
    angle: 'Angle A',
    route: { provider: 'openai', model: 'secret-model-alpha', via: 'server' },
    ticket: 'secret-ticket-1',
    notes: 'internal note',
  }
  const c2: Candidate = {
    id: 'cand-b',
    angle: 'Angle B',
    route: { provider: 'anthropic', model: 'secret-model-beta', via: 'server' },
    ticket: 'secret-ticket-2',
  }
  const a1: Artifact = {
    title: 'Option One',
    summary: 'S1',
    markdown: 'M1',
    parts: [],
    files: {},
    sources: [],
  }
  const a2: Artifact = {
    title: 'Option Two',
    summary: 'S2',
    markdown: 'M2',
    parts: [],
    files: {},
    sources: [],
  }
  const round: Round = {
    id: 'r1',
    createdAt: '2027-01-02T00:00:00Z',
    goal: 'Pick copy',
    change: '',
    format: 'document',
    strategy: 'varied',
    action: 'new',
    parents: [],
    blind: true,
    candidates: [c1, c2],
    pins: [],
    excluded: [],
    decisions: [],
    context: [],
    uploads: [],
    urls: [],
    search: false,
  }

  const ballot = buildOfflineBallotHtml(round, [
    { c: c1, a: a1 },
    { c: c2, a: a2 },
  ])
  assert.equal(ballot.html.includes('secret-model-alpha'), false)
  assert.equal(ballot.html.includes('secret-model-beta'), false)
  assert.equal(ballot.html.includes('secret-ticket-1'), false)
  assert.equal(ballot.html.includes('internal note'), false)

  const merged = verifyAndMergeVotes(ballot.ballotId, ballot.ballotDigest, ballot.candidateIds, [
    {
      kind: 'idk.votes',
      version: 1,
      ballotId: ballot.ballotId,
      ballotDigest: ballot.ballotDigest,
      voterAlias: 'alice',
      submittedAt: '2027-01-02T00:00:00Z',
      answers: [{ choice: 'left', note: '', leftId: 'cand-a', rightId: 'cand-b' }],
    },
    {
      kind: 'idk.votes',
      version: 1,
      ballotId: ballot.ballotId,
      ballotDigest: 'f'.repeat(64),
      voterAlias: 'tampered',
      submittedAt: '2027-01-02T00:00:00Z',
      answers: [{ choice: 'right', note: '', leftId: 'cand-a', rightId: 'cand-b' }],
    },
  ])
  assert.equal(merged.accepted.length, 1)
  assert.equal(merged.rejected.length, 1)
  assert.equal(merged.rejected[0]?.voterAlias, 'tampered')
})

test('exportLensRecipe and normalizeIdkClip produce clean cross-project payloads', () => {
  const state = empty()
  const c: Candidate = { id: 'c-1', angle: 'Monitor' }
  const a: Artifact = {
    title: 'Health Card',
    summary: 'Live check',
    markdown: '',
    parts: [],
    files: {},
    sources: [{ title: 'Status API', url: 'https://status.example.com/health.json' }],
  }
  const recipe = exportLensRecipe(state, c, a)
  assert.equal(recipe.kind, 'lens.recipe')
  assert.equal(recipe.widgets[0]?.source, 'json')
  assert.equal(recipe.placeholders?.TARGET_URL, 'https://status.example.com/health.json')

  const imported = normalizeIdkClip({
    kind: 'idk.clip',
    version: 1,
    sourceApp: 'ici',
    createdAt: '2027-01-02T00:00:00Z',
    title: 'Snap',
    goal: 'Check header',
    targetMode: 'direct',
    items: [{ label: 'A', mimeType: 'image/png', dataBase64: 'AAA=', width: 100, height: 100 }],
  })
  assert.equal(imported.items[0]?.dataUrl, 'data:image/png;base64,AAA=')
})
