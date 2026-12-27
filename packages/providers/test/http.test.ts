import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import {
  configFromEnv,
  generate,
  listProviders,
  probe,
  ProviderError,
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
      assert.deepEqual(value.usage, { input: 7, output: 3 })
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
      expect: 'incomplete',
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
  assert.equal(list.length, 11)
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
