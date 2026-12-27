import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { gunzipSync, zstdDecompressSync } from 'node:zlib'
import { listProviders, configFromEnv, generate, probe } from '../src/index.ts'

assert.equal(process.env.IDK_TEST_FIXTURE, 'loopback-only', 'Run via native-smoke.sh')
const answer = 'idk 응답 확인'
const key = 'idk-local-fixture'
const prompt = 'local fixture only'
const image = {
  mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
const requests: Array<{ prompt: boolean; image: boolean }> = []

function sse(res: ServerResponse, item: Record<string, unknown>) {
  if (item.type) res.write('event: ' + item.type + '\n')
  res.write('data: ' + JSON.stringify(item) + '\n\n')
}

function openAI(res: ServerResponse) {
  const item = {
    id: 'msg_abc',
    type: 'message',
    role: 'assistant',
    content: [{ type: 'output_text', text: answer }],
  }
  const response = {
    id: 'resp_abc',
    object: 'response',
    model: 'fixture',
    status: 'completed',
    output: [item],
    usage: {
      input_tokens: 12,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 20,
    },
  }
  sse(res, { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } })
  sse(res, { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } })
  sse(res, {
    type: 'response.output_text.delta',
    item_id: item.id,
    output_index: 0,
    content_index: 0,
    delta: answer,
  })
  sse(res, { type: 'response.output_item.done', output_index: 0, item })
  sse(res, { type: 'response.completed', response })
}

function anthropic(res: ServerResponse) {
  const message = {
    id: 'msg_abc',
    type: 'message',
    role: 'assistant',
    content: [],
    model: 'claude-sonnet-4-6',
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 0 },
  }
  sse(res, { type: 'message_start', message })
  sse(res, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  sse(res, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } })
  sse(res, { type: 'content_block_stop', index: 0 })
  sse(res, {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 8 },
  })
  sse(res, { type: 'message_stop' })
}

function chat(res: ServerResponse) {
  const base = { id: 'chatcmpl-abc', object: 'chat.completion.chunk', created: 1798383000, model: 'fixture' }
  sse(res, {
    ...base,
    choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }],
  })
  sse(res, {
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
  })
  res.write('data: [DONE]\n\n')
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url!, 'http://localhost').pathname
  if (!['/v1/responses', '/v1/messages', '/v1/chat/completions'].includes(path)) {
    req.resume()
    res.writeHead(404).end()
    return
  }
  const parts: Uint8Array[] = []
  for await (const chunk of req) parts.push(chunk)
  const raw = Buffer.concat(parts)
  const encoding = req.headers['content-encoding']
  const body = (
    encoding === 'zstd' ? zstdDecompressSync(raw) : encoding === 'gzip' ? gunzipSync(raw) : raw
  ).toString('utf8')
  // Some CLIs re-encode images (e.g. OMP to WebP).
  const hasImage =
    body.includes('iVBORw0KGgo') || /data:image\/(?:jpeg|webp);base64,[A-Za-z0-9+/]{32}/.test(body)
  requests.push({ prompt: body.includes(prompt), image: hasImage })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (path === '/v1/responses') openAI(res)
  else if (path === '/v1/messages') anthropic(res)
  else chat(res)
  res.end()
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert.ok(address && typeof address !== 'string')
const base = 'http://127.0.0.1:' + address.port
const home = await mkdtemp('/tmp/idk-fixture-')
const files: Record<string, unknown> = {
  '.codex/config.toml':
    'model="fixture"\nmodel_provider="local"\n[model_providers.local]\nname="Offline"\nbase_url="' +
    base +
    '/v1"\nwire_api="responses"\nrequest_max_retries=0\nstream_max_retries=0\n',
  'pi/settings.json': { defaultProvider: 'local', defaultModel: 'fixture' },
  'pi/models.json': {
    providers: {
      local: {
        baseUrl: base + '/v1',
        api: 'openai-completions',
        apiKey: key,
        models: [
          { id: 'fixture', name: 'Fixture', input: ['text', 'image'], contextWindow: 65536, maxTokens: 4096 },
        ],
      },
    },
  },
  'omp/models.yml':
    'providers:\n  local:\n    baseUrl: ' +
    base +
    '/v1\n    api: openai-completions\n    apiKey: ' +
    key +
    '\n    models:\n      - id: fixture\n        name: Fixture\n        input: [text, image]\n        contextWindow: 65536\n        maxTokens: 4096\n',
  'config/opencode/opencode.json': {
    update: 'disable',
    share: 'disabled',
    model: 'local/fixture',
    providers: {
      local: {
        name: 'Offline',
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: base + '/v1', apiKey: key },
        models: { fixture: { modalities: { input: ['text', 'image'], output: ['text'] } } },
      },
    },
  },
}
for (const [path, value] of Object.entries(files)) {
  const name = join(home, path)
  await mkdir(join(name, '..'), { recursive: true })
  await writeFile(name, typeof value === 'string' ? value : JSON.stringify(value))
}
const sdkDirectory = '/sdk/node_modules/@anthropic-ai/claude-agent-sdk'
const sdkInstalled = existsSync(sdkDirectory + '/sdk.mjs')
const config = configFromEnv({
  PATH: process.env.PATH,
  HOME: home,
  XDG_CONFIG_HOME: join(home, 'config'),
  IDK_HARNESSES: 'codex,claude,opencode,pi,omp,claude_sdk',
  IDK_CLAUDE_SDK_DIR: sdkDirectory,
  IDK_CLAUDE_SDK_API_KEY: key,
  IDK_CLAUDE_SDK_MODELS: 'claude-sonnet-4-6',
  IDK_CODEX_MODELS: 'fixture',
  IDK_CLAUDE_MODELS: 'claude-sonnet-4-6',
  IDK_PI_MODELS: 'local/fixture',
  IDK_OMP_MODELS: 'local/fixture',
  IDK_OPENCODE_MODELS: 'local/fixture',
  IDK_PROVIDER_TIMEOUT_MS: '25000',
})
Object.assign(config.connections.claude!.env!, {
  ANTHROPIC_API_KEY: key,
  ANTHROPIC_BASE_URL: base,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
})
if (sdkInstalled) {
  assert.ok(config.connections.claude_sdk)
  Object.assign(config.connections.claude_sdk.env!, { ANTHROPIC_BASE_URL: base })
}
Object.assign(config.connections.pi!.env!, { PI_CODING_AGENT_DIR: join(home, 'pi') })
Object.assign(config.connections.omp!.env!, { PI_CODING_AGENT_DIR: join(home, 'omp') })
for (const item of listProviders(config)) {
  if (item.id === 'claude_sdk' && !sdkInstalled) continue
  if (item.kind !== 'harness' || item.id === 'acp') continue
  const id = item.id
  try {
    const version = execFileSync(
      id === 'claude_sdk' ? '/cli/claude' : config.connections[id]!.binary!,
      ['--version'],
      {
        encoding: 'utf8',
        timeout: 10000,
      },
    ).match(/\d+\.\d+\.\d+\b/)?.[0]
    assert.ok(version && version !== '0.0.0', id + ' version unavailable')
    const before = requests.length
    const status = await probe(config, id)
    assert.equal(status.status, 'handshake', status.detail)
    assert.equal(requests.length, before, 'probe made a model call')
    const result = await generate(
      config,
      { provider: id, prompt, images: [image] },
      { signal: AbortSignal.timeout(25_000) },
    )
    assert.ok(
      requests.slice(before).some((item) => item.prompt),
      'missing user prompt',
    )
    assert.ok(
      requests.slice(before).some((item) => item.prompt && item.image),
      'missing user image',
    )
    assert.equal(result.text.trim(), answer)
    assert.equal(result.usage?.input, 12)
    assert.equal(result.usage?.output, 8)
    console.log(id, status.version ?? version, 'OK handshake + mock multimodal inference', result.usage)
  } catch (e) {
    process.exitCode = 1
    console.log(id, 'failed', String(e))
  }
}
server.close()
server.closeAllConnections()
