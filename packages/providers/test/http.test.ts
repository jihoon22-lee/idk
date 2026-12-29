import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import {
  PRICING_UPDATED_AT,
  builtinPricing,
  capabilitiesFor,
  clearCatalogCache,
  clearProviderCooldowns,
  configFromEnv,
  discoverCatalog,
  generate,
  httpError,
  listProviders,
  parseRetryAfter,
  probe,
  ProviderError,
  refreshProviderCatalog,
  sanitizeGeminiSchema,
  type ProviderConfig,
} from '../src/index.ts'
import { beginOpenRouter, exchangeOpenRouter } from '../src/oauth.ts'

const body = { prompt: '구조화된 결과', system: '지시', model: 'm', maxTokens: 777 }
const img = { data: 'aGVsbG8=', mimeType: 'image/png' }
const signal = () => AbortSignal.timeout(5000)
const testKey = 'fixture-credential-do-not-emit'

async function server(
  t: TestContext,
  handler: (request: IncomingMessage, response: ServerResponse, body: string) => void,
) {
  const s = createServer(async (req, res) => {
    const raw: Buffer[] = []
    for await (const chunk of req) raw.push(chunk)
    handler(req, res, Buffer.concat(raw).toString('utf8'))
  })
  s.listen(0, '127.0.0.1')
  t.after(() => {
    s.close()
    s.closeAllConnections()
  })
  await once(s, 'listening')
  const address = s.address()
  assert.ok(address && typeof address === 'object')
  return 'http://127.0.0.1:' + address.port + '/v1'
}

const evt = (data: unknown) => 'data: ' + JSON.stringify(data) + '\r\n\r\n'
const streams = {
  openai: [
    { type: 'response.output_text.delta', delta: '한' },
    { type: 'response.output_text.delta', delta: '글' },
    {
      type: 'response.completed',
      response: { status: 'completed', usage: { input_tokens: 7, output_tokens: 3 } },
    },
  ],
  anthropic: [
    {
      type: 'message_start',
      message: { usage: { input_tokens: 4, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 } },
    },
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'ignore' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: '한글' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ],
  gemini: [
    {
      candidates: [
        {
          content: { parts: [{ thought: true, text: 'ignore' }, { text: '한' }, { text: '글' }] },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, thoughtsTokenCount: 1 },
    },
  ],
  compatible: [
    { choices: [{ index: 0, delta: { content: '한글' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
  ],
}

for (const provider of ['openai', 'anthropic', 'gemini', 'compatible', 'openrouter'] as const) {
  test(
    'HTTP ' + provider + ' sends images, streams UTF-8 across byte boundaries and only returns final usage',
    async (t) => {
      let path: string | undefined
      let headers: IncomingMessage['headers'] = {}
      let request = ''
      const baseURL = await server(t, (req, res, raw) => {
        path = req.url
        headers = req.headers
        request = raw
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        const type = provider === 'openrouter' ? 'compatible' : provider
        const text =
          ': hello\r\n\r\n' +
          streams[type].map(evt).join('') +
          (type === 'compatible' ? 'data:[DONE]\n\n' : '')
        const bytes = Buffer.from(text)
        const index = bytes.indexOf('한')
        res.write(bytes.subarray(0, index + 2))
        setImmediate(() => res.end(bytes.subarray(index + 2)))
      })
      const config: ProviderConfig = {
        timeoutMs: 4000,
        connections: { [provider]: { baseURL, apiKey: testKey, models: ['m'] } },
      }
      let output = ''
      const value = await generate(
        config,
        { ...body, provider, images: [img] },
        { signal: signal(), onDelta: (d) => (output += d) },
      )
      assert.equal(value.text, '한글')
      assert.equal(output, value.text)
      assert.deepEqual(
        value.usage,
        provider === 'anthropic'
          ? { input: 7, output: 3, cachedInput: 2 }
          : provider === 'gemini'
            ? { input: 7, output: 3, reasoningTokens: 1 }
            : { input: 7, output: 3 },
      )
      assert.ok(
        request.includes(body.system) &&
          request.includes(body.prompt) &&
          request.includes('777') &&
          request.includes(img.data),
      )
      assert.ok(!request.includes(testKey) && !path?.includes(testKey))
      if (provider === 'anthropic') {
        assert.equal(path, '/v1/messages')
        assert.equal(headers['x-api-key'], testKey)
      } else if (provider === 'gemini') {
        assert.equal(path, '/v1/models/m:streamGenerateContent?alt=sse')
        assert.equal(headers['x-goog-api-key'], testKey)
      } else {
        assert.equal(path, provider === 'openai' ? '/v1/responses' : '/v1/chat/completions')
        assert.equal(headers.authorization, 'Bearer ' + testKey)
      }
      if (provider === 'openrouter') assert.equal(JSON.parse(request).provider.allow_fallbacks, false)
    },
  )
}

test('OpenAI final JSON with no SSE and a compatible endpoint can finish without fabricated usage', async (t) => {
  const baseURL = await server(t, (req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify(
        req.url === '/v1/responses'
          ? {
              status: 'completed',
              output: [{ type: 'message', content: [{ type: 'output_text', text: 'good' }] }],
            }
          : { choices: [{ message: { content: 'good' }, finish_reason: 'stop' }] },
      ),
    )
  })
  const config = configFromEnv({
    IDK_COMPATIBLE_BASE_URL: baseURL,
    IDK_COMPATIBLE_MODELS: 'm',
    IDK_OPENAI_BASE_URL: baseURL,
    OPENAI_API_KEY: testKey,
    IDK_OPENAI_MODELS: 'm',
  })
  for (const provider of ['openai', 'compatible']) {
    const output = await generate(config, { ...body, provider }, { signal: signal() })
    assert.deepEqual(output, { model: 'm', text: 'good' })
  }
})

test('refusal, truncation, invalid stream or HTTP errors never turn partial results into success', async (t) => {
  const cases = [
    {
      provider: 'openai',
      value:
        evt({ type: 'response.output_text.delta', delta: 'partial' }) + evt({ type: 'response.incomplete' }),
      expect: 'incomplete',
    },
    {
      provider: 'openai',
      value: evt({ type: 'response.completed', response: { status: 'failed' } }),
      expect: 'incomplete',
    },
    {
      provider: 'anthropic',
      value: evt({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } }),
      expect: 'incomplete',
    },
    {
      provider: 'gemini',
      value: evt({ candidates: [{ content: { parts: [{ text: 'x' }] }, finishReason: 'MAX_TOKENS' }] }),
      expect: 'truncated',
    },
    {
      provider: 'compatible',
      value: evt({ choices: [{ delta: { content: 'x' } }] }) + 'data: [DONE]\n\n',
      expect: 'incomplete',
    },
    { provider: 'openrouter', value: evt({ error: { message: testKey } }), expect: 'refused' },
    { provider: 'compatible', value: 'data: ' + testKey + '\n\n', expect: 'protocol' },
    { provider: 'openai', status: 401, value: testKey, expect: 'auth' },
    { provider: 'openai', status: 429, value: testKey, expect: 'rate_limit' },
    { provider: 'openai', status: 503, value: testKey, expect: 'transport' },
  ]
  let n = 0
  const baseURL = await server(t, (_, res) => {
    const step = cases[n++]
    res.writeHead(step.status ?? 200, { 'content-type': 'text/event-stream' }).end(step.value)
  })
  for (const { provider, expect } of cases) {
    const config: ProviderConfig = {
      connections: { [provider]: { baseURL, apiKey: testKey, models: ['m'] } },
      timeoutMs: 3000,
    }
    await assert.rejects(
      generate(config, { ...body, provider }, { signal: signal() }),
      (e: unknown) => e instanceof ProviderError && e.code === expect && !String(e).includes(testKey),
    )
  }
  assert.equal(n, cases.length)
})

test('stream abort closes the exact request and does not retry or leak abort reasons', async (t) => {
  const controller = new AbortController()
  let count = 0
  let markClosed!: () => void
  const disconnected = new Promise<void>((resolve) => {
    markClosed = resolve
  })
  const baseURL = await server(t, (_, res) => {
    count++
    res.once('close', markClosed)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(evt({ type: 'response.output_text.delta', delta: 'partial' }))
  })
  const config = configFromEnv({
    IDK_OPENAI_BASE_URL: baseURL,
    OPENAI_API_KEY: testKey,
    IDK_OPENAI_MODELS: 'm',
  })
  await assert.rejects(
    generate(
      config,
      { ...body, provider: 'openai' },
      {
        signal: controller.signal,
        onDelta: () => controller.abort(new Error(testKey)),
      },
    ),
    (e) => e instanceof ProviderError && e.code === 'cancelled' && !String(e).includes(testKey),
  )
  await Promise.race([
    disconnected,
    wait(2000, undefined, { ref: false }).then(() => assert.fail('stream still attached')),
  ])
  assert.equal(count, 1)
})

test('response timeout and redirects fail closed', async (t) => {
  let calls = 0
  const baseURL = await server(t, (_, res) => {
    calls++
    if (calls === 1) res.writeHead(307, { Location: baseURL + '/different' }).end()
  })
  const config = configFromEnv({
    IDK_OPENAI_BASE_URL: baseURL,
    OPENAI_API_KEY: testKey,
    IDK_OPENAI_MODELS: 'm',
  })
  await assert.rejects(generate(config, { ...body, provider: 'openai' }, { signal: signal() }), ProviderError)
  assert.equal(calls, 1)
  await assert.rejects(
    generate({ ...config, timeoutMs: 100 }, { ...body, provider: 'openai' }, { signal: signal() }),
    { code: 'timeout' },
  )
})

test('private configuration never appears in provider discovery and clients cannot pick other models', async () => {
  const config = configFromEnv({
    OPENAI_API_KEY: testKey,
    IDK_OPENAI_MODELS: 'm, m, second',
    IDK_OPENAI_PRICING: '{"m":{"input":0.1,"output":5,"private":2},"second":{"input":-1,"output":3}}',
    OPENROUTER_API_KEY: testKey,
    IDK_OPENROUTER_BASE_URL: 'https://untrusted.example',
    IDK_GEMINI_BASE_URL: 'http://untrusted.example',
    GEMINI_API_KEY: 'private',
    IDK_HARNESSES: 'acp,codex',
    IDK_ACP_BIN: '/not/installed',
    IDK_CODEX_BIN: process.execPath,
    SECRET: testKey,
  })
  const list = listProviders(config)
  assert.ok(!JSON.stringify(list).includes(testKey))
  assert.ok(!JSON.stringify(list).includes(process.execPath))
  assert.equal(list.length, 12)
  assert.deepEqual(list.find((p) => p.id === 'openai')?.models, ['m', 'second'])
  assert.equal(list.find((p) => p.id === 'openai')?.pricing?.m.output, 5)
  assert.equal(list.find((p) => p.id === 'openai')?.pricing?.second, undefined)
  assert.equal(config.connections.openrouter?.baseURL, 'https://openrouter.ai/api/v1')
  assert.equal(config.connections.codex?.env?.SECRET, undefined)
  assert.equal(config.connections.codex?.env?.OPENAI_API_KEY, undefined)
  assert.equal(config.connections.gemini, undefined)
  assert.equal((await probe(config, 'acp')).status, 'unconfigured')
  assert.equal((await probe(config, 'openai')).status, 'configured')
  await assert.rejects(generate(config, { ...body, provider: '__proto__' }, { signal: signal() }), {
    code: 'unavailable',
  })
  await assert.rejects(
    generate(config, { ...body, provider: 'openai', model: 'other' }, { signal: signal() }),
    { code: 'unsupported' },
  )
  await assert.rejects(
    generate(config, { ...body, provider: 'openai', reasoning: 'invalid' }, { signal: signal() }),
    { code: 'unsupported' },
  )
  await assert.rejects(
    generate(
      config,
      { ...body, provider: 'openai', images: [{ data: '', mimeType: 'image/svg+xml' }] },
      { signal: signal() },
    ),
    { code: 'invalid' },
  )
})

test('OpenRouter OAuth PKCE has fresh state and verifier, TLS callback and one exchange with no redirect', async (t) => {
  const cb = 'https://idk.example/api/oauth/openrouter/callback'
  const first = beginOpenRouter(cb)
  const second = beginOpenRouter(cb)
  const query = new URL(first.url).searchParams
  assert.notEqual(first.state, second.state)
  assert.notEqual(first.verifier, second.verifier)
  assert.equal(query.get('callback_url'), cb)
  assert.equal(query.get('state'), first.state)
  assert.equal(query.get('code_challenge_method'), 'S256')
  assert.equal(query.get('code_challenge'), createHash('sha256').update(first.verifier).digest('base64url'))
  assert.ok(!first.url.includes(first.verifier))
  assert.throws(() => beginOpenRouter('http://idk.example/return'))
  assert.throws(
    () => beginOpenRouter(testKey),
    (e: unknown) => !String(e).includes(testKey),
  )
  assert.ok(beginOpenRouter('http://127.0.0.1:3000/callback'))
  const exchange = t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/auth/keys')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(JSON.parse(String(options.body)), {
      code: 'fake-code',
      code_verifier: first.verifier,
      code_challenge_method: 'S256',
    })
    return Response.json({ key: testKey })
  })
  await assert.rejects(exchangeOpenRouter({ ...first, code: 'fake-code', expectedState: second.state }))
  assert.equal(exchange.mock.callCount(), 0)
  const data = { ...first, code: 'fake-code', expectedState: first.state }
  assert.equal(await exchangeOpenRouter(data), testKey)
  assert.equal(exchange.mock.callCount(), 1)
  exchange.mock.mockImplementation(async () => {
    throw new Error(testKey)
  })
  await assert.rejects(exchangeOpenRouter(data), (e: unknown) => !String(e).includes(testKey))
})

test('SSE EOF flushes buffered data lines even without a trailing blank line', async (t) => {
  const cases = [
    // Single LF, no trailing blank line
    'data: ' +
      JSON.stringify({
        type: 'response.completed',
        response: {
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'lf-eof' }] }],
        },
      }) +
      '\n',
    // No trailing newline at all
    'data: ' +
      JSON.stringify({
        type: 'response.completed',
        response: {
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'no-nl-eof' }] }],
        },
      }),
    // Trailing CR without LF
    'data: ' +
      JSON.stringify({
        type: 'response.completed',
        response: {
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'cr-eof' }] }],
        },
      }) +
      '\r',
  ]
  let idx = 0
  const baseURL = await server(t, (_, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(cases[idx++])
  })
  const config: ProviderConfig = {
    timeoutMs: 4000,
    connections: { openai: { baseURL, apiKey: testKey, models: ['m'] } },
  }
  for (const expected of ['lf-eof', 'no-nl-eof', 'cr-eof']) {
    const out = await generate(config, { ...body, provider: 'openai' }, { signal: signal() })
    assert.equal(out.text, expected)
  }
})

test('compatible and openrouter streams finish on finish_reason stop without [DONE] and still reject length/content_filter', async (t) => {
  let step = 0
  const baseURL = await server(t, (_, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (step === 0) {
      // finish_reason: stop + trailing usage chunk, NO [DONE]
      res.end(
        evt({ choices: [{ index: 0, delta: { content: '완료' }, finish_reason: 'stop' }] }) +
          evt({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 4 } }),
      )
    } else if (step === 1) {
      // finish_reason: stop as final line with no trailing blank line and no [DONE]
      res.end(
        'data: ' +
          JSON.stringify({ choices: [{ index: 0, delta: { content: '끝' }, finish_reason: 'stop' }] }),
      )
    } else if (step === 2) {
      res.end(evt({ choices: [{ index: 0, delta: { content: 'cut' }, finish_reason: 'length' }] }))
    } else {
      res.end(
        evt({ choices: [{ index: 0, delta: { content: 'blocked' }, finish_reason: 'content_filter' }] }),
      )
    }
    step++
  })
  const config: ProviderConfig = {
    timeoutMs: 4000,
    connections: {
      compatible: { baseURL, models: ['m'] },
      openrouter: { baseURL, apiKey: testKey, models: ['m'] },
    },
  }
  const r0 = await generate(config, { ...body, provider: 'compatible' }, { signal: signal() })
  assert.deepEqual(r0, { text: '완료', model: 'm', usage: { input: 11, output: 4 } })

  const r1 = await generate(config, { ...body, provider: 'openrouter' }, { signal: signal() })
  assert.deepEqual(r1, { text: '끝', model: 'm' })

  await assert.rejects(generate(config, { ...body, provider: 'compatible' }, { signal: signal() }), {
    code: 'truncated',
  })
  await assert.rejects(generate(config, { ...body, provider: 'compatible' }, { signal: signal() }), {
    code: 'refused',
  })
})

test('compatible stream_options opt-out and HTTP 400 fallback preserve no-retry invariants on other errors', async (t) => {
  const requests: Array<Record<string, unknown>> = []
  let mode: 'reject-stream-options' | 'context-length-400' | 'rate-limit-429' | 'server-503' =
    'reject-stream-options'
  const baseURL = await server(t, (_, res, raw) => {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    requests.push(parsed)
    if (mode === 'reject-stream-options' && 'stream_options' in parsed) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Unknown field: stream_options' } }))
      return
    }
    if (mode === 'context-length-400') {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'context_length_exceeded', message: testKey } }))
      return
    }
    if (mode === 'rate-limit-429') {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: testKey } }))
      return
    }
    if (mode === 'server-503') {
      res.writeHead(503, { 'content-type': 'text/plain' })
      res.end(testKey)
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(evt({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }))
  })

  // 1. Explicit opt-out via IDK_COMPATIBLE_STREAM_OPTIONS=0 sends 1 request without stream_options
  const optOutConfig = configFromEnv({
    IDK_COMPATIBLE_BASE_URL: baseURL,
    IDK_COMPATIBLE_MODELS: 'm',
    IDK_COMPATIBLE_STREAM_OPTIONS: '0',
  })
  const optOutRes = await generate(optOutConfig, { ...body, provider: 'compatible' }, { signal: signal() })
  assert.equal(optOutRes.text, 'ok')
  assert.equal(requests.length, 1)
  assert.equal('stream_options' in requests[0], false)

  // 2. Default sends stream_options, automatically falls back once on HTTP 400
  requests.length = 0
  const defaultConfig = configFromEnv({
    IDK_COMPATIBLE_BASE_URL: baseURL,
    IDK_COMPATIBLE_MODELS: 'm',
  })
  const fallbackRes = await generate(defaultConfig, { ...body, provider: 'compatible' }, { signal: signal() })
  assert.equal(fallbackRes.text, 'ok')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0].stream_options, { include_usage: true })
  assert.equal('stream_options' in requests[1], false)

  // 3. Structured 400 (context_length_exceeded), 429, and 503 NEVER retry
  for (const [m, expectedCode] of [
    ['context-length-400', 'context_length'],
    ['rate-limit-429', 'rate_limit'],
    ['server-503', 'transport'],
  ] as const) {
    mode = m
    requests.length = 0
    await assert.rejects(
      generate(defaultConfig, { ...body, provider: 'compatible' }, { signal: signal() }),
      (e: unknown) => e instanceof ProviderError && e.code === expectedCode && !String(e).includes(testKey),
    )
    assert.equal(requests.length, 1)
  }
})

test('Gemini non-SSE JSON array response is parsed across all chunks', async (t) => {
  const baseURL = await server(t, (_, res) => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(
      JSON.stringify([
        {
          candidates: [{ content: { parts: [{ thought: true, text: '생각' }, { text: '한' }] } }],
        },
        {
          candidates: [{ content: { parts: [{ text: '글' }] }, finishReason: 'STOP' }],
          usageMetadata: {
            promptTokenCount: 10,
            cachedContentTokenCount: 4,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 2,
          },
        },
      ]),
    )
  })
  const config: ProviderConfig = {
    timeoutMs: 4000,
    connections: { gemini: { baseURL, apiKey: testKey, models: ['m'] } },
  }
  let thought = ''
  const out = await generate(
    config,
    { ...body, provider: 'gemini' },
    { signal: signal(), onReasoningDelta: (d) => (thought += d) },
  )
  assert.equal(out.text, '한글')
  assert.equal(thought, '생각')
  assert.deepEqual(out.usage, { input: 10, output: 7, cachedInput: 4, reasoningTokens: 2 })
})

test('Anthropic message_delta input_tokens 0 does not overwrite message_start usage and captures cachedInput/OpenAI token details', async (t) => {
  const baseURL = await server(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (req.url === '/v1/messages') {
      res.end(
        [
          {
            type: 'message_start',
            message: {
              usage: {
                input_tokens: 100,
                cache_read_input_tokens: 40,
                cache_creation_input_tokens: 10,
                output_tokens: 1,
              },
            },
          },
          { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '추론중' } },
          { type: 'content_block_delta', delta: { type: 'text_delta', text: '정답' } },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { input_tokens: 0, output_tokens: 25 },
          },
          { type: 'message_stop' },
        ]
          .map(evt)
          .join(''),
      )
    } else {
      res.end(
        [
          { type: 'response.reasoning_summary_text.delta', delta: '요약추론' },
          { type: 'response.output_text.delta', delta: '결과' },
          {
            type: 'response.completed',
            response: {
              status: 'completed',
              usage: {
                input_tokens: 200,
                output_tokens: 60,
                input_tokens_details: { cached_tokens: 120 },
                output_tokens_details: { reasoning_tokens: 35 },
              },
            },
          },
        ]
          .map(evt)
          .join(''),
      )
    }
  })
  const config: ProviderConfig = {
    timeoutMs: 4000,
    connections: {
      anthropic: { baseURL, apiKey: testKey, models: ['m'] },
      openai: { baseURL, apiKey: testKey, models: ['m'] },
    },
  }

  let anthropicReasoning = ''
  const anth = await generate(
    config,
    { ...body, provider: 'anthropic', onReasoningDelta: (d) => (anthropicReasoning += d) },
    { signal: signal() },
  )
  assert.equal(anth.text, '정답')
  assert.equal(anthropicReasoning, '추론중')
  assert.deepEqual(anth.usage, { input: 150, output: 25, cachedInput: 40 })

  let openaiReasoning = ''
  const oai = await generate(
    config,
    { ...body, provider: 'openai' },
    { signal: signal(), onReasoningDelta: (d) => (openaiReasoning += d) },
  )
  assert.equal(oai.text, '결과')
  assert.equal(openaiReasoning, '요약추론')
  assert.deepEqual(oai.usage, { input: 200, output: 60, cachedInput: 120, reasoningTokens: 35 })
})

test('httpError classifies 402/404/413, Retry-After seconds and HTTP-date, and structured error codes without leaking bodies', async (t) => {
  const futureDate = new Date(Date.now() + 10_000).toUTCString()
  const cases: Array<{
    status: number
    headers?: Record<string, string>
    body: string
    code: string
    checkRetry?: (ms: number | undefined) => void
  }> = [
    { status: 402, body: JSON.stringify({ error: { message: testKey } }), code: 'billing' },
    { status: 404, body: JSON.stringify({ error: { message: testKey } }), code: 'model_not_found' },
    { status: 413, body: testKey, code: 'context_length' },
    {
      status: 429,
      headers: { 'Retry-After': '7' },
      body: JSON.stringify({ error: { message: testKey } }),
      code: 'rate_limit',
      checkRetry: (ms) => assert.equal(ms, 7000),
    },
    {
      status: 429,
      headers: { 'Retry-After': futureDate },
      body: testKey,
      code: 'rate_limit',
      checkRetry: (ms) => assert.ok(ms !== undefined && ms >= 5000 && ms <= 15_000),
    },
    {
      status: 400,
      body: JSON.stringify({ error: { code: 'context_length_exceeded', message: testKey } }),
      code: 'context_length',
    },
    {
      status: 400,
      body: JSON.stringify({ error: { code: 'model_not_found', message: testKey } }),
      code: 'model_not_found',
    },
    {
      status: 429,
      body: JSON.stringify({ error: { code: 'insufficient_quota', message: testKey } }),
      code: 'billing',
    },
    {
      status: 529,
      body: JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: testKey } }),
      code: 'rate_limit',
    },
  ]

  let idx = 0
  const baseURL = await server(t, (_, res) => {
    const c = cases[idx++]
    res.writeHead(c.status, { 'content-type': 'application/json', ...(c.headers ?? {}) })
    res.end(c.body)
  })
  const config: ProviderConfig = {
    timeoutMs: 4000,
    connections: { openai: { baseURL, apiKey: testKey, models: ['m'] } },
  }
  for (const c of cases) {
    clearProviderCooldowns()
    await assert.rejects(
      generate(config, { ...body, provider: 'openai' }, { signal: signal() }),
      (e: unknown) => {
        assert.ok(e instanceof ProviderError)
        assert.equal(e.code, c.code)
        assert.equal(e.status, c.status)
        assert.ok(!String(e).includes(testKey))
        c.checkRetry?.(e.retryAfterMs)
        return true
      },
    )
  }
  assert.equal(parseRetryAfter('-5'), undefined)
  assert.equal(parseRetryAfter('invalid'), undefined)
  assert.equal(httpError(402).code, 'billing')
})

test('max_tokens/length truncation is classified as truncated across providers distinct from incomplete transport drops', async (t) => {
  const cases = [
    {
      provider: 'anthropic' as const,
      payload:
        evt({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } }) +
        evt({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 5 } }) +
        evt({ type: 'message_stop' }),
      expect: 'truncated',
    },
    {
      provider: 'openai' as const,
      payload: evt({
        type: 'response.incomplete',
        response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } },
      }),
      expect: 'truncated',
    },
    {
      provider: 'gemini' as const,
      payload: evt({ candidates: [{ content: { parts: [{ text: 'cut' }] }, finishReason: 'MAX_TOKENS' }] }),
      expect: 'truncated',
    },
    {
      provider: 'compatible' as const,
      payload: evt({ choices: [{ index: 0, delta: { content: 'cut' }, finish_reason: 'length' }] }),
      expect: 'truncated',
    },
    {
      provider: 'anthropic' as const,
      payload: evt({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'dropped' } }),
      expect: 'incomplete',
    },
  ]
  let idx = 0
  const baseURL = await server(t, (_, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(cases[idx++].payload)
  })
  for (const c of cases) {
    const config: ProviderConfig = {
      timeoutMs: 4000,
      connections: { [c.provider]: { baseURL, apiKey: testKey, models: ['m'] } },
    }
    await assert.rejects(generate(config, { ...body, provider: c.provider }, { signal: signal() }), {
      code: c.expect,
    })
  }
})

test('TTFB and stream-idle stall timeouts abort stalled streams while allowing active chunks past idleTimeoutMs', async (t) => {
  let mode: 'ttfb-hang' | 'idle-stall' | 'active-stream' = 'ttfb-hang'
  const baseURL = await server(t, (_, res) => {
    if (mode === 'ttfb-hang') {
      // Never send headers or first byte
      return
    }
    if (mode === 'idle-stall') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(evt({ type: 'response.output_text.delta', delta: 'first' }))
      // Never send anything else
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(evt({ type: 'response.output_text.delta', delta: 'a' }))
    setTimeout(() => {
      if (res.writableEnded) return
      res.write(evt({ type: 'response.output_text.delta', delta: 'b' }))
    }, 55)
    setTimeout(() => {
      if (res.writableEnded) return
      res.end(
        evt({
          type: 'response.completed',
          response: { status: 'completed', usage: { input_tokens: 1, output_tokens: 2 } },
        }),
      )
    }, 110)
  })

  // 1. TTFB timeout fires well before overall timeoutMs
  mode = 'ttfb-hang'
  const ttfbCfg: ProviderConfig = {
    timeoutMs: 4000,
    ttfbTimeoutMs: 80,
    idleTimeoutMs: 4000,
    connections: { openai: { baseURL, apiKey: testKey, models: ['m'] } },
  }
  await assert.rejects(generate(ttfbCfg, { ...body, provider: 'openai' }, { signal: signal() }), {
    code: 'timeout',
  })

  // 2. Idle stall timeout fires after first chunk when stream goes silent
  mode = 'idle-stall'
  const idleCfg: ProviderConfig = {
    timeoutMs: 4000,
    ttfbTimeoutMs: 4000,
    idleTimeoutMs: 90,
    connections: { openai: { baseURL, apiKey: testKey, models: ['m'] } },
  }
  await assert.rejects(generate(idleCfg, { ...body, provider: 'openai' }, { signal: signal() }), {
    code: 'timeout',
  })

  // 3. Active chunks arriving every 55ms (< idleTimeoutMs 100ms) succeed even though total duration > 100ms
  mode = 'active-stream'
  const activeCfg: ProviderConfig = {
    timeoutMs: 4000,
    ttfbTimeoutMs: 4000,
    idleTimeoutMs: 100,
    connections: { openai: { baseURL, apiKey: testKey, models: ['m'] } },
  }
  const activeRes = await generate(activeCfg, { ...body, provider: 'openai' }, { signal: signal() })
  assert.equal(activeRes.text, 'ab')

  // 4. configFromEnv applies defaults and bounds ttfbTimeoutMs / idleTimeoutMs by timeoutMs
  const defCfg = configFromEnv({})
  assert.equal(defCfg.ttfbTimeoutMs, 30_000)
  assert.equal(defCfg.idleTimeoutMs, 45_000)
  const boundedCfg = configFromEnv({ IDK_PROVIDER_TIMEOUT_MS: '10000' })
  assert.equal(boundedCfg.timeoutMs, 10_000)
  assert.equal(boundedCfg.ttfbTimeoutMs, 10_000)
  assert.equal(boundedCfg.idleTimeoutMs, 10_000)
})

test('capabilities align with contracts extended fields and allow ACP image negotiation', () => {
  const acpCaps = capabilitiesFor('acp')
  assert.equal(acpCaps.images, true)
  assert.equal(acpCaps.structuredOutput, false)
  assert.equal(acpCaps.promptCaching, false)
  assert.equal(acpCaps.webSearch, false)
  assert.equal(acpCaps.imageGeneration, false)

  const openaiCaps = capabilitiesFor('openai')
  assert.equal(openaiCaps.structuredOutput, true)
  assert.equal(openaiCaps.promptCaching, true)
  assert.equal(openaiCaps.webSearch, true)
  assert.equal(openaiCaps.imageGeneration, true)

  const anthropicCaps = capabilitiesFor('anthropic')
  assert.equal(anthropicCaps.structuredOutput, true)
  assert.equal(anthropicCaps.promptCaching, true)
  assert.equal(anthropicCaps.webSearch, true)
  assert.equal(anthropicCaps.imageGeneration, false)

  const geminiCaps = capabilitiesFor('gemini')
  assert.equal(geminiCaps.webSearch, true)
  assert.equal(geminiCaps.imageGeneration, true)

  const openrouterCaps = capabilitiesFor('openrouter')
  assert.equal(openrouterCaps.webSearch, false)
  assert.equal(openrouterCaps.imageGeneration, true)

  const compatibleCaps = capabilitiesFor('compatible')
  assert.equal(compatibleCaps.webSearch, false)
  assert.equal(compatibleCaps.imageGeneration, false)
})

test('prompt caching and structured outputs serialize correctly for Anthropic, OpenAI, Gemini, OpenRouter and compatible', async (t) => {
  const captured: Record<string, Record<string, unknown>> = {}
  const baseURL = await server(t, (req, res, raw) => {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const key =
      req.url === '/v1/messages'
        ? 'anthropic'
        : req.url === '/v1/responses'
          ? 'openai'
          : req.url?.startsWith('/v1/models/')
            ? 'gemini'
            : 'provider' in parsed
              ? 'openrouter'
              : 'compatible'
    captured[key] = parsed
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    const type = key === 'openrouter' ? 'compatible' : (key as keyof typeof streams)
    res.end(streams[type].map(evt).join('') + (type === 'compatible' ? 'data: [DONE]\n\n' : ''))
  })

  const schema = {
    name: 'idk_artifact_prototype',
    schema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1 },
        note: { type: ['string', 'null'], description: 'optional' },
        files: {
          type: 'object',
          properties: { 'index.html': { type: 'string' } },
          required: ['index.html'],
          additionalProperties: { type: 'string' },
        },
      },
      required: ['title', 'files'],
      additionalProperties: false,
    },
  }
  const cachePrefix = 'SHARED ROUND CONTEXT'
  const cacheKey = 'idk-round-key-123'

  for (const provider of ['anthropic', 'openai', 'gemini', 'openrouter', 'compatible'] as const) {
    const config: ProviderConfig = {
      timeoutMs: 4000,
      connections: { [provider]: { baseURL, apiKey: testKey, models: ['m'] } },
    }
    const res = await generate(
      config,
      {
        ...body,
        provider,
        images: [img],
        cachePrefix,
        cacheKey,
        schema,
      },
      { signal: signal() },
    )
    assert.equal(res.text, '한글')
  }

  // Anthropic: ephemeral cache_control on system and images + cachePrefix block before variable prompt
  assert.deepEqual(captured.anthropic.system, [
    { type: 'text', text: body.system, cache_control: { type: 'ephemeral' } },
  ])
  assert.deepEqual(captured.anthropic.messages, [
    {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } },
        { type: 'text', text: cachePrefix, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: body.prompt },
      ],
    },
  ])

  // OpenAI: prompt_cache_key, cachePrefix + images before variable prompt, and text.format json_schema with strict: false
  assert.equal(captured.openai.prompt_cache_key, cacheKey)
  assert.deepEqual(captured.openai.text, {
    format: {
      type: 'json_schema',
      name: schema.name,
      schema: schema.schema,
      strict: false,
    },
  })
  const oaiInput = captured.openai.input as Array<{ content: Array<{ type: string; text?: string }> }>
  assert.equal(oaiInput[0].content[0].text, cachePrefix)
  assert.equal(oaiInput[0].content[1].type, 'input_image')
  assert.equal(oaiInput[0].content[2].text, body.prompt)

  // Gemini: responseMimeType + sanitized responseSchema (no additionalProperties / $schema, nullable converted)
  const gemCfg = captured.gemini.generationConfig as Record<string, unknown>
  assert.equal(gemCfg.responseMimeType, 'application/json')
  const gemSchema = gemCfg.responseSchema as Record<string, unknown>
  assert.equal('additionalProperties' in gemSchema, false)
  assert.equal('$schema' in gemSchema, false)
  const gemProps = gemSchema.properties as Record<string, Record<string, unknown>>
  assert.deepEqual(gemProps.note, { type: 'string', nullable: true, description: 'optional' })
  assert.equal('additionalProperties' in gemProps.files, false)
  assert.deepEqual(gemProps.files.required, ['index.html'])
  const gemContents = captured.gemini.contents as Array<{ parts: Array<{ text?: string }> }>
  assert.equal(gemContents[0].parts.at(-1)?.text, `${cachePrefix}\n\n${body.prompt}`)

  // OpenRouter: response_format json_schema + prefix before images before variable prompt
  assert.deepEqual(captured.openrouter.response_format, {
    type: 'json_schema',
    json_schema: { name: schema.name, schema: schema.schema },
  })
  const orMsgs = captured.openrouter.messages as Array<{
    role: string
    content: Array<{ type?: string; text?: string }>
  }>
  assert.equal(orMsgs[1].content[0].text, cachePrefix)
  assert.equal(orMsgs[1].content[1].type, 'image_url')
  assert.equal(orMsgs[1].content[2].text, body.prompt)

  // Compatible: prefix before images before variable prompt, NO response_format
  assert.equal('response_format' in captured.compatible, false)
  const compMsgs = captured.compatible.messages as Array<{
    role: string
    content: Array<{ type?: string; text?: string }>
  }>
  assert.equal(compMsgs[1].content[0].text, cachePrefix)
  assert.equal(compMsgs[1].content[1].type, 'image_url')
  assert.equal(compMsgs[1].content[2].text, body.prompt)
})

test('sanitizeGeminiSchema strips unsupported keywords and converts unions, const, refs and empty objects', () => {
  const sanitized = sanitizeGeminiSchema({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $defs: {
      Tag: { type: 'string', minLength: 1, pattern: '^[a-z]+$' },
    },
    type: 'object',
    additionalProperties: false,
    properties: {
      kind: { const: 'artifact' },
      tag: { $ref: '#/$defs/Tag' },
      maybeNum: { anyOf: [{ type: 'number', minimum: 0, exclusiveMaximum: 10 }, { type: 'null' }] },
      either: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
      tags: { type: 'array', items: { type: 'string' }, uniqueItems: true, minItems: 1 },
      dynamicMap: { type: 'object', additionalProperties: { type: 'string' } },
      emptyObj: { type: 'object', properties: {} },
    },
    required: ['kind', 'tag', 'nonExistentField'],
  })

  assert.deepEqual(sanitized, {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['artifact'] },
      tag: { type: 'string', minLength: 1, pattern: '^[a-z]+$' },
      maybeNum: { type: 'number', minimum: 0, nullable: true },
      either: { anyOf: [{ type: 'string' }, { type: 'integer' }] },
      tags: { type: 'array', items: { type: 'string' }, minItems: 1 },
      dynamicMap: { type: 'object' },
      emptyObj: { type: 'object' },
    },
    required: ['kind', 'tag'],
  })
})

test('validate rejects malformed schema names and control characters in cacheKey', async () => {
  const config: ProviderConfig = {
    timeoutMs: 2000,
    connections: { openai: { baseURL: 'http://127.0.0.1:1/v1', apiKey: testKey, models: ['m'] } },
  }
  await assert.rejects(
    generate(
      config,
      { ...body, provider: 'openai', schema: { name: 'bad name!', schema: { type: 'object' } } },
      { signal: signal() },
    ),
    { code: 'invalid' },
  )
  await assert.rejects(
    generate(config, { ...body, provider: 'openai', cacheKey: 'bad\nkey' }, { signal: signal() }),
    { code: 'invalid' },
  )
})

test('builtinPricing and configFromEnv attach reference pricing only for official known models and never override env', () => {
  assert.equal(PRICING_UPDATED_AT, '2026-04-01')

  const oaiMini = builtinPricing('openai', 'gpt-4.1-mini')
  assert.ok(oaiMini && oaiMini.input > 0 && oaiMini.output > 0 && oaiMini.cachedInput !== undefined)
  assert.equal(oaiMini.source, 'builtin')
  assert.equal(builtinPricing('anthropic', 'claude-sonnet-4-6')?.source, 'builtin')
  assert.equal(builtinPricing('gemini', 'gemini-2.5-flash')?.source, 'builtin')
  assert.equal(builtinPricing('openrouter', 'openai/gpt-4.1-mini')?.source, 'builtin')
  assert.equal(builtinPricing('openrouter', 'anthropic/claude-sonnet-4-6')?.source, 'builtin')
  assert.equal(builtinPricing('openrouter', 'google/gemini-2.5-flash')?.source, 'builtin')
  assert.equal(builtinPricing('openai', 'unknown-mock-model'), undefined)
  assert.equal(builtinPricing('compatible', 'gpt-4.1-mini'), undefined)

  // Official endpoint gets builtin pricing for exact known models; env wins when specified
  const prod = configFromEnv({
    OPENAI_API_KEY: testKey,
    IDK_OPENAI_MODELS: 'gpt-4.1-mini,gpt-4.1,custom-model',
    IDK_OPENAI_PRICING: '{"gpt-4.1":{"input":9.9,"output":19.9}}',
  })
  assert.equal(prod.connections.openai?.pricing?.['gpt-4.1-mini']?.source, 'builtin')
  assert.equal(prod.connections.openai?.pricing?.['gpt-4.1']?.source, 'env')
  assert.equal(prod.connections.openai?.pricing?.['gpt-4.1']?.input, 9.9)
  assert.equal(prod.connections.openai?.pricing?.['custom-model'], undefined)

  // Loopback mock server NEVER gets guessed builtin pricing by default
  const localMock = configFromEnv({
    OPENAI_API_KEY: testKey,
    IDK_OPENAI_BASE_URL: 'http://127.0.0.1:9999/v1',
    IDK_OPENAI_MODELS: 'gpt-4.1-mini',
  })
  assert.equal(localMock.connections.openai?.pricing, undefined)

  // Explicit IDK_BUILTIN_PRICING=1 opts in, and IDK_BUILTIN_PRICING=0 disables even for official URL
  const optIn = configFromEnv({
    OPENAI_API_KEY: testKey,
    IDK_OPENAI_BASE_URL: 'http://127.0.0.1:9999/v1',
    IDK_OPENAI_MODELS: 'gpt-4.1-mini',
    IDK_BUILTIN_PRICING: '1',
  })
  assert.equal(optIn.connections.openai?.pricing?.['gpt-4.1-mini']?.source, 'builtin')

  const optOut = configFromEnv({
    OPENAI_API_KEY: testKey,
    IDK_OPENAI_MODELS: 'gpt-4.1-mini',
    IDK_BUILTIN_PRICING: '0',
  })
  assert.equal(optOut.connections.openai?.pricing, undefined)
})

test('catalog discovers OpenRouter pricing, OpenAI models, Ollama /api/tags fallback, TTL cache, and fails closed', async (t) => {
  clearCatalogCache()
  t.after(() => clearCatalogCache())

  let openRouterHits = 0
  const openRouterBase = await server(t, (req, res) => {
    openRouterHits++
    assert.equal(req.url, '/v1/models')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        data: [
          {
            id: 'openai/gpt-4.1-mini',
            pricing: { prompt: '0.00000035', completion: '0.0000014', input_cache_read: '0.00000009' },
          },
          {
            id: 'anthropic/claude-sonnet-4-6',
            pricing: { prompt: '0.000003', completion: '0.000015' },
          },
          { id: '-bad-flag-model' },
        ],
      }),
    )
  })

  const orConn = { baseURL: openRouterBase, apiKey: testKey, models: ['openai/gpt-4.1-mini'] }
  const first = await discoverCatalog('openrouter', orConn, signal())
  assert.deepEqual(first.models, ['openai/gpt-4.1-mini', 'anthropic/claude-sonnet-4-6'])
  assert.deepEqual(first.pricing['openai/gpt-4.1-mini'], {
    input: 0.35,
    output: 1.4,
    cachedInput: 0.09,
    source: 'catalog',
  })
  assert.equal(openRouterHits, 1)

  // Cached within TTL
  const second = await discoverCatalog('openrouter', orConn, signal())
  assert.equal(openRouterHits, 1)
  assert.deepEqual(second.models, first.models)

  // Ollama fallback when /v1/models fails on compatible backend
  const ollamaBase = await server(t, (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(404).end('not found')
      return
    }
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: 'llama3.3:latest' }, { name: 'qwen2.5-coder:7b' }] }))
      return
    }
    res.writeHead(404).end()
  })
  const ollama = await discoverCatalog('compatible', { baseURL: ollamaBase, models: ['default'] }, signal())
  assert.deepEqual(ollama.models, ['llama3.3:latest', 'qwen2.5-coder:7b'])

  // refreshProviderCatalog merges models & pricing: env wins over catalog, catalog overrides builtin
  const cfg: ProviderConfig = {
    timeoutMs: 4000,
    connections: {
      openrouter: {
        baseURL: openRouterBase,
        apiKey: testKey,
        models: ['openai/gpt-4.1-mini'],
        pricing: {
          'openai/gpt-4.1-mini': { input: 0.4, output: 1.6, source: 'builtin' },
          'anthropic/claude-sonnet-4-6': { input: 9.9, output: 19.9, source: 'env' },
        },
      },
      compatible: { baseURL: ollamaBase, models: ['custom'] },
    },
  }
  const refreshed = await refreshProviderCatalog(cfg, signal())
  assert.deepEqual(refreshed.connections.openrouter?.models, [
    'openai/gpt-4.1-mini',
    'anthropic/claude-sonnet-4-6',
  ])
  assert.equal(refreshed.connections.openrouter?.pricing?.['openai/gpt-4.1-mini']?.source, 'catalog')
  assert.equal(refreshed.connections.openrouter?.pricing?.['openai/gpt-4.1-mini']?.input, 0.35)
  assert.equal(refreshed.connections.openrouter?.pricing?.['anthropic/claude-sonnet-4-6']?.source, 'env')
  assert.equal(refreshed.connections.openrouter?.pricing?.['anthropic/claude-sonnet-4-6']?.input, 9.9)
  assert.deepEqual(refreshed.connections.compatible?.models, [
    'custom',
    'llama3.3:latest',
    'qwen2.5-coder:7b',
  ])

  // Fails closed on redirects and HTTP errors
  const brokenBase = await server(t, (_, res) => {
    res.writeHead(302, { Location: openRouterBase + '/models' }).end()
  })
  const failed = await discoverCatalog('openai', { baseURL: brokenBase, apiKey: testKey, models: ['m'] })
  assert.deepEqual(failed.models, [])
  assert.deepEqual({ ...failed.pricing }, {})
})

test('native webSearch sends provider tools and extracts only safe https citations for OpenAI, Gemini, and Anthropic', async (t) => {
  const captured: Record<string, Record<string, unknown>> = {}
  const baseURL = await server(t, (req, res, raw) => {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    if (req.url === '/v1/responses') {
      captured.openai = parsed
      res.end(
        [
          { type: 'response.output_text.delta', delta: '검색 결과 요약' },
          {
            type: 'response.completed',
            response: {
              status: 'completed',
              output: [
                {
                  type: 'message',
                  content: [
                    {
                      type: 'output_text',
                      text: '검색 결과 요약',
                      annotations: [
                        { type: 'url_citation', url: 'https://example.org/oai', title: 'OAI Source' },
                        { type: 'url_citation', url: 'http://insecure.example/skip', title: 'Skip' },
                      ],
                    },
                  ],
                },
              ],
              usage: { input_tokens: 10, output_tokens: 5 },
            },
          },
        ]
          .map(evt)
          .join(''),
      )
      return
    }
    if (req.url?.startsWith('/v1/models/')) {
      captured.gemini = parsed
      res.end(
        evt({
          candidates: [
            {
              content: { parts: [{ text: '제미나이 검색 요약' }] },
              finishReason: 'STOP',
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: 'https://example.org/gem', title: 'Gemini Source' } },
                  { web: { uri: 'javascript:alert(1)', title: 'Bad' } },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4 },
        }),
      )
      return
    }
    if (req.url === '/v1/messages') {
      captured.anthropic = parsed
      res.end(
        [
          { type: 'message_start', message: { usage: { input_tokens: 9 } } },
          {
            type: 'content_block_start',
            content_block: {
              type: 'web_search_tool_result',
              content: [
                {
                  type: 'web_search_result',
                  url: 'https://example.org/anth',
                  title: 'Anthropic Source',
                  snippet: '확인된 문장',
                },
                { type: 'web_search_result', url: 'http://bad.example/no', title: 'No' },
              ],
            },
          },
          { type: 'content_block_delta', delta: { type: 'text_delta', text: '클로드 검색 요약' } },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6 } },
          { type: 'message_stop' },
        ]
          .map(evt)
          .join(''),
      )
    }
  })

  for (const provider of ['openai', 'gemini', 'anthropic'] as const) {
    const config: ProviderConfig = {
      timeoutMs: 4000,
      connections: { [provider]: { baseURL, apiKey: testKey, models: ['m'] } },
    }
    const out = await generate(config, { ...body, provider, webSearch: true }, { signal: signal() })
    assert.equal(out.citations?.length, 1)
    assert.ok(out.citations?.[0].url.startsWith('https://example.org/'))
  }

  assert.deepEqual(captured.openai.tools, [{ type: 'web_search_preview' }])
  assert.deepEqual(captured.gemini.tools, [{ google_search: {} }])
  assert.deepEqual(captured.anthropic.tools, [
    { type: 'web_search_20250305', name: 'web_search', max_uses: 5 },
  ])

  // Unsupported provider fails closed before request
  const compCfg: ProviderConfig = {
    timeoutMs: 4000,
    connections: { compatible: { baseURL, models: ['m'] } },
  }
  await assert.rejects(
    generate(compCfg, { ...body, provider: 'compatible', webSearch: true }, { signal: signal() }),
    { code: 'unsupported' },
  )
})

test('imageGeneration supports OpenAI, Gemini, and OpenRouter without retrying failed paid requests', async (t) => {
  const pngB64 = Buffer.from('fake-png-bytes').toString('base64')
  const captured: Record<string, { path: string; body: Record<string, unknown> }> = {}
  let failOnceCalls = 0
  let forceFail = false

  const baseURL = await server(t, (req, res, raw) => {
    if (forceFail) {
      failOnceCalls++
      res
        .writeHead(500, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { message: testKey } }))
      return
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url === '/v1/images/generations') {
      captured['openai:' + String(parsed.model)] = { path: req.url, body: parsed }
      res.end(
        JSON.stringify({
          data: [{ b64_json: pngB64, revised_prompt: '미니멀 포스터' }],
          usage: { input_tokens: 12, output_tokens: 34 },
        }),
      )
      return
    }
    if (req.url?.endsWith(':generateContent')) {
      captured.gemini = { path: req.url, body: parsed }
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '생성 완료' }, { inlineData: { mimeType: 'image/webp', data: pngB64 } }],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 15 },
        }),
      )
      return
    }
    if (req.url === '/v1/chat/completions') {
      captured.openrouter = { path: req.url, body: parsed }
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '오픈라우터 이미지',
                images: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${pngB64}` } }],
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 8, cost: 0.01 },
        }),
      )
    }
  })

  const config: ProviderConfig = {
    timeoutMs: 4000,
    connections: {
      openai: { baseURL, apiKey: testKey, models: ['dall-e-3', 'gpt-image-1'] },
      gemini: { baseURL, apiKey: testKey, models: ['gemini-2.5-flash'] },
      openrouter: { baseURL, apiKey: testKey, models: ['google/gemini-2.5-flash'] },
      anthropic: { baseURL, apiKey: testKey, models: ['claude-sonnet-4-6'] },
    },
  }

  // OpenAI non-gpt-image sends response_format: b64_json
  const oaiDalle = await generate(
    config,
    {
      provider: 'openai',
      model: 'dall-e-3',
      prompt: '포스터',
      imageGeneration: { size: '1024x1024', count: 1 },
    },
    { signal: signal() },
  )
  assert.equal(oaiDalle.images?.length, 1)
  assert.equal(oaiDalle.images?.[0].dataUrl, `data:image/png;base64,${pngB64}`)
  assert.equal(captured['openai:dall-e-3'].body.response_format, 'b64_json')
  assert.deepEqual(oaiDalle.usage, { input: 12, output: 34 })

  // OpenAI gpt-image-1 omits response_format
  const oaiGptImg = await generate(
    config,
    { provider: 'openai', model: 'gpt-image-1', prompt: '배너', imageGeneration: { count: 1 } },
    { signal: signal() },
  )
  assert.equal(oaiGptImg.images?.length, 1)
  assert.equal('response_format' in captured['openai:gpt-image-1'].body, false)

  // Gemini responseModalities: ['IMAGE', 'TEXT']
  const gemImg = await generate(
    config,
    { provider: 'gemini', model: 'gemini-2.5-flash', prompt: '일러스트', imageGeneration: { count: 1 } },
    { signal: signal() },
  )
  assert.equal(gemImg.images?.[0].dataUrl, `data:image/webp;base64,${pngB64}`)
  assert.deepEqual(
    (captured.gemini.body.generationConfig as { responseModalities: string[] }).responseModalities,
    ['IMAGE', 'TEXT'],
  )

  // OpenRouter modalities: ['image', 'text']
  const orImg = await generate(
    config,
    {
      provider: 'openrouter',
      model: 'google/gemini-2.5-flash',
      prompt: '아이콘',
      imageGeneration: { count: 1 },
    },
    { signal: signal() },
  )
  assert.equal(orImg.images?.[0].dataUrl, `data:image/png;base64,${pngB64}`)
  assert.deepEqual(captured.openrouter.body.modalities, ['image', 'text'])

  // Unsupported provider & invalid options rejected before network
  await assert.rejects(
    generate(
      config,
      { provider: 'anthropic', prompt: '그림', imageGeneration: { count: 1 } },
      { signal: signal() },
    ),
    { code: 'unsupported' },
  )
  await assert.rejects(
    generate(
      config,
      { provider: 'openai', prompt: '그림', imageGeneration: { size: 'bad' } },
      { signal: signal() },
    ),
    { code: 'invalid' },
  )

  // Paid image generation NEVER retries on failure and never leaks error body
  forceFail = true
  await assert.rejects(
    generate(
      config,
      { provider: 'openai', model: 'gpt-image-1', prompt: '실패 테스트', imageGeneration: { count: 1 } },
      { signal: signal() },
    ),
    (e: unknown) => e instanceof ProviderError && e.code === 'transport' && !String(e).includes(testKey),
  )
  assert.equal(failOnceCalls, 1)
})

test('OpenRouter sends ephemeral cache_control for Anthropic/Gemini models and provider cooldown fast-fails without charging', async (t) => {
  let capturedBody: Record<string, unknown> | undefined
  let rateHits = 0
  let mode: 'cache' | 'rate' = 'cache'
  const baseURL = await server(t, (_req, res, raw) => {
    if (mode === 'rate') {
      rateHits++
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' })
      res.end(JSON.stringify({ error: { message: 'too many requests' } }))
      return
    }
    capturedBody = JSON.parse(raw) as Record<string, unknown>
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.end(streams.compatible.map(evt).join('') + 'data: [DONE]\n\n')
  })
  const config: ProviderConfig = {
    timeoutMs: 4000,
    connections: {
      openrouter: { baseURL, apiKey: testKey, models: ['anthropic/claude-sonnet-4-6'] },
    },
  }
  const res = await generate(
    config,
    {
      ...body,
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4-6',
      images: [img],
      cachePrefix: 'SHARED_CTX',
    },
    { signal: signal() },
  )
  assert.equal(res.text, '한글')
  const msgs = capturedBody?.messages as Array<{ role: string; content: unknown }>
  assert.deepEqual(msgs[0], {
    role: 'system',
    content: [{ type: 'text', text: body.system, cache_control: { type: 'ephemeral' } }],
  })
  assert.deepEqual(msgs[1], {
    role: 'user',
    content: [
      { type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } },
      { type: 'text', text: 'SHARED_CTX', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: body.prompt },
    ],
  })

  // Trigger 429 Retry-After cooldown -> second call fast-fails with notCharged: true and 0 extra upstream hits
  mode = 'rate'
  await assert.rejects(
    generate(
      config,
      { ...body, provider: 'openrouter', model: 'anthropic/claude-sonnet-4-6' },
      { signal: signal() },
    ),
    (e: unknown) => e instanceof ProviderError && e.code === 'rate_limit',
  )
  assert.equal(rateHits, 1)
  await assert.rejects(
    generate(
      config,
      { ...body, provider: 'openrouter', model: 'anthropic/claude-sonnet-4-6' },
      { signal: signal() },
    ),
    (e: unknown) => e instanceof ProviderError && e.code === 'rate_limit' && e.notCharged === true,
  )
  assert.equal(rateHits, 1)
})
