import assert from 'node:assert/strict'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { composeDiagram, extractMermaidBlocks } from '../packages/engine/src/composition.ts'
import { empty } from '../packages/engine/src/lite.ts'
import { readAttachment } from '../packages/engine/src/material.ts'

const MAX_EVENT_LOOP_LAG_P99_MS = 100

// 1) Measure event-loop delay while worker_threads parses a synthetic ~5 MiB CSV attachment
const rows: string[] = ['id,category,score,summary']
for (let i = 0; i < 65_000; i++) {
  rows.push(`${i},cat-${i % 12},${(i * 17) % 100},"합성 성능 측정 항목 ${i} — 이벤트 루프 블로킹 검증"`)
}
const csvBuffer = Buffer.from(rows.join('\n'), 'utf8')
assert.ok(csvBuffer.byteLength >= 4 * 1024 * 1024, 'expected >= 4 MiB CSV fixture')
const csvBase64 = csvBuffer.toString('base64')

const h = monitorEventLoopDelay({ resolution: 10 })
h.enable()
const parseStart = performance.now()
const parsed = await readAttachment({
  name: 'bench-large.csv',
  mimeType: 'text/csv',
  data: csvBase64,
})
const parseMs = Math.round((performance.now() - parseStart) * 10) / 10
h.disable()

const p99LagMs = Math.round((h.percentile(99) / 1e6) * 100) / 100
assert.ok(parsed.text.includes('category'), 'expected parsed CSV output')
assert.ok(
  p99LagMs <= MAX_EVENT_LOOP_LAG_P99_MS,
  `Event-loop lag p99 during worker parse (${p99LagMs}ms) exceeded ${MAX_EVENT_LOOP_LAG_P99_MS}ms budget`,
)

// 2) Benchmark deterministic Mermaid block extraction & composition
const diagramA = [
  'flowchart TD',
  '  subgraph API[API 계층]',
  '    A1[요청 검증] --> A2[인증 확인]',
  '  end',
  '  subgraph Queue[큐 계층]',
  '    Q1[작업 등록] --> Q2[워커 실행]',
  '  end',
  '  A2 --> Q1',
].join('\n')

const diagramB = [
  'flowchart TD',
  '  subgraph Cache[캐시 계층]',
  '    C1[조회] --> C2[갱신]',
  '  end',
  '  C2 --> Done[응답]',
].join('\n')

const ws = empty()
const roundId = 'bench-round-1'
ws.active = roundId
ws.rounds = [
  {
    id: roundId,
    createdAt: new Date().toISOString(),
    action: 'new',
    goal: '아키텍처 비교',
    change: '',
    format: 'diagram',
    strategy: 'varied',
    blind: false,
    parents: [],
    pins: [],
    decisions: [],
    excluded: [],
    context: [],
    uploads: [],
    urls: [],
    search: false,
    candidates: [
      {
        id: 'cand-a',
        angle: 'A',
        content: {
          title: '시안 A',
          summary: 'A',
          markdown: '',
          parts: [],
          files: {},
          sources: [],
          diagram: { kind: 'mermaid', code: diagramA },
        },
      },
      {
        id: 'cand-b',
        angle: 'B',
        content: {
          title: '시안 B',
          summary: 'B',
          markdown: '',
          parts: [],
          files: {},
          sources: [],
          diagram: { kind: 'mermaid', code: diagramB },
        },
      },
    ],
  },
]

const compStart = performance.now()
let blocksTotal = 0
let composedCode = ''
for (let i = 0; i < 200; i++) {
  const bA = extractMermaidBlocks(diagramA)
  const bB = extractMermaidBlocks(diagramB)
  blocksTotal = bA.length + bB.length
  const subA = bA.find((b) => b.kind === 'subgraph') ?? bA[0]!
  const subB = bB.find((b) => b.kind === 'subgraph') ?? bB[0]!
  const code = ['flowchart TD', subA.code, subB.code].join('\n')
  const next = composeDiagram(ws, [], roundId, '조합 다이어그램', code, ['cand-a', 'cand-b'], 'mermaid')
  composedCode = next.rounds.at(-1)?.candidates[0]?.content?.diagram?.code ?? ''
}
const compose200Ms = Math.round((performance.now() - compStart) * 10) / 10
assert.ok(blocksTotal >= 3)
assert.ok(composedCode.includes('API 계층') && composedCode.includes('캐시 계층'))

console.log(
  JSON.stringify({
    csvBytes: csvBuffer.byteLength,
    workerParseMs: parseMs,
    eventLoopLagP99Ms: p99LagMs,
    eventLoopBudgetMs: MAX_EVENT_LOOP_LAG_P99_MS,
    diagramCompose200IterationsMs: compose200Ms,
  }),
)
