import { createServer } from 'node:http'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MCP_TOOLS, handleMcpRequest, validateMcpServerUrl } from '../../apps/runner/src/idk-mcp.ts'

test('idk-mcp validates loopback/HTTPS URLs and exposes strictly 3 least-privilege tools', () => {
  assert.doesNotThrow(() => validateMcpServerUrl('http://127.0.0.1:4310'))
  assert.doesNotThrow(() => validateMcpServerUrl('https://idk.example.com'))
  assert.throws(() => validateMcpServerUrl('http://evil.example.com'), /HTTPS or loopback/)

  assert.deepEqual(
    MCP_TOOLS.map((t) => t.name),
    ['idk_submit_candidate', 'idk_get_round_summary', 'idk_await_human_pick'],
  )
})

test('idk-mcp handles initialize, tools/list, tools/call, and rejects forbidden tools', async (t) => {
  const seen: string[] = []
  const srv = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization}`)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/mcp/round-summary') {
      res.end(JSON.stringify({ goal: 'Pick copy', decisions: ['D1'], pins: [], excluded: [] }))
    } else if (req.url === '/api/mcp/submit-candidate') {
      res.statusCode = 201
      res.end(JSON.stringify({ roundId: 'r1', candidateId: 'c1' }))
    } else {
      res.end(JSON.stringify({ picked: true, selection: ['c1'] }))
    }
  })
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  t.after(() => srv.close())
  const addr = srv.address() as { port: number }
  const cfg = { serverUrl: `http://127.0.0.1:${addr.port}`, token: `idkm_${'a'.repeat(48)}` }

  const init = (await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }, cfg)) as {
    result: { serverInfo: { version: string } }
  }
  assert.equal(init.result.serverInfo.version, '0.4.0')

  const list = (await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, cfg)) as {
    result: { tools: unknown[] }
  }
  assert.equal(list.result.tools.length, 3)

  const summary = (await handleMcpRequest(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'idk_get_round_summary', arguments: {} } },
    cfg,
  )) as { result: { content: Array<{ text: string }> } }
  assert.ok(summary.result.content[0]?.text.includes('Pick copy'))

  const forbidden = (await handleMcpRequest(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'idk_publish', arguments: {} } },
    cfg,
  )) as { error: { code: number } }
  assert.equal(forbidden.error.code, -32601)
  assert.ok(seen.some((s) => s.includes('/api/mcp/round-summary')))
})
