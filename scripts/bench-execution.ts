import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RegistryCache } from '../packages/execution/src/cache.ts'

const MAX_SET_P95_MS = 25
const TOTAL_FILES = 1000

const dir = await mkdtemp(join(tmpdir(), 'idk-bench-exec-'))
try {
  // Large capacity so we measure steady-state O(1) tracked writes across 1,000 files
  const cache = new RegistryCache(dir, 32 * 1024 * 1024, 60_000)
  const gzipHeader = Buffer.from([0x1f, 0x8b, 0x08, 0x00])
  const payload = Buffer.concat([gzipHeader, Buffer.alloc(1024, 0x5a)])
  const sri = 'sha512-' + createHash('sha512').update(payload).digest('base64')

  const timings: number[] = []
  for (let i = 0; i < TOTAL_FILES; i++) {
    const key = `/@idk/pkg-${i}/-/pkg-${i}-1.0.0.tgz`
    const t0 = performance.now()
    await cache.set(key, { status: 200, type: 'application/octet-stream', body: payload })
    timings.push(performance.now() - t0)
  }

  timings.sort((a, b) => a - b)
  const p50 = Math.round(timings[Math.floor(timings.length * 0.5)]! * 100) / 100
  const p95 = Math.round(timings[Math.floor(timings.length * 0.95)]! * 100) / 100

  assert.ok(
    p95 <= MAX_SET_P95_MS,
    `RegistryCache 1000-file set() p95 (${p95}ms) exceeded ${MAX_SET_P95_MS}ms budget`,
  )

  // Verify SRI hit and tampered rejection
  const sampleKey = '/@idk/pkg-500/-/pkg-500-1.0.0.tgz'
  const hit = await cache.get(sampleKey, sri)
  assert.ok(hit && hit.body.equals(payload))
  const tampered = await cache.get(sampleKey, 'sha512-tampered==')
  assert.equal(tampered, undefined)

  console.log(
    JSON.stringify({
      files: TOTAL_FILES,
      setP50Ms: p50,
      setP95Ms: p95,
      setP95BudgetMs: MAX_SET_P95_MS,
      sriVerified: true,
    }),
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}
