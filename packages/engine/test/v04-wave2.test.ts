import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { VERSION, type Artifact, type Generation, type Workspace } from '@idk/contracts'
import { AstConflictError, composeAstCode, extractAstUnits, mergeImportDeclarations } from '../src/ast-mix.ts'
import { defaultSettings, empty } from '../src/index.ts'
import {
  defaultMapElitesSpace,
  draftPromptForEmptyCell,
  mapCandidatesToCells,
  moveCandidatePlacement,
  syncMapElitesPlacements,
} from '../src/map-elites.ts'
import { answerPair, expectedInfoGain, newReview, nextPair, reviewScores } from '../src/match.ts'
import { validateIsolation } from '../src/node.ts'

test('extractAstUnits parses TS, CSS, HTML, Python, and Rust structural blocks', () => {
  const ts = `import { useState } from 'react'\n\nexport function useFilter(items: string[]) {\n  const [q] = useState('')\n  return items.filter(i => i.includes(q))\n}\n\nexport function Panel() {\n  return <div>{useFilter([])}</div>\n}\n`
  const tsUnits = extractAstUnits('c1', 'App.tsx', ts)
  assert.ok(tsUnits.some((u) => u.kind === 'import' && u.name === 'react'))
  assert.ok(tsUnits.some((u) => u.kind === 'hook' && u.name === 'useFilter'))
  const panel = tsUnits.find((u) => u.kind === 'component' && u.name === 'Panel')
  assert.ok(panel)
  assert.ok(panel.dependsOn.includes('useFilter'))

  const cssUnits = extractAstUnits('c1', 'style.css', ':root { --a: 1; }\n.card { color: red; }')
  assert.equal(cssUnits.length, 2)
  assert.equal(cssUnits[0]?.kind, 'css_root_tokens')

  const htmlUnits = extractAstUnits(
    'c1',
    'index.html',
    '<header id="top"><h1>Hi</h1></header><section data-idk="hero">Body</section>',
  )
  assert.equal(htmlUnits.length, 2)
  assert.equal(htmlUnits[1]?.name, 'hero')

  const pyUnits = extractAstUnits('c1', 'main.py', 'import os\n\ndef compute(x):\n    return x + 1\n')
  assert.ok(pyUnits.some((u) => u.kind === 'import'))
  assert.ok(pyUnits.some((u) => u.kind === 'function' && u.name === 'compute'))

  const rsUnits = extractAstUnits(
    'c1',
    'lib.rs',
    'use std::fmt;\n\npub fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n',
  )
  assert.ok(rsUnits.some((u) => u.kind === 'import'))
  assert.ok(rsUnits.some((u) => u.kind === 'function' && u.name === 'add' && u.exported))
})

test('mergeImportDeclarations unions named specifiers and composeAstCode detects conflicts deterministically', () => {
  const merged = mergeImportDeclarations([
    "import { useState, useMemo } from 'react'",
    "import { useEffect, useState } from 'react'",
    "import React, { useRef } from 'react'",
  ])
  assert.equal(merged.length, 1)
  assert.equal(merged[0], "import React, { useEffect, useMemo, useRef, useState } from 'react'")

  const fileA =
    "import { useState } from 'react'\n\nexport function helper() { return 1 }\n\nexport function ViewA() { return helper() }\n"
  const fileB =
    "import { useMemo } from 'react'\n\nexport function helper() { return 2 }\n\nexport function ViewB() { return useMemo(() => 3, []) }\n"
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
        goal: 'AST 조합',
        change: '',
        format: 'code',
        strategy: 'varied',
        parents: [],
        candidates: [
          {
            id: cA,
            angle: 'A',
            content: {
              title: 'A',
              summary: '',
              markdown: '',
              parts: [],
              files: { 'App.tsx': fileA },
              sources: [],
            },
          },
          {
            id: cB,
            angle: 'B',
            content: {
              title: 'B',
              summary: '',
              markdown: '',
              parts: [],
              files: { 'App.tsx': fileB },
              sources: [],
            },
          },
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
  const unitsA = extractAstUnits(cA, 'App.tsx', fileA)
  const unitsB = extractAstUnits(cB, 'App.tsx', fileB)
  const pickIds = [...unitsA, ...unitsB].map((u) => u.id)

  assert.throws(
    () =>
      composeAstCode(ws, [], rId, {
        title: '충돌 테스트',
        files: [{ path: 'App.tsx', strategy: 'unit_pick', selectedUnitIds: pickIds }],
      }),
    (err: unknown) => err instanceof AstConflictError && err.conflicts[0]?.name === 'helper',
  )

  const resolved = composeAstCode(ws, [], rId, {
    title: '해결 테스트',
    files: [
      {
        path: 'App.tsx',
        strategy: 'unit_pick',
        selectedUnitIds: pickIds,
        conflictResolutions: { 'App.tsx:helper': 'right' },
      },
    ],
  })
  const out = resolved.rounds.at(-1)!.candidates[0]!.content!.files['App.tsx']!
  assert.ok(out.includes("import { useMemo, useState } from 'react'"))
  assert.ok(out.includes('return 2'))
  assert.ok(!out.includes('return 1'))
  assert.ok(out.includes('ViewA'))
  assert.ok(out.includes('ViewB'))
})

test('MAP-Elites computes free heuristic placements, preserves manual overrides, and masks scores when blind', () => {
  const artA: Artifact = {
    title: '간단',
    summary: '',
    markdown: '짧은 글',
    parts: [],
    files: {},
    sources: [],
  }
  const artB: Artifact = {
    title: '상세',
    summary: '',
    markdown: '긴 문서 '.repeat(500),
    parts: [],
    files: { 'a.ts': 'export const x = 1\n'.repeat(120) },
    sources: [],
  }
  let space = defaultMapElitesSpace()
  space = syncMapElitesPlacements(space, [
    { id: 'a', artifact: artA },
    { id: 'b', artifact: artB },
  ])
  assert.equal(space.placements.a?.origin, 'heuristic')
  assert.ok(space.placements.b!.yValue > space.placements.a!.yValue)

  space = moveCandidatePlacement(space, 'a', 90, 10)
  assert.equal(space.placements.a?.origin, 'manual')
  const resynced = syncMapElitesPlacements(space, [
    { id: 'a', artifact: artA },
    { id: 'b', artifact: artB },
  ])
  assert.equal(resynced.placements.a?.xValue, 90)
  assert.equal(resynced.placements.a?.origin, 'manual')

  const blindCells = mapCandidatesToCells(resynced, [{ id: 'a', title: 'A', rating: 88 }], true)
  const entry = [...blindCells.values()][0]?.[0]
  assert.equal(entry?.score, undefined)

  const prompt = draftPromptForEmptyCell(resynced, { x: 4, y: 0 })
  assert.ok(prompt.includes('실험적'))
  assert.ok(prompt.includes('단순함'))
})

test('Fisher InfoGain Dueling Bandits stay numerically stable for n=2..16 and emit finite ciWidth/infoGain', () => {
  assert.ok(expectedInfoGain(0, 0, 2) > expectedInfoGain(3, 0, 0.2))
  for (const n of [2, 6, 7, 12, 16]) {
    const ids = Array.from({ length: n }, (_, i) => `c${i}`)
    let review = newReview(ids, { adaptive: n > 6 })
    for (let step = 0; step < Math.min(10, n); step++) {
      const pair = nextPair(review)
      if (!pair) break
      review = answerPair(review, step % 2 === 0 ? 'left' : 'right', '', {
        leftId: pair[0],
        rightId: pair[1],
      })
    }
    const scores = reviewScores(review)
    assert.equal(scores.length, n)
    for (const row of scores) {
      assert.ok(Number.isFinite(row.rating))
      assert.ok(
        row.ciWidth !== undefined && Number.isFinite(row.ciWidth) && row.ciWidth >= 0 && row.ciWidth <= 100,
      )
      assert.ok(row.infoGain !== undefined && Number.isFinite(row.infoGain) && row.infoGain >= 0)
    }
  }
})

test('validateIsolation rejects pending or dismissed preference hypotheses leaked into context or decisions', () => {
  const base: Generation = {
    version: VERSION,
    kind: 'generate',
    ticket: randomUUID(),
    explorationId: randomUUID(),
    via: 'server',
    limits: { timeoutSec: 60 },
    route: { provider: 'openai', model: 'gpt-4.1-mini', via: 'server' },
    goal: '검증',
    change: '',
    action: 'new',
    format: 'document',
    strategy: 'single',
    angle: '관점',
    role: 'planner',
    count: 1,
    pins: [],
    excluded: [],
    decisions: [],
    context: ['표보다 카드형 요약을 선호한다'],
    uploads: [],
    parents: [],
    urls: [],
    search: false,
    knownHypotheses: [
      {
        id: randomUUID(),
        statement: '표보다 카드형 요약을 선호한다',
        evidence: { pairAnswerIndices: [0], noteQuotes: ['카드형 좋음'], confidence: 'medium' },
        status: 'pending',
        createdAt: new Date().toISOString(),
      },
    ],
  }
  assert.throws(() => validateIsolation(base), /미승인 또는 무시된 선호 가설/)

  const approved = {
    ...base,
    knownHypotheses: [{ ...base.knownHypotheses![0]!, status: 'accepted_round' as const }],
  }
  assert.doesNotThrow(() => validateIsolation(approved))
})
