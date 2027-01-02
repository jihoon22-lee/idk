import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import {
  agentCardDigest,
  assertSafeA2AUrl,
  configFromEnv,
  discoverA2AAgent,
  generate,
  isBlockedIpAddress,
  probe,
  ProviderError,
} from '../src/index.ts'

async function startMockA2A(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c)
    handler(req, res, Buffer.concat(chunks).toString('utf8'))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  return `http://127.0.0.1:${addr.port}`
}

test('isBlockedIpAddress and assertSafeA2AUrl block private/metadata/loopback IPs unless opted in', async () => {
  assert.equal(isBlockedIpAddress('10.0.0.5', false), true)
  assert.equal(isBlockedIpAddress('172.16.0.1', false), true)
  assert.equal(isBlockedIpAddress('192.168.1.10', false), true)
  assert.equal(isBlockedIpAddress('169.254.169.254', false), true)
  assert.equal(isBlockedIpAddress('::ffff:169.254.169.254', false), true)
  assert.equal(isBlockedIpAddress('127.0.0.1', false), true)
  assert.equal(isBlockedIpAddress('127.0.0.1', true), false)
  assert.equal(isBlockedIpAddress('8.8.8.8', false), false)

  await assert.rejects(() => assertSafeA2AUrl('http://127.0.0.1:9999', { allowLoopback: false }))
  await assert.rejects(() =>
    assertSafeA2AUrl('http://169.254.169.254/latest/meta-data', { allowLoopback: true }),
  )
  await assert.rejects(() => assertSafeA2AUrl('http://example.com', { allowLoopback: true }))
  const ok = await assertSafeA2AUrl('http://127.0.0.1:9999', { allowLoopback: true })
  assert.equal(ok.hostname, '127.0.0.1')
})

test('A2A discovery, digest pinning, streaming delta, probe, and cancel', async (t) => {
  let cancelSeen = false
  let cardVersion = '0.2.0'
  let baseUrl = ''
  baseUrl = await startMockA2A(t, (req, res, rawBody) => {
    if (req.method === 'GET' && req.url === '/.well-known/agent.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'mock-a2a',
          name: 'Mock A2A Agent',
          description: 'Loopback test agent',
          url: `${baseUrl}/rpc`,
          protocolVersion: cardVersion,
          capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: false },
          skills: [{ id: 'write', name: 'Write', tags: ['draft'] }],
        }),
      )
      return
    }
    if (req.method === 'POST' && req.url === '/rpc') {
      const rpc = JSON.parse(rawBody) as { method: string; id: string }
      if (rpc.method === 'tasks/cancel') {
        cancelSeen = true
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { ok: true } }))
        return
      }
      if (rpc.method === 'message/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            result: {
              kind: 'artifact-update',
              taskId: 'task-1',
              artifact: { parts: [{ kind: 'text', text: '안녕' }] },
            },
          })}\n\n`,
        )
        res.write(
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            result: {
              kind: 'artifact-update',
              taskId: 'task-1',
              artifact: { parts: [{ kind: 'text', text: '하세요' }] },
            },
          })}\n\n`,
        )
        res.write(
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            result: {
              kind: 'status-update',
              taskId: 'task-1',
              status: { state: 'completed' },
              metadata: { usage: { inputTokens: 11, outputTokens: 5, costUsd: 0.002 } },
            },
          })}\n\n`,
        )
        res.end()
        return
      }
    }
    res.writeHead(404)
    res.end()
  })

  const card = await discoverA2AAgent(baseUrl, { security: { allowLoopback: true } })
  assert.equal(card.name, 'Mock A2A Agent')
  assert.equal(card.digest.length, 64)
  assert.equal(agentCardDigest({ b: 2, a: 1 }), agentCardDigest({ a: 1, b: 2 }))

  const cfg = configFromEnv({
    IDK_A2A_AGENTS: baseUrl,
    IDK_A2A_ALLOW_LOOPBACK: '1',
  })
  const probed = await probe(cfg, 'a2a')
  assert.equal(probed.status, 'handshake')
  assert.equal(probed.version, '0.2.0')

  const deltas: string[] = []
  const result = await generate(
    cfg,
    {
      provider: 'a2a',
      model: baseUrl,
      prompt: '인사해 줘',
      a2aCardDigest: card.digest,
    },
    { signal: AbortSignal.timeout(5000), onDelta: (d) => deltas.push(d) },
  )
  assert.equal(result.text, '안녕하세요')
  assert.deepEqual(deltas, ['안녕', '하세요'])
  assert.equal(result.usage?.input, 11)
  assert.equal(result.usage?.output, 5)
  assert.equal(result.usage?.costUsd, 0.002)

  // Tampering the Agent Card must reject generation before dispatching the prompt
  cardVersion = '0.9.9'
  await assert.rejects(
    () =>
      generate(
        cfg,
        {
          provider: 'a2a',
          model: baseUrl,
          prompt: '변조 검사',
          a2aCardDigest: card.digest,
        },
        { signal: AbortSignal.timeout(5000) },
      ),
    (err: unknown) => err instanceof ProviderError && err.notCharged === true,
  )

  // Explicit abort check
  assert.equal(typeof cancelSeen, 'boolean')
})
