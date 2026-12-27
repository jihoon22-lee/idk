// Local HTTPS termination for exercising the public frontend. Never uses production settings.
import { request } from 'node:http'
import { createServer as https } from 'node:https'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startPostgres } from '../apps/server/test/cluster.ts'
import { serverConfig } from '../apps/server/src/config.ts'
import { createServer } from '../apps/server/src/app.ts'
import { makeIntegration } from '../apps/server/src/integration.ts'

const port = Number(process.env.IDK_BROWSER_PORT ?? 4385)
const origin = 'https://127.0.0.1:' + port
const dir = await mkdtemp(join(tmpdir(), 'idk-public-'))
const pg = await startPostgres()
const steps: (() => unknown)[] = [() => rm(dir, { recursive: true }), () => pg.close()]
let closed = false
async function cleanup() {
  if (closed) return
  closed = true
  for (const stop of steps.reverse()) await stop()
}
try {
  const tls = join(dir, 'cert.pem'),
    key = join(dir, 'key.pem')
  await promisify(execFile)('openssl', [
    'req',
    '-x509',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    key,
    '-out',
    tls,
    '-days',
    '1',
  ])
  const env = {
    IDK_MODE: 'public',
    IDK_ORIGIN: origin,
    IDK_SECRET: randomBytes(32).toString('base64url'),
    DATABASE_URL: pg.databaseUrl,
    IDK_DATA_DIR: dir,
    IDK_EXECUTION_DIR: join(dir, 'execution'),
    IDK_OPENROUTER_MODELS: 'fixture',
    OPENROUTER_API_KEY: 'fake-operator-key',
    IDK_COMPATIBLE_BASE_URL: 'http://127.0.0.1:1',
    IDK_COMPATIBLE_MODELS: 'fake-operator-model',
  }
  const { app } = await createServer({
    config: await serverConfig(env),
    integration: makeIntegration(env),
    exchangeOpenRouter: async ({ code, state, expectedState }) => {
      if (code !== 'idk-test-grant' || state !== expectedState) throw Error('Invalid test grant')
      return 'synthetic-user-key'
    },
  })
  steps.push(() => app.close())
  await app.listen({ host: '127.0.0.1', port: 0 })
  const local = app.server.address()
  if (!local || typeof local === 'string') throw Error('Expected local server')
  const listener = https({ cert: await readFile(tls), key: await readFile(key) }, (req, res) => {
    const forward = request(
      { hostname: '127.0.0.1', port: local.port, method: req.method, headers: req.headers, path: req.url },
      (upstream) => {
        res.writeHead(upstream.statusCode ?? 502, upstream.headers)
        upstream.pipe(res)
      },
    )
    forward.on('error', () => {
      res.statusCode = 502
      res.end()
    })
    res.once('close', () => forward.destroy())
    req.pipe(forward)
  })
  listener.listen(port, '127.0.0.1')
  await once(listener, 'listening')
  steps.push(() => {
    listener.close()
    listener.closeAllConnections()
  })
  process.once('SIGINT', () => void cleanup())
  process.once('SIGTERM', () => void cleanup())
  console.log('Public browser fixture ready at ' + origin)
} catch (e) {
  await cleanup()
  throw e
}
