import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocketServer, type WebSocket } from 'ws'

const root = fileURLToPath(new URL('../../', import.meta.url))
const user = randomUUID(),
  project = randomUUID()
const syntheticKey = 'only-for-loopback-tests'
const prompt = '두 가지 화면을 비교해 주세요'
const token = () => 'idkr_' + randomBytes(32).toString('hex')

function run() {
  const ticket = randomUUID()
  return {
    type: 'run',
    id: randomUUID(),
    input: {
      user,
      project,
      uploads: [],
      payload: {
        version: 1,
        kind: 'generate',
        ticket,
        explorationId: randomUUID(),
        via: 'runner',
        limits: { timeoutSec: 30 },
        route: { provider: 'compatible', model: 'sample', via: 'runner' },
        goal: prompt,
        change: '',
        action: 'new',
        format: 'document',
        strategy: 'single',
        angle: '설명',
        role: 'planner',
        count: 1,
        pins: [],
        excluded: [],
        decisions: [],
        context: [],
        uploads: [],
        parents: [],
        urls: [],
        search: false,
      },
    },
  }
}

type Message = {
  type: string
  id?: string
  line?: string
  error?: string
  info?: { label: string; providers: Array<{ id: string; models: string[] }> }
  result?: { artifact: { title: string }; model: string }
}
async function until<T>(label: string, read: () => T | undefined, timeout = 20000): Promise<T> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = read()
    if (value !== undefined) return value
    await delay(20)
  }
  throw new Error('Timed out waiting for ' + label)
}

async function setup(
  t: TestContext,
  options: { refuse?: boolean; allow?: string; invalidUrl?: boolean } = {},
) {
  const home = await mkdtemp(join(tmpdir(), 'idk-runner-test-'))
  const auth = token()
  const replies: Message[] = []
  const sockets: WebSocket[] = []
  const received: string[] = []
  let validAuth = false,
    validModelKey = false,
    pending = false,
    closed = 0
  const model = createServer(async (req, res) => {
    let text = ''
    req.setEncoding('utf8')
    for await (const chunk of req) text += chunk
    received.push(text)
    validModelKey =
      req.headers.authorization === 'Bearer ' + syntheticKey && req.url === '/v1/chat/completions'
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.once('close', () => {
      closed++
    })
    if (pending) {
      res.write(': hold\n\n')
      return
    }
    const answer = { title: '확정된 문서', summary: '요약', markdown: '# 예시' }
    const delta = {
      choices: [{ delta: { content: JSON.stringify(answer) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 7, completion_tokens: 5 },
    }
    res.end('data: ' + JSON.stringify(delta) + '\n\ndata: [DONE]\n\n')
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const http = model.address()
  assert.ok(http && typeof http === 'object')
  const gate = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    path: '/api/runner/socket',
    verifyClient(info, done) {
      validAuth =
        info.req.headers.authorization === 'Bearer ' + auth &&
        !info.req.headers.origin &&
        info.req.url === '/api/runner/socket'
      if (options.refuse || !validAuth) return done(false, 401, 'authorization refused')
      done(true)
    },
  })
  gate.on('connection', (ws) => {
    sockets.push(ws)
    ws.on('message', (raw) => replies.push(JSON.parse(String(raw)) as Message))
    ws.on('error', () => {})
  })
  await once(gate, 'listening')
  const address = gate.address()
  assert.ok(address && typeof address === 'object')
  const proc = spawn(process.execPath, ['--import', 'tsx', 'apps/runner/src/main.ts'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      HOME: home,
      IDK_SERVER: options.invalidUrl
        ? 'http://example.com/?token=' + auth
        : 'http://127.0.0.1:' + address.port,
      IDK_RUNNER_TOKEN: auth,
      IDK_RUNNER_NAME: 'isolated runner',
      IDK_RUNNER_ALLOW: options.allow ?? 'generate',
      IDK_COMPATIBLE_BASE_URL: 'http://127.0.0.1:' + http.port + '/v1',
      IDK_COMPATIBLE_MODELS: 'sample',
      IDK_COMPATIBLE_API_KEY: syntheticKey,
      IDK_EXECUTION_DIR: join(home, 'runtime'),
    },
  })
  let stream = ''
  proc.stdout.on('data', (chunk) => {
    stream += chunk
  })
  proc.stderr.on('data', (chunk) => {
    stream += chunk
  })
  const exit = new Promise<number | null>((resolve, reject) => {
    proc.on('error', reject)
    proc.once('exit', (code) => resolve(code))
  })
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGTERM')
      const fallback = setTimeout(() => proc.kill('SIGKILL'), 3000)
      await exit
      clearTimeout(fallback)
    }
    for (const ws of sockets) ws.terminate()
    gate.close()
    model.close()
    model.closeAllConnections()
    await rm(home, { recursive: true, force: true })
    const out = JSON.stringify({ stream, replies, received })
    assert.equal(
      out.includes(auth) || out.includes(syntheticKey),
      false,
      'an authentication value was disclosed',
    )
  })
  return {
    sockets,
    replies,
    received,
    proc,
    exit,
    authorized: () => validAuth,
    hasModelKey: () => validModelKey,
    closed: () => closed,
    hold: (value: boolean) => {
      pending = value
    },
    send: (msg: object) => sockets.at(-1)!.send(JSON.stringify(msg)),
    ready: (index = 0) =>
      until('ready ' + index, () => replies.filter((e) => e.type === 'ready')[index]?.info),
    done: (id: string, type = 'done') =>
      until(type, () => replies.find((e) => e.id === id && e.type === type)),
  }
}

test('paired runner advertises the selected model and sends each dispatch to local API at most once', async (t) => {
  const r = await setup(t)
  const info = await r.ready()
  assert.ok(r.authorized())
  assert.equal(info.label, 'isolated runner')
  assert.deepEqual(info.providers.find((p) => p.id === 'compatible')?.models, ['sample'])
  const first = run()
  r.send(first)
  r.send(first)
  const output = await r.done(first.id)
  assert.equal(output.result?.artifact.title, '확정된 문서')
  assert.equal(output.result?.model, 'sample')
  assert.ok(r.hasModelKey() && r.received[0].includes(prompt))
  assert.equal(r.received.length, 1)
  r.send(first)
  assert.match((await r.done(first.id, 'failed')).error ?? '', /이미 처리한/)
  assert.equal(r.received.length, 1)
  const duplicate = { ...first, id: randomUUID() }
  r.send(duplicate)
  assert.match((await r.done(duplicate.id, 'failed')).error ?? '', /이미 처리한/)
  assert.equal(r.received.length, 1)
  const denied = run()
  denied.input.payload.route.via = 'server'
  r.send(denied)
  await r.done(denied.id, 'failed')
  assert.equal(r.received.length, 1)
  const other = { ...first, id: randomUUID(), input: { ...first.input, project: randomUUID() } }
  r.send(other)
  await r.done(other.id)
  assert.equal(r.received.length, 2)
  r.sockets[0].close(4001, 'replaced')
  assert.equal(await r.exit, 0)
})

test('cancelling a live paired generation interrupts HTTP and does not mark it as done', async (t) => {
  const r = await setup(t)
  await r.ready()
  r.hold(true)
  const msg = run()
  r.send(msg)
  await until('mock prompt', () => r.received[0])
  r.send({ type: 'cancel', id: msg.id })
  await r.done(msg.id, 'cancelled')
  await until('cancelled stream closed', () => r.closed() || undefined)
  assert.ok(!r.replies.some((e) => e.type === 'done' && e.id === msg.id))
  assert.equal(r.received.length, 1)
  r.proc.kill('SIGTERM')
  assert.equal(await r.exit, 0)
})

test('connection loss aborts in-flight work; reconnected runner refuses replay but accepts a new dispatch', async (t) => {
  const r = await setup(t)
  await r.ready()
  r.hold(true)
  const msg = run()
  r.send(msg)
  await until('mock prompt', () => r.received[0])
  const duplicate = { ...msg, id: randomUUID() }
  r.send(duplicate)
  assert.match((await r.done(duplicate.id, 'failed')).error ?? '', /이미 처리한/)
  r.sockets[0].terminate()
  await r.ready(1)
  await until('orphaned stream closed', () => r.closed() || undefined)
  r.send(msg)
  await r.done(msg.id, 'failed')
  const replay = { ...msg, id: randomUUID() }
  r.send(replay)
  assert.match((await r.done(replay.id, 'failed')).error ?? '', /이미 처리한/)
  assert.equal(r.received.length, 1)
  r.hold(false)
  const next = run()
  r.send(next)
  await r.done(next.id)
  assert.equal(r.received.length, 2)
  assert.ok(!r.replies.some((e) => e.type === 'done' && e.id === msg.id))
})

test('noninteractive runner requires explicit source and search permissions and never auto-applies changes', async (t) => {
  const r = await setup(t, { allow: 'generate,apply' })
  await r.ready()
  const msg = run()
  Object.assign(msg.input.payload, {
    sourceConsent: true,
    projectFiles: { source: { kind: 'local', ref: 'sample' }, paths: ['README.md'], digest: 'test' },
  })
  r.send(msg)
  assert.match((await r.done(msg.id, 'failed')).error ?? '', /직접 승인/)
  const search = run()
  search.input.payload.search = true
  r.send(search)
  assert.match((await r.done(search.id, 'failed')).error ?? '', /직접 승인/)
  const withUrl = run()
  Object.assign(withUrl.input.payload, { urls: ['https://example.com'] })
  r.send(withUrl)
  assert.match((await r.done(withUrl.id, 'failed')).error ?? '', /직접 승인/)
  const apply = run()
  Object.assign(apply.input.payload, { kind: 'apply', buildId: randomUUID() })
  r.send(apply)
  assert.match((await r.done(apply.id, 'failed')).error ?? '', /직접 승인/)
  assert.equal(r.received.length, 0)
})

test('noninteractive runner with IDK_RUNNER_ALLOW=build requires source permission for local source builds', async (t) => {
  const r = await setup(t, { allow: 'build' })
  await r.ready()
  const id = randomUUID()
  r.send({
    type: 'run',
    id,
    input: {
      user: randomUUID(),
      project: randomUUID(),
      uploads: [],
      payload: {
        version: 1,
        ticket: randomUUID(),
        explorationId: 'exp-1',
        kind: 'build',
        via: 'runner',
        location: 'local',
        cloudConsent: false,
        source: { kind: 'local', ref: 'sample' },
        files: { 'index.html': '<h1>hi</h1>' },
        limits: { timeoutSec: 30 },
      },
    },
  })
  assert.match((await r.done(id, 'failed')).error ?? '', /직접 승인/)
  assert.equal(r.received.length, 0)
})

test('revoked runner does not retry with rejected credentials', { timeout: 30000 }, async (t) => {
  const r = await setup(t, { refuse: true })
  assert.equal(await r.exit, 1)
  assert.ok(r.authorized())
  assert.equal(r.replies.length, 0)
})

test('runner refuses non-loopback plaintext origins', { timeout: 30000 }, async (t) => {
  const r = await setup(t, { invalidUrl: true })
  assert.equal(await r.exit, 1)
  assert.equal(r.sockets.length, 0)
})
