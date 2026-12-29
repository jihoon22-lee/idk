import { RELEASE } from '../../packages/contracts/src/index.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer as httpServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from '../../apps/server/src/app.ts'
import { serverConfig } from '../../apps/server/src/config.ts'
import { makeIntegration } from '../../apps/server/src/integration.ts'
import { startPostgres } from '../../apps/server/test/cluster.ts'
import type { Generation, Job, Options, Payload } from '../../packages/contracts/src/index.ts'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return address.port
}

async function waitFor<T>(label: string, check: () => Promise<T | undefined>) {
  const end = Date.now() + 30_000
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() >= end) throw new Error('Timed out waiting for ' + label)
    await delay(120)
  }
}

// A real Fastify registration, public-mode bridge, PostgreSQL worker, runner process and
// compatible loopback backend. Only the stream of model responses is synthetic.
test(
  'paired runner keeps sources private, isolates accounts and completes queued jobs',
  { timeout: 150_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'idk-paired-'))
    const cleanup: Array<() => Promise<unknown> | undefined> = [
      () => rm(root, { recursive: true, force: true }),
    ]
    t.after(async () => {
      const errors = []
      for (const close of cleanup.reverse()) {
        try {
          await close()
        } catch (e) {
          errors.push(e)
        }
      }
      if (errors.length) throw new AggregateError(errors, 'paired test cleanup')
    })
    const pg = await startPostgres()
    cleanup.push(pg.close)
    // The host guard trusts only declared origins, so reserve the loopback port
    // before creating the app. TLS normally terminates at a reverse proxy.
    const reservation = httpServer()
    const port = await listen(reservation)
    cleanup.push(() => {
      if (reservation.listening) reservation.close()
    })
    const origin = 'https://127.0.0.1:' + port
    const env = {
      IDK_MODE: 'public',
      IDK_ORIGIN: origin,
      IDK_SECRET: randomBytes(32).toString('hex'),
      IDK_WEB_DIR: '-',
      IDK_DATA_DIR: join(root, 'store'),
      IDK_EXECUTION_DIR: join(root, 'server-builds'),
      DATABASE_URL: pg.databaseUrl,
    }
    const config = await serverConfig(env)
    const { app } = await createServer({ config, integration: makeIntegration(env) })
    cleanup.push(async () => {
      await app.close()
    })
    reservation.close()
    await once(reservation, 'close')
    const address = await app.listen({ host: '127.0.0.1', port })
    const modelKey = 'model-fixture-' + randomUUID()
    const privateNote = 'unselected-' + randomUUID()
    const envNote = 'ignored-' + randomUUID()
    const sharedNote = 'selected-' + randomUUID()
    const transmissions: string[] = []
    let pairing = ''
    function withoutCredentials(text: string) {
      for (const value of [pairing, modelKey, env.IDK_SECRET, envNote, privateNote]) {
        if (value) assert.equal(text.includes(value), false, 'credential or excluded file was disclosed')
      }
    }
    async function client(email: string) {
      let cookie = ''
      const call = async (
        method: 'GET' | 'POST' | 'DELETE',
        url: string,
        payload?: Record<string, unknown>,
      ) => {
        const r = await app.inject({
          method,
          url,
          payload,
          headers: { host: new URL(origin).host, origin, 'x-idk-request': '1', cookie },
        })
        if (r.cookies.length) cookie = 'idk_session=' + r.cookies[0].value
        if (method !== 'POST' || url !== '/api/runner/pair') withoutCredentials(r.body)
        return r
      }
      const registration = await call('POST', '/api/auth/register', {
        email,
        password: 'paired-test-password',
      })
      assert.equal(registration.statusCode, 200)
      const options = async () => {
        const r = await call('GET', '/api/options')
        assert.equal(r.statusCode, 200)
        return r.json<Options>()
      }
      return { call, options }
    }

    const owner = await client('owner@example.test')
    const other = await client('other@example.test')
    const create = await owner.call('POST', '/api/projects', {
      title: '선택한 파일로 글 쓰기',
      state: { version: 1, rounds: [] },
    })
    assert.equal(create.statusCode, 201)
    const path = '/api/projects/' + create.json<{ id: string }>().id + '/runs'
    const paired = await owner.call('POST', '/api/runner/pair')
    assert.equal(paired.statusCode, 200)
    pairing = paired.json<{ token: string }>().token
    assert.ok(/^idkr_[a-f0-9]{64}$/.test(pairing))
    assert.deepEqual((await owner.options()).runner, { connected: false, paired: true })

    const directory = join(root, 'sample')
    await mkdir(directory)
    await writeFile(join(directory, 'README.md'), sharedNote)
    await writeFile(join(directory, 'notes.md'), privateNote)
    await writeFile(join(directory, '.env'), envNote)
    let authorized = false
    let hold = false
    let cancelled = false
    const model = httpServer(async (req, res) => {
      authorized = req.headers.authorization === 'Bearer ' + modelKey && req.url === '/v1/chat/completions'
      let raw = ''
      req.setEncoding('utf8')
      for await (const piece of req) raw += piece
      transmissions.push(raw)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (hold) {
        res.on('close', () => {
          cancelled = true
        })
        res.write(': hold\n\n')
        return
      }
      const content = JSON.stringify({
        title: '검토한 초안',
        summary: '요약',
        markdown: '선택한 파일의 내용만 포함합니다.',
      })
      const delta = {
        choices: [{ delta: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 13, completion_tokens: 5 },
      }
      res.end('data: ' + JSON.stringify(delta) + '\n\ndata: [DONE]\n\n')
    })
    const modelPort = await listen(model)
    cleanup.push(() => {
      model.close()
      model.closeAllConnections()
    })
    const bundle = process.env.IDK_TEST_RUNNER_DIR
    const proc = spawn(
      process.execPath,
      ['--import', 'tsx', bundle ? 'src/main.ts' : 'apps/runner/src/main.ts'],
      {
        cwd: bundle || fileURLToPath(new URL('../../', import.meta.url)),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH,
          HOME: root,
          IDK_LOCAL_ROOTS: directory,
          IDK_EXECUTION_DIR: join(root, 'runner-builds'),
          IDK_RUNNER_ALLOW: 'inspect,generate,source',
          IDK_RUNNER_NAME: 'temporary PC',
          IDK_RUNNER_TOKEN: pairing,
          IDK_SERVER: address,
          IDK_COMPATIBLE_API_KEY: modelKey,
          IDK_COMPATIBLE_BASE_URL: 'http://127.0.0.1:' + modelPort + '/v1',
          IDK_COMPATIBLE_MODELS: 'fixture',
        },
      },
    )
    let output = ''
    proc.stdout.on('data', (data) => {
      output += data
    })
    proc.stderr.on('data', (data) => {
      output += data
    })
    const closed = once(proc, 'close')
    cleanup.push(async () => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGTERM')
        const timer = setTimeout(() => proc.kill('SIGKILL'), 3000)
        try {
          await closed
        } finally {
          clearTimeout(timer)
        }
      }
      withoutCredentials(output)
      withoutCredentials(JSON.stringify(transmissions))
    })

    const opts = await waitFor('runner ready', async () => {
      const opts = await owner.options()
      if (opts.runner.connected) return opts
      return undefined
    })
    assert.equal(opts.runner.label, 'temporary PC')
    assert.equal(opts.release, RELEASE)
    assert.equal(opts.runner.release, RELEASE)
    assert.equal(opts.remote?.local, true)
    assert.equal(opts.server.local, false)
    assert.deepEqual(
      opts.providers.filter((p) => p.available).map((p) => [p.via, p.id, p.models]),
      [['runner', 'compatible', ['fixture']]],
    )
    const isolated = await other.options()
    assert.deepEqual(isolated.runner, { paired: false, connected: false })
    assert.ok(!isolated.providers.some((p) => p.via === 'runner'))

    const start = async (payload: Payload) => {
      const r = await owner.call('POST', path, { payload, idempotencyKey: payload.ticket })
      assert.ok([200, 202].includes(r.statusCode))
      return r.json<Job>().id
    }
    const finish = (id: string) =>
      waitFor('durable run ' + id, async () => {
        const r = await owner.call('GET', '/api/runs/' + id)
        assert.equal(r.statusCode, 200)
        const job = r.json<Job>()
        if (job.status !== 'queued' && job.status !== 'running') return job
        return undefined
      })
    const common = {
      version: 1 as const,
      via: 'runner' as const,
      explorationId: randomUUID(),
      limits: { timeoutSec: 30 },
    }
    const source = { kind: 'local' as const, ref: directory }
    const listing = await finish(await start({ ...common, ticket: randomUUID(), kind: 'inspect', source }))
    assert.equal(listing.status, 'succeeded', listing.error)
    const inspected = listing.result?.inspect
    assert.ok(inspected)
    assert.deepEqual([...inspected.paths].sort(), ['README.md', 'notes.md'])
    assert.ok(!JSON.stringify(listing).includes(sharedNote))
    const generation: Generation = {
      ...common,
      ticket: randomUUID(),
      kind: 'generate',
      route: { provider: 'compatible', model: 'fixture', via: 'runner' },
      role: 'planner',
      goal: '선택한 문서로 초안을 작성해 주세요.',
      change: '',
      action: 'new',
      format: 'document',
      strategy: 'single',
      angle: '초안',
      count: 1,
      pins: [],
      excluded: [],
      decisions: [],
      context: [],
      uploads: [],
      parents: [],
      urls: [],
      search: false,
      sourceConsent: true,
      projectFiles: { source, paths: ['README.md'], digest: inspected.digest },
    }
    const blocked = await finish(await start({ ...generation, ticket: randomUUID(), sourceConsent: false }))
    assert.equal(blocked.status, 'failed')
    assert.equal(transmissions.length, 0)

    const id = await start(generation)
    const job = await finish(id)
    assert.equal(job.status, 'succeeded', job.error)
    assert.equal(job.result?.artifact?.title, '검토한 초안')
    assert.deepEqual(job.result?.usage, { input: 13, output: 5 })
    assert.equal(job.result?.sourceDigest, inspected.digest)
    assert.equal(authorized, true)
    assert.equal(await start(generation), id)
    assert.equal(transmissions.length, 1)
    assert.ok(transmissions[0].includes(sharedNote))
    assert.equal((await other.call('GET', '/api/runs/' + id)).statusCode, 404)

    hold = true
    const current = await start({ ...generation, ticket: randomUUID() })
    await waitFor('second model request', async () => (transmissions.length === 2 ? true : undefined))
    assert.equal((await owner.call('POST', '/api/runs/' + current + '/cancel')).statusCode, 200)
    assert.equal((await finish(current)).status, 'cancelled')
    await waitFor('interrupted model transport', async () => (cancelled ? true : undefined))
    assert.equal(transmissions.length, 2)

    assert.equal((await owner.call('DELETE', '/api/runner/pair')).statusCode, 204)
    await waitFor('runner stopped after unpairing', async () =>
      proc.exitCode === null ? undefined : proc.exitCode,
    )
    assert.equal(proc.exitCode, 0)
    assert.deepEqual((await owner.options()).runner, { paired: false, connected: false })
    assert.equal((await finish(id)).result?.artifact?.title, '검토한 초안')
  },
)
