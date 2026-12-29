import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { zipSync, strToU8 } from 'fflate'
import { createRound, defaultSettings, empty } from '../src/index.ts'
import {
  MAX_OUTPUT_TOKENS,
  createRuntime,
  defaultOutputTokens,
  mergeParentCodeFiles,
  ownerId,
  validateIsolation,
} from '../src/node.ts'
import { articleText, readAttachment, publicAddress, site } from '../src/material.ts'
import type { Generation, RunInput, StreamDelta } from '@idk/contracts'

const generation = () =>
  createRound(
    empty({ ...defaultSettings(), route: { provider: 'compatible', model: 'fixture', via: 'server' } }),
    { action: 'new', jobs: [], text: '결과물을 생성해 줘', format: 'document' },
  ).payloads[0]
function input(p: Generation, uploads: RunInput['uploads'] = []): RunInput {
  return { user: 'first', project: 'example', payload: p, uploads }
}
const runOptions = { signal: new AbortController().signal, log: () => {} }

test('local and cloud ownership is distinct for each account and project', () => {
  assert.notEqual(ownerId('A', 'B:C'), ownerId('A:B', 'C'))
  assert.notEqual(ownerId('A', 'B'), ownerId('A', 'C'))
  assert.notEqual(ownerId('A', 'B'), ownerId('C', 'B'))
  assert.equal(ownerId('A', 'B'), ownerId('A', 'B'))
})
test('source consent, runner selection and fresh context are checked before execution', () => {
  const g = generation()
  assert.throws(() => validateIsolation({ ...g, via: 'runner' }), /위치/)
  const projectFiles = {
    source: { ref: 'workspace', kind: 'local' as const },
    digest: 'sample',
    paths: ['file.ts'],
  }
  assert.throws(() => validateIsolation({ ...g, projectFiles }), /전송/)
  assert.throws(
    () => validateIsolation({ ...g, projectFiles: { ...projectFiles, paths: [] }, sourceConsent: true }),
    /전송/,
  )
  assert.doesNotThrow(() => validateIsolation({ ...g, sourceConsent: true, projectFiles }))
  for (const mismatch of [
    { decisions: ['old'] },
    { context: ['old'] },
    { excluded: ['old'] },
    { uploads: ['old'] },
    { urls: ['https://example.org'] },
    { pins: [{ id: 'p1', label: '요구사항', value: 'old' }] },
    { projectFiles },
  ]) {
    assert.throws(() => validateIsolation({ ...g, ...mismatch, action: 'reset' }), /이전 맥락/)
  }
  const keptPin = { id: 'p1', label: '요구사항', value: 'KEEP_ME' }
  assert.doesNotThrow(() => validateIsolation({ ...g, action: 'keep', pins: [keptPin] }))
  assert.doesNotThrow(() => validateIsolation({ ...g, action: 'rethink', pins: [keptPin] }))
})
test('the public server cannot use operator AI connections or local files, including when BYOK expires', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'idk-mode-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const env = {
    HOME: root,
    IDK_EXECUTION_DIR: join(root, 'jobs'),
    IDK_COMPATIBLE_MODELS: 'fixture',
    IDK_COMPATIBLE_BASE_URL: 'http://127.0.0.1:1/v1',
    OPENROUTER_API_KEY: 'fake-operator',
    IDK_OPENROUTER_MODELS: 'fixture',
    IDK_BRAVE_SEARCH_KEY: 'fake',
    IDK_LOCAL_ROOTS: join(root, 'projects'),
  }
  const pub = createRuntime(env, 'public'),
    privateServer = createRuntime(env, 'personal')
  const external = t.mock.method(globalThis, 'fetch', () => {
    throw Error('no request expected')
  })
  assert.deepEqual(
    pub.info().providers.filter((p) => p.available),
    [],
  )
  assert.equal(pub.info().local, false)
  assert.equal(pub.info().search, false)
  assert.deepEqual(
    pub
      .info('fake-user')
      .providers.filter((p) => p.available)
      .map((p) => [p.id, p.auth]),
    [['openrouter', 'oauth']],
  )
  assert.equal(privateServer.info().providers.find((p) => p.id === 'openrouter')?.auth, 'host')
  const p = generation()
  const previousOwner = { ...p, route: { ...p.route, provider: 'openrouter', auth: 'oauth' as const } }
  await assert.rejects(pub.run(input(previousOwner), runOptions), /연결/)
  await assert.rejects(privateServer.run(input(previousOwner), runOptions), /결제 계정/)
  await assert.rejects(
    privateServer.run(input({ ...previousOwner, route: { ...previousOwner.route, auth: 'host' } }), {
      ...runOptions,
      openRouterKey: 'fake-user',
    }),
    /결제 계정/,
  )
  const job = { ...p, kind: 'inspect' as const, source: { kind: 'local' as const, ref: root } }
  await assert.rejects(pub.run({ ...input(p), payload: job }, runOptions), /개인 실행기/)
  const build = {
    ...p,
    kind: 'build' as const,
    files: { 'index.html': 'test' },
    cloudConsent: false,
    location: 'cloud' as const,
  }
  await assert.rejects(pub.run({ ...input(p), payload: build }, runOptions), /클라우드 전송/)
  assert.equal(external.mock.callCount(), 0)
})
test('invalid budgets, missing files and unsupported input stop before model calls and metered search', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'idk-budget-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runtime = createRuntime(
    {
      HOME: root,
      IDK_EXECUTION_DIR: join(root, 'jobs'),
      IDK_COMPATIBLE_MODELS: 'fixture',
      IDK_COMPATIBLE_BASE_URL: 'http://127.0.0.1:1/v1',
      IDK_BRAVE_SEARCH_KEY: 'fixture',
    },
    'personal',
  )
  const counted = t.mock.method(globalThis, 'fetch', () => {
    throw Error('should be rejected before fetch')
  })
  const p = { ...generation(), search: true }
  await assert.rejects(
    runtime.run(input({ ...p, limits: { timeoutSec: 60, maxTokens: 256 } }), runOptions),
    /예산/,
  )
  await assert.rejects(
    runtime.run(input({ ...p, limits: { timeoutSec: 60, maxCostUsd: 1 } }), runOptions),
    /단가/,
  )
  await assert.rejects(runtime.run(input({ ...p, uploads: ['not-found'] }), runOptions), /첨부 파일/)
  await assert.rejects(
    runtime.run(
      input({ ...p, uploads: ['image'], limits: { timeoutSec: 60, maxTokens: 1500 } }, [
        { data: 'AAAA', name: 'test.png', mimeType: 'image/png' },
      ]),
      runOptions,
    ),
    /예산/,
  )
  await assert.rejects(
    runtime.run(input({ ...p, route: { ...p.route, model: 'missing' } }), runOptions),
    /연결/,
  )
  assert.equal(counted.mock.callCount(), 0)
})
test('research inputs are limited to public HTTPS addresses', async () => {
  for (const host of [
    '127.0.0.1',
    '10.1.3.4',
    '169.254.1.1',
    '::1',
    '::ffff:192.168.0.1',
    'fe80::1',
    'fd00::1',
    'localhost',
  ])
    assert.equal(publicAddress(host), false, host)
  assert.equal(publicAddress('93.184.216.34'), true)
  for (const u of [
    'http://example.org/',
    'https://[::1]/',
    'https://user@example.org/',
    'https://example.org:456/',
  ])
    await assert.rejects(site(u, runOptions.signal), /HTTPS/)
})
test('research excerpts prioritize visible article text and preserve sentence boundaries', () => {
  const doc =
    '<html><head><title>첫 글 &amp; 요약</title><style>ignored</style></head><body>cover<nav>navigation</nav><main><h1>시작</h1><p>가<b>나</b>다</p><script>ignored()</script><div hidden>hidden</div><form>skip</form><span aria-hidden="true">hidden</span><article>마침</article></main><footer>footer</footer></body></html>'
  assert.deepEqual(articleText(doc), { title: '첫 글 & 요약', text: '시작 가나다 마침' })
  assert.equal(articleText('<div>도움말<br>본문</div>').text, '도움말 본문')
  assert.equal(articleText('<div>'.repeat(10_000) + '깊은 문서' + '</div>'.repeat(10_000)).text, '깊은 문서')
  assert.throws(() => articleText('글'.repeat(501000)), /너무 깁니다/)
})
test('text and Word attachments are extracted without executing their contents', async () => {
  const text = async (name: string, bytes: Uint8Array) =>
    readAttachment({
      name,
      mimeType: 'application/octet-stream',
      data: Buffer.from(bytes).toString('base64'),
    })
  assert.equal((await text('example.txt', strToU8('점심 메뉴'))).text, '점심 메뉴')
  const excerpt = await text('book.txt', strToU8('한'.repeat(61000)))
  assert.equal(excerpt.text.length, 50000)
  assert.equal(excerpt.coverage, '부분 발췌')
  await assert.rejects(text('file.bin', Uint8Array.of(0, 255)), /텍스트/)
  const bytes = zipSync({
    'word/document.xml': strToU8('<w:p><w:t>파일 검증</w:t></w:p>'),
    'private.xml': strToU8('omitted'),
  })
  assert.equal((await text('제목.docx', bytes)).text.trim(), '파일 검증')
})

// Keep a valid text-only PDF in the test itself, independent of browsers and system fonts.
function examplePdf() {
  const content = 'BT /F1 14 Tf 20 118 Td (idk text fixture) Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream',
  ]
  let pdf = '%PDF-1.4\n'
  const entries = ['0000000000 65535 f \n']
  for (const [i, object] of objects.entries()) {
    entries.push(String(pdf.length).padStart(10, '0') + ' 00000 n \n')
    pdf += i + 1 + ' 0 obj\n' + object + '\nendobj\n'
  }
  const start = pdf.length
  pdf += 'xref\n0 ' + entries.length + '\n' + entries.join('')
  pdf += 'trailer\n<< /Root 1 0 R /Size ' + entries.length + ' >>\nstartxref\n' + start + '\n%%EOF\n'
  return Buffer.from(pdf, 'ascii').toString('base64')
}
test('a PDF is extracted with the server-side PDF reader and no outside font or file services', async (t) => {
  const sent = t.mock.method(globalThis, 'fetch', () => {
    throw Error('network not expected')
  })
  const result = await readAttachment({
    mimeType: 'application/pdf',
    data: examplePdf(),
    name: 'reference.pdf',
  })
  assert.equal(result.text.trim(), 'idk text fixture')
  assert.equal(result.coverage, '텍스트 추출본')
  assert.equal(sent.mock.callCount(), 0)
})

test('multi-parent code mix merges files from all parents in order, honors deletePaths, and returns pinStatuses', async (t) => {
  const merged = mergeParentCodeFiles(
    [
      {
        id: 'p1',
        title: 'A',
        summary: 'a',
        markdown: '',
        files: { 'a.ts': 'from-p1', 'shared.ts': 'from-p1', 'remove.ts': 'obsolete' },
      },
      {
        id: 'p2',
        title: 'B',
        summary: 'b',
        markdown: '',
        files: { 'b.ts': 'from-p2', 'shared.ts': 'from-p2' },
      },
    ],
    { 'c.ts': 'from-model', 'b.ts': 'override-by-model' },
    ['remove.ts'],
  )
  assert.deepEqual(
    { ...merged },
    {
      'a.ts': 'from-p1',
      'b.ts': 'override-by-model',
      'c.ts': 'from-model',
      'shared.ts': 'from-p2',
    },
  )

  const root = await mkdtemp(join(tmpdir(), 'idk-mix-code-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runtime = createRuntime(
    {
      HOME: root,
      IDK_EXECUTION_DIR: join(root, 'jobs'),
      IDK_COMPATIBLE_MODELS: 'fixture',
      IDK_COMPATIBLE_BASE_URL: 'http://127.0.0.1:1/v1',
    },
    'personal',
  )
  t.mock.method(globalThis, 'fetch', async () => {
    const modelPayload = {
      title: '조합 구현',
      summary: '두 부모 파일 병합',
      markdown: '완료',
      parts: [{ label: '모듈', value: '병합' }],
      files: {
        'index.html': '<h1 id="hdr">바뀜</h1>',
        'c.ts': 'export const c = 3',
      },
      deletePaths: ['drop.ts'],
    }
    return new Response(
      JSON.stringify({
        model: 'fixture',
        choices: [{ message: { content: JSON.stringify(modelPayload) }, finish_reason: 'stop' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  })
  const base = generation()
  const mixGen: Generation = {
    ...base,
    action: 'mix',
    format: 'code',
    parents: [
      { id: 'p0', title: '문서 부모', summary: '문서', markdown: '요약', files: {} },
      {
        id: 'p1',
        title: '코드 부모 1',
        summary: '코드 1',
        markdown: '',
        files: { 'a.ts': 'export const a = 1', 'shared.ts': 'v1', 'drop.ts': 'old' },
      },
      {
        id: 'p2',
        title: '코드 부모 2',
        summary: '코드 2',
        markdown: '',
        files: { 'b.ts': 'export const b = 2', 'shared.ts': 'v2' },
      },
    ],
    pins: [
      {
        id: 'pin-hdr',
        label: '화면 요소',
        value: '#hdr',
        element: { selector: '#hdr', html: '<h1 id="hdr">고정 제목</h1>', file: 'index.html' },
      },
    ],
  }
  const outcome = await runtime.run(input(mixGen), runOptions)
  assert.equal(outcome.artifact?.files['a.ts'], 'export const a = 1')
  assert.equal(outcome.artifact?.files['b.ts'], 'export const b = 2')
  assert.equal(outcome.artifact?.files['shared.ts'], 'v2')
  assert.equal(outcome.artifact?.files['c.ts'], 'export const c = 3')
  assert.equal(outcome.artifact?.files['drop.ts'], undefined)
  assert.equal(outcome.artifact?.files['index.html'], '<h1 id="hdr">고정 제목</h1>')
  assert.ok(outcome.warnings?.some((w) => w.includes('복원')))
  assert.equal(outcome.pinStatuses?.length, 1)
  assert.equal(outcome.pinStatuses?.[0].id, 'pin-hdr')
  assert.equal(outcome.pinStatuses?.[0].status, 'repaired')
})

test('format-aware output token caps, image budgets, cacheKey and structured output schema wire through runtime.run', async (t) => {
  assert.equal(defaultOutputTokens('code'), 16_384)
  assert.equal(defaultOutputTokens('prototype'), 16_384)
  assert.equal(defaultOutputTokens('document'), 8_192)
  assert.equal(defaultOutputTokens('idea'), 8_192)
  assert.equal(MAX_OUTPUT_TOKENS, 32_768)

  const root = await mkdtemp(join(tmpdir(), 'idk-caps-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runtime = createRuntime(
    {
      HOME: root,
      IDK_EXECUTION_DIR: join(root, 'jobs'),
      OPENAI_API_KEY: 'fixture-key',
      IDK_OPENAI_BASE_URL: 'http://127.0.0.1:1/v1',
      IDK_OPENAI_MODELS: 'gpt-fixture',
      IDK_OPENAI_PRICING: '{"gpt-fixture":{"input":2,"output":8}}',
    },
    'personal',
  )

  const requests: Array<Record<string, unknown>> = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    requests.push(parsed)
    const fmt = String((parsed.text as { format?: { name?: string } })?.format?.name ?? '')
    const artifact =
      fmt === 'idk_artifact_prototype'
        ? {
            title: '시안',
            summary: '요약',
            markdown: '설명',
            parts: [{ label: '요소', value: '값' }],
            files: { 'index.html': '<div><h1>ok</h1></div>' },
          }
        : {
            title: '문서',
            summary: '요약',
            markdown: '본문 내용',
            parts: [{ label: '요소', value: '값' }],
          }
    return new Response(
      JSON.stringify({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(artifact) }] }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  })

  const oaiRoute = { provider: 'openai', model: 'gpt-fixture', via: 'server' as const }
  const round = createRound(empty({ ...defaultSettings(), route: oaiRoute }), {
    action: 'new',
    jobs: [],
    text: '대시보드 프로토타입을 만들어 줘',
    format: 'prototype',
  })
  // 1. Prototype defaults to 16_384 output tokens and forwards cacheKey + json_schema
  await runtime.run(input(round.payloads[0]), runOptions)
  await runtime.run(input(round.payloads[1]), runOptions)
  assert.equal(requests[0].max_output_tokens, 16_384)
  assert.equal(requests[0].prompt_cache_key, requests[1].prompt_cache_key)
  assert.ok(
    typeof requests[0].prompt_cache_key === 'string' && requests[0].prompt_cache_key.startsWith('idk-'),
  )
  assert.equal(
    (requests[0].text as { format: { type: string; name: string; strict: boolean } }).format.name,
    'idk_artifact_prototype',
  )
  assert.equal((requests[0].text as { format: { strict: boolean } }).format.strict, false)

  // 2. Document defaults to 8_192, high maxTokens is capped at 32_768, and image + budget succeeds
  const docGen = createRound(empty({ ...defaultSettings(), route: oaiRoute }), {
    action: 'new',
    jobs: [],
    text: '짧은 안내문',
    format: 'document',
  }).payloads[0]
  await runtime.run(input(docGen), runOptions)
  assert.equal(requests[2].max_output_tokens, 8_192)

  await runtime.run(input({ ...docGen, limits: { timeoutSec: 60, maxTokens: 100_000 } }), runOptions)
  assert.equal(requests[3].max_output_tokens, 32_768)

  await runtime.run(
    input({ ...docGen, uploads: ['img1'], limits: { timeoutSec: 60, maxTokens: 6000, maxCostUsd: 1 } }, [
      { data: 'aGVsbG8=', name: 'shot.png', mimeType: 'image/png' },
    ]),
    runOptions,
  )
  const imgBudgetMaxOut = Number(requests[4].max_output_tokens)
  assert.ok(imgBudgetMaxOut >= 256 && imgBudgetMaxOut < 6000 - 1200)
})

test('runtime.run batches text and reasoning deltas at 120ms and flushes remaining buffer on completion', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'idk-stream-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runtime = createRuntime(
    {
      HOME: root,
      IDK_EXECUTION_DIR: join(root, 'jobs'),
      OPENAI_API_KEY: 'fixture-key',
      IDK_OPENAI_BASE_URL: 'http://127.0.0.1:1/v1',
      IDK_OPENAI_MODELS: 'gpt-fixture',
    },
    'personal',
  )

  const artifactJson = JSON.stringify({
    title: '스트림 테스트',
    summary: '요약',
    markdown: '본문입니다.',
    parts: [{ label: '항목', value: '내용' }],
  })
  const half = Math.floor(artifactJson.length / 2)
  const firstPart = artifactJson.slice(0, half)
  const secondPart = artifactJson.slice(half)
  const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`

  t.mock.method(globalThis, 'fetch', async () => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // Burst 1: several small deltas arriving within 20ms (should coalesce into 1 batch at ~120ms)
        controller.enqueue(encoder.encode(sse({ type: 'response.reasoning_text.delta', delta: '생각1-' })))
        controller.enqueue(encoder.encode(sse({ type: 'response.reasoning_text.delta', delta: '생각2' })))
        for (let i = 0; i < firstPart.length; i += 8) {
          controller.enqueue(
            encoder.encode(sse({ type: 'response.output_text.delta', delta: firstPart.slice(i, i + 8) })),
          )
        }
        // Wait past the 120ms batching window
        await new Promise((r) => setTimeout(r, 170))
        // Burst 2: final deltas arriving right before completion (must be flushed immediately on finish)
        controller.enqueue(encoder.encode(sse({ type: 'response.reasoning_text.delta', delta: '-마무리' })))
        for (let i = 0; i < secondPart.length; i += 10) {
          controller.enqueue(
            encoder.encode(sse({ type: 'response.output_text.delta', delta: secondPart.slice(i, i + 10) })),
          )
        }
        controller.enqueue(
          encoder.encode(
            sse({
              type: 'response.completed',
              response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 20 } },
            }),
          ),
        )
        controller.close()
      },
    })
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    })
  })

  const deltas: StreamDelta[] = []
  const logs: string[] = []
  const gen = createRound(
    empty({ ...defaultSettings(), route: { provider: 'openai', model: 'gpt-fixture', via: 'server' } }),
    { action: 'new', jobs: [], text: '문서 작성', format: 'document' },
  ).payloads[0]

  const outcome = await runtime.run(input(gen), {
    signal: new AbortController().signal,
    log: (line) => logs.push(line),
    onStream: (delta) => deltas.push(delta),
  })

  assert.equal(outcome.artifact?.title, '스트림 테스트')
  assert.equal(outcome.artifact?.markdown, '본문입니다.')
  // Batched into 2 flushes (1 timer batch + 1 completion flush) instead of 15+ individual events
  assert.equal(deltas.length, 2)
  assert.equal(deltas[0].reasoning, '생각1-생각2')
  assert.equal(deltas[0].text, firstPart)
  assert.equal(deltas[1].reasoning, '-마무리')
  assert.equal(deltas[1].text, secondPart)
  assert.equal(deltas.map((d) => d.text ?? '').join(''), artifactJson)
  assert.equal(deltas.map((d) => d.reasoning ?? '').join(''), '생각1-생각2-마무리')
  assert.ok(logs.some((l) => l.includes('결과 수신 중')))
})

test('readAttachment offloads >=128KB CSV to worker_threads and round search omits per-candidate angle', async (t) => {
  const { readAttachment } = await import('../src/material.ts')
  // >128KB CSV forces worker_threads offload path
  const lines = ['name,score,date']
  for (let i = 0; i < 6000; i++) {
    lines.push(`item-${i},${i % 100},2026-01-${String((i % 28) + 1).padStart(2, '0')}`)
  }
  const bigCsv = Buffer.from(lines.join('\n'), 'utf8')
  assert.ok(bigCsv.byteLength > 128 * 1024)
  const extracted = await readAttachment({
    name: 'metrics.csv',
    mimeType: 'text/csv',
    data: bigCsv.toString('base64'),
  })
  assert.match(extracted.text, /# metrics\.csv/)
  assert.match(extracted.text, /최소 0, 최대 99/)

  // Brave Search query omits per-candidate angle so parallel candidates share 1 cached search
  const root = await mkdtemp(join(tmpdir(), 'idk-search-cache-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runtime = createRuntime(
    {
      HOME: root,
      IDK_EXECUTION_DIR: join(root, 'jobs'),
      OPENAI_API_KEY: 'fixture-key',
      IDK_OPENAI_BASE_URL: 'http://127.0.0.1:1/v1',
      IDK_OPENAI_MODELS: 'gpt-fixture',
      IDK_BRAVE_SEARCH_KEY: 'brave-test-key',
    },
    'personal',
  )
  const queries: string[] = []
  const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
  t.mock.method(globalThis, 'fetch', async (target: RequestInfo | URL) => {
    const href = typeof target === 'string' ? target : target instanceof URL ? target.href : target.url
    if (href.startsWith('https://api.search.brave.com/')) {
      queries.push(new URL(href).searchParams.get('q') ?? '')
      return new Response(
        JSON.stringify({
          web: {
            results: [{ url: 'https://example.test/doc', title: 'Doc', description: 'Shared result' }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    const payload = JSON.stringify({
      title: '검색 공유',
      summary: '요약',
      markdown: '본문',
      parts: [],
      files: {},
      sources: [],
    })
    return new Response(
      sse({ type: 'response.output_text.delta', delta: payload }) +
        sse({
          type: 'response.completed',
          response: { status: 'completed', usage: { input_tokens: 5, output_tokens: 5 } },
        }),
      { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
    )
  })

  const { payloads } = createRound(
    empty({
      ...defaultSettings(),
      count: 2,
      route: { provider: 'openai', model: 'gpt-fixture', via: 'server' },
    }),
    { action: 'new', jobs: [], text: '공유 검색 주제', format: 'research', search: true },
  )
  assert.equal(payloads.length, 2)
  assert.notEqual(payloads[0].angle, payloads[1].angle)

  await Promise.all(
    payloads.map((gen) => runtime.run(input(gen), { signal: new AbortController().signal, log: () => {} })),
  )
  assert.equal(queries.length, 1, 'parallel candidates should share a single Brave Search call')
  assert.ok(!queries[0].includes(payloads[0].angle))
})
