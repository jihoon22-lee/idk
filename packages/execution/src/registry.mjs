// Executed only inside a disposable network-less container. During preparation
// npm gets package data by making GETs to this loopback relay. No project code
// is mounted or running. Only npm registry responses cross the stdin pipe.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'

const pending = new Map()
let seq = 0
const proxy = createServer((request, response) => {
  if (request.method !== 'GET') {
    response.writeHead(405).end()
    return
  }
  const id = ++seq
  pending.set(id, response)
  process.stdout.write(JSON.stringify({ id, path: request.url }) + '\n')
})
await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve(undefined)))
const addr = proxy.address()
if (!addr || typeof addr === 'string') throw new Error('Failed to bind registry proxy')
const registry = 'http://127.0.0.1:' + addr.port
const replies = createInterface({ input: process.stdin, crlfDelay: Infinity })
replies.on('line', (line) => {
  const { id, status, type, data } = JSON.parse(line)
  const res = pending.get(id)
  if (!res) return
  pending.delete(id)
  let payload = Buffer.from(data, 'base64')
  // pnpm follows the dist.tarball URLs in metadata verbatim. Keep them on
  // this loopback transport. Never alter archive bytes or integrity checks.
  if (status === 200 && type === 'application/json') {
    const metadata = JSON.parse(payload.toString('utf8'))
    for (const value of Object.values(metadata.versions ?? {})) {
      if (
        typeof value?.dist?.tarball === 'string' &&
        value.dist.tarball.startsWith('https://registry.npmjs.org/')
      ) {
        value.dist.tarball = registry + value.dist.tarball.slice('https://registry.npmjs.org'.length)
      }
    }
    payload = Buffer.from(JSON.stringify(metadata))
  }
  res.writeHead(status, { 'content-type': type })
  res.end(payload)
})
for (const [name, ...args] of /** @type {string[][]} */ (JSON.parse(process.argv[1]))) {
  const code = await new Promise((resolve) => {
    const child = spawn(
      name,
      args.map((/** @type {string} */ value) => value.replace('<registry>', registry)),
      { stdio: ['ignore', 2, 2] },
    )
    child.on('error', () => resolve(1))
    child.on('exit', (code) => resolve(code ?? 1))
  })
  if (code !== 0) process.exit(code)
}
process.exit(0)
