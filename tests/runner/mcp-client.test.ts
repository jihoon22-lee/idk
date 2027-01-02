import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  listMcpResources,
  parseMcpSourcesEnv,
  readMcpResources,
  rejectMcpToolCall,
} from '../../apps/runner/src/mcp-client.ts'

async function startMockMcp(t: TestContext) {
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c)
    const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      method: string
      params?: { uri?: string }
      id: number
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    if (rpc.method === 'resources/list') {
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            resources: [{ uri: 'doc://spec', name: 'Spec', mimeType: 'text/plain', size: 64 }],
          },
        }),
      )
      return
    }
    if (rpc.method === 'resources/read' && rpc.params?.uri === 'doc://spec') {
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            contents: [{ mimeType: 'text/plain', text: 'Safe spec with sk-1234567890abcdefghijklmnop' }],
          },
        }),
      )
      return
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'denied' } }))
  })
  srv.listen(0, '127.0.0.1')
  t.after(() => {
    srv.close()
    srv.closeAllConnections()
  })
  await once(srv, 'listening')
  const addr = srv.address()
  assert.ok(addr && typeof addr === 'object')
  return `http://127.0.0.1:${addr.port}/mcp`
}

test('MCP client enforces read-only resources, redacts secrets, and blocks tools/call', async (t) => {
  const url = await startMockMcp(t)
  const sources = parseMcpSourcesEnv(
    JSON.stringify([
      { id: 'docs', label: 'Local Docs', transport: 'streamable_http', url },
      { id: 'bad', label: 'Insecure', transport: 'streamable_http', url: 'http://example.com/mcp' },
    ]),
  )
  assert.equal(sources.length, 1)
  assert.equal(sources[0]?.id, 'docs')

  const list = await listMcpResources(sources[0]!, AbortSignal.timeout(5_000))
  assert.equal(list.length, 1)
  assert.equal(list[0]?.uri, 'doc://spec')

  const read = await readMcpResources(
    sources,
    [{ sourceId: 'docs', uri: 'doc://spec' }],
    AbortSignal.timeout(5_000),
  )
  assert.equal(read.length, 1)
  assert.ok(!read[0]!.text.includes('sk-1234567890abcdefghijklmnop'))

  assert.throws(() => rejectMcpToolCall('write_file'), /tools\/call/)
})
