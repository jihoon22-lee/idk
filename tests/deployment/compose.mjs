import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

import { createServer } from 'node:net'
import { chromium } from '@playwright/test'

// Each invocation owns a new stack. Avoid using a checkout's personal .env or Compose project.
const base = await mkdtemp(join(tmpdir(), 'idk-stack-'))
const override = join(base, 'fixture.yaml')
const projectName = 'idk-check-' + randomUUID().slice(0, 12)
const env = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR }
const sock = createServer()
sock.listen(0, '127.0.0.1')
await once(sock, 'listening')
const bound = sock.address()
if (!bound || typeof bound === 'string') throw new Error('Failed to bind ephemeral port')
const port = String(bound.port)
const addr = 'http://127.0.0.1:' + port
/** @param {string[]} args */
const compose = (...args) =>
  execFileSync(
    'docker',
    ['compose', '--env-file', '/dev/null', '-f', 'compose.yaml', '-f', override, '-p', projectName, ...args],
    {
      env: { ...env, IDK_HTTP_PORT: port },
      timeout: 720000,
      maxBuffer: 12 * 1024 * 1024,
    },
  )
let starting = false
test.before(async () => {
  await writeFile(override, 'services:\n  idk:\n    env_file: !reset []\n')
  sock.close()
  await once(sock, 'close')
  starting = true
  compose('up', '-d', '--build', '--wait', '--wait-timeout', '180')
})
test.after(async () => {
  if (sock.listening) sock.close()
  try {
    if (starting) {
      compose('down', '--volumes', '--timeout', '50')
      const tag = projectName + '-idk:latest'
      const found = execFileSync('docker', ['image', 'ls', '-q', tag], { env, encoding: 'utf8' }).trim()
      if (found) execFileSync('docker', ['image', 'rm', tag], { env })
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

let cookie = ''
/**
 * @param {string} path
 * @param {{ method?: string; data?: unknown; status?: number; binary?: boolean }} [options]
 * @returns {Promise<any>}
 */
const call = async (path, options = {}) => {
  const method = options.method ?? 'GET'
  const data = options.data
  const multipart = data instanceof FormData
  const r = await fetch(addr + path, {
    method,
    headers: {
      origin: addr,
      'x-idk-request': '1',
      cookie,
      ...(data && !multipart ? { 'content-type': 'application/json' } : {}),
    },
    body: multipart ? data : data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(30000),
  })
  if (r.headers.getSetCookie()[0]) cookie = r.headers.getSetCookie()[0].split(';')[0]
  if (r.status !== (options.status ?? 200)) throw new Error(method + ' ' + path + ' · ' + r.status)
  if (options.binary) return Buffer.from(await r.arrayBuffer())
  return r.status === 204
    ? undefined
    : (r.headers.get('content-type') ?? '').includes('json')
      ? r.json()
      : r.text()
}
/**
 * @template T
 * @param {() => Promise<T | undefined | false | null>} fn
 * @param {number} [seconds]
 * @returns {Promise<T>}
 */
const eventually = async (fn, seconds = 70) => {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    const r = await fn()
    if (r) return r
    await wait(750)
  }
  throw new Error('wait timed out')
}
test('isolated self-host application and storage', { timeout: 420000 }, async (t) => {
  const user = { email: randomUUID() + '@example.test', password: randomUUID() }
  /** @type {{ id: string; revision: number; state: unknown }} */
  let project
  /** @type {{ id: string }} */
  let upload
  await t.test('production homepage, Vite bundle, API readiness and private registration', async () => {
    const version = JSON.parse(await readFile('package.json', 'utf8')).version
    assert.deepEqual(await call('/api/health'), { ok: true, release: version, protocol: 1 })
    assert.match(await call('/appearance.js'), /idk\.appearance/)
    const html = await call('/')
    const path = html.match(/src="(\/assets\/[^" ]+\.js)"/)?.[1]
    assert.ok(path)
    assert.ok((await call(path)).length > 5000)
    assert.match(await call('/licenses.txt'), /react/i)
    const frame = await fetch(addr + '/api/preview-shell')
    assert.match(frame.headers.get('content-security-policy') ?? '', /form-action 'none'/)
    assert.match(frame.headers.get('content-security-policy') ?? '', /connect-src 'none'/)
    await frame.body?.cancel()
    const session = await call('/api/session')
    assert.equal(session.mode, 'self')
    assert.equal(session.canRegister, true)
    assert.equal(session.user, null)
    const owner = await call('/api/auth/register', { method: 'POST', data: user })
    assert.equal(owner.user.email, user.email)
    assert.equal(owner.canRegister, false)
    const options = await call('/api/options')
    assert.equal(options.release, version)
    assert.equal((await call('/api/usage')).active, 0)
    assert.equal(options.server.local, false)
    assert.equal(options.server.cloud, false)
    assert.equal(options.runner.connected, false)
  })
  if (!cookie) throw new Error('Incomplete setup')
  await t.test('project update, upload and server-side revision conflict', async () => {
    const p = await call('/api/projects', {
      method: 'POST',
      data: { title: 'Test', state: { version: 1, rounds: [] } },
      status: 201,
    })
    project = await call('/api/projects/' + p.id, {
      method: 'PUT',
      data: { title: 'Test next', state: p.state, revision: p.revision },
    })
    assert.equal(project.revision, 2)
    const conflict = await call('/api/projects/' + p.id, {
      method: 'PUT',
      data: { title: 'Attempt', state: p.state, revision: p.revision },
      status: 409,
    })
    assert.equal(conflict.code, 'REVISION_CONFLICT')
    const f = new FormData()
    f.append('file', new Blob(['synthetic idk upload'], { type: 'text/plain' }), 'notes.txt')
    upload = await call('/api/uploads', { method: 'POST', data: f, status: 201 })
    assert.equal(
      (await call('/api/uploads/' + upload.id, { binary: true })).toString(),
      'synthetic idk upload',
    )
  })
  await t.test(
    'token-paired local runner inspects approved fixture, builds a static copy and exports ZIP',
    async () => {
      const temp = await mkdtemp(join(tmpdir(), 'idk-compose-'))
      const root = join(temp, 'project')
      await mkdir(root, { recursive: true })
      const html =
        '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><button>Tested</button></body></html>'
      await writeFile(join(root, 'index.html'), html)
      const { token } = await call('/api/runner/pair', { method: 'POST' })
      const child = spawn(process.execPath, ['--import', 'tsx', 'apps/runner/src/main.ts'], {
        cwd: process.cwd(),
        stdio: 'ignore',
        env: {
          PATH: process.env.PATH,
          IDK_CHROMIUM_PATH: process.env.IDK_CHROMIUM_PATH,
          HOME: temp,
          IDK_RUNNER_NAME: 'compose-test',
          IDK_SERVER: addr,
          IDK_RUNNER_TOKEN: token,
          IDK_LOCAL_ROOTS: root,
          IDK_DATA_DIR: join(temp, 'runner'),
          IDK_RUNNER_ALLOW: 'inspect,build,source,archive',
        },
      })
      try {
        await eventually(async () => {
          if (child.exitCode !== null) throw new Error('Runner exited before connecting')
          return (await call('/api/options')).runner.connected
        })
        /** @param {Record<string, unknown>} extra */
        const submit = async (extra) => {
          const ticket = randomUUID()
          const data = {
            payload: {
              version: 1,
              via: 'runner',
              ticket,
              explorationId: 'test',
              limits: { timeoutSec: 120 },
              ...extra,
            },
            idempotencyKey: ticket,
          }
          const { id } = await call('/api/projects/' + project.id + '/runs', {
            method: 'POST',
            data,
            status: 202,
          })
          return eventually(async () => {
            const job = await call('/api/runs/' + id)
            if (['running', 'queued'].includes(job.status)) return
            if (job.status !== 'succeeded')
              throw new Error(job.status + ' ' + job.error + ' ' + JSON.stringify(job.result?.build?.checks))
            return job
          }, 150)
        }
        const source = { kind: 'local', ref: root }
        const i = await submit({ kind: 'inspect', source })
        assert.deepEqual(i.result.inspect.paths, ['index.html'])
        const b = await submit({
          kind: 'build',
          source,
          sourceDigest: i.result.inspect.digest,
          files: { 'index.html': html.replace('Tested', 'Generated') },
          location: 'local',
          cloudConsent: false,
        })
        assert.ok(
          b.result.build.checks.some(
            (/** @type {{ name: string; status: string }} */ c) =>
              c.name === 'preview' && c.status === 'passed',
          ),
        )
        assert.ok(b.result.build.preview.includes('Generated'))
        const archive = await call('/api/runs/' + b.id + '/archive', { binary: true })
        assert.equal(archive.subarray(0, 2).toString(), 'PK')
        const events = await call('/api/runs/' + b.id + '/events')
        assert.ok(events.startsWith('data: '))
        assert.equal(JSON.parse(events.slice(6)).status, 'succeeded')
      } finally {
        await call('/api/runner/pair', { method: 'DELETE', status: 204 }).catch(() => {})
        if (child.exitCode === null && child.signalCode === null) {
          const done = once(child, 'close')
          child.kill('SIGTERM')
          const timer = setTimeout(() => child.kill('SIGKILL'), 10000)
          try {
            await done
          } finally {
            clearTimeout(timer)
          }
        }
        await rm(temp, { recursive: true })
      }
    },
  )
  await t.test(
    'restart retains session, project, file, execution history and rejects duplicate registration',
    async () => {
      compose('restart', 'idk')
      await eventually(async () => {
        try {
          return (await call('/api/health')).ok
        } catch {
          return false
        }
      })
      assert.equal((await call('/api/session')).user?.email, user.email)
      assert.equal((await call('/api/projects/' + project.id)).revision, 2)
      assert.equal(
        (await call('/api/uploads/' + upload.id, { binary: true })).toString(),
        'synthetic idk upload',
      )
      assert.equal((await call('/api/projects/' + project.id + '/runs')).runs.length, 2)
      await call('/api/auth/logout', { method: 'POST', status: 204 })
      assert.equal((await call('/api/session')).user, null)
      assert.equal((await call('/api/auth/login', { method: 'POST', data: user })).user.email, user.email)
      const denied = await call('/api/auth/register', {
        method: 'POST',
        data: { ...user, email: randomUUID() + '@example.test' },
        status: 403,
      })
      assert.equal(denied.code, 'REGISTRATION_CLOSED')
    },
  )
})

test('isolated compose production browser', { timeout: 180000 }, async (t) => {
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    executablePath: process.env.IDK_CHROMIUM_PATH,
    args: [
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-quic',
    ],
  })
  try {
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await t.test('guest example opens and isolated prototype loads · ' + width, async () => {
        const context = await browser.newContext({
          viewport: { width, height },
          serviceWorkers: 'block',
          acceptDownloads: false,
        })
        const page = await context.newPage()
        /** @type {string[]} */
        const issues = []
        try {
          await context.route('**/*', (route) =>
            route
              .request()
              .url()
              .startsWith(addr + '/')
              ? route.continue()
              : route.abort(),
          )
          page.on('pageerror', (e) => issues.push(e.message))
          page.on('console', (msg) => {
            if (msg.type() === 'error' && /content security policy/i.test(msg.text()))
              issues.push(msg.text().slice(0, 160))
          })
          page.setDefaultTimeout(60000)
          await page.goto(addr)
          await page.locator('.example-card').first().waitFor()
          await page.locator('.example-card').first().click()
          const view = page
            .frameLocator('iframe[title="결과 미리보기"]')
            .first()
            .frameLocator('iframe')
            .first()
          await view.locator('body').filter({ hasText: /.{4}/ }).first().waitFor()
          const body = (await view.locator('body').first().innerText()).trim()
          assert.ok(body.length > 3, 'expected loaded sample')
          assert.equal(
            await page.locator('iframe[title="결과 미리보기"]').first().getAttribute('sandbox'),
            'allow-scripts allow-forms',
          )
          assert.deepEqual(issues, [])
        } finally {
          if (issues.length) console.log(issues.slice(0, 3))
          await context.close()
        }
      })
    }
  } finally {
    await browser.close()
  }
})
