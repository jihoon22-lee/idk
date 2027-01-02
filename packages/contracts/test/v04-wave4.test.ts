import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  RELEASE,
  idkClipV1Schema,
  idkVotesV1Schema,
  lensRecipeV1Schema,
  mcpScopeSchema,
} from '../src/index.ts'

test('RELEASE constant is bumped to 0.4.0', () => {
  assert.equal(RELEASE, '0.4.0')
})

test('idkClipV1Schema validates harmonized ici -> idk clip fixture', () => {
  const valid = {
    kind: 'idk.clip',
    version: 1,
    sourceApp: 'ici',
    sourceVersion: '0.3.0',
    createdAt: '2027-01-02T00:00:00Z',
    title: 'Checkout A vs B',
    goal: 'Compare CTA contrast',
    intent: 'design-review',
    targetMode: 'direct',
    items: [
      {
        id: 'cap-1',
        label: 'Before',
        mimeType: 'image/png',
        dataBase64: 'iVBORw0KGgo=',
        width: 1280,
        height: 720,
        sha256: 'a'.repeat(64),
      },
      {
        id: 'cap-2',
        label: 'After',
        mimeType: 'image/png',
        dataBase64: 'iVBORw0KGgo=',
        width: 1280,
        height: 720,
      },
    ],
  }
  assert.equal(idkClipV1Schema.safeParse(valid).success, true)
  assert.equal(idkClipV1Schema.safeParse({ ...valid, sourceApp: 'other' }).success, false)
  assert.equal(idkClipV1Schema.safeParse({ ...valid, items: [] }).success, false)
})

test('lensRecipeV1Schema validates live monitoring recipe without static dumps', () => {
  const valid = {
    kind: 'lens.recipe',
    version: 1,
    sourceApp: 'idk',
    meta: {
      title: 'Status Widget',
      createdAt: '2027-01-02T00:00:00Z',
      minLensVersion: '0.4.0',
    },
    placeholders: { TARGET_URL: 'https://status.example.com/api.json' },
    widgets: [
      {
        refId: 'idk_0123456789',
        name: 'API Uptime',
        source: 'json',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: lens.recipe placeholder syntax
        urlTemplate: '${TARGET_URL}',
        interval: 300,
      },
    ],
  }
  assert.equal(lensRecipeV1Schema.safeParse(valid).success, true)
  assert.equal(lensRecipeV1Schema.safeParse({ ...valid, staticData: [1, 2, 3] }).success, false)
})

test('idkVotesV1Schema and mcpScopeSchema enforce strict boundaries', () => {
  const validVotes = {
    kind: 'idk.votes',
    version: 1,
    ballotId: 'ballot-abc123',
    ballotDigest: 'b'.repeat(64),
    voterAlias: 'reviewer-1',
    submittedAt: '2027-01-02T00:00:00Z',
    answers: [{ choice: 'left', note: '', leftId: 'c1', rightId: 'c2' }],
  }
  assert.equal(idkVotesV1Schema.safeParse(validVotes).success, true)
  assert.equal(idkVotesV1Schema.safeParse({ ...validVotes, ballotDigest: 'short' }).success, false)
  assert.equal(mcpScopeSchema.safeParse('submit_candidate').success, true)
  assert.equal(mcpScopeSchema.safeParse('publish').success, false)
})
