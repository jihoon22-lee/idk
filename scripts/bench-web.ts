import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib'

const WEB_DIST = resolve('apps/web/dist')
const MAX_INITIAL_BROTLI_BYTES = 180 * 1024

const html = await readFile(join(WEB_DIST, 'index.html'), 'utf8')
const resources = [
  ...new Set(
    [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css)|\/appearance\.js)"/g)].map((m) => m[1]!),
  ),
]
assert.ok(resources.length >= 2, 'Build @idk/web before running bench-web.ts')

let rawTotal = 0
let brotliTotal = 0
const files: Array<{ path: string; raw: number; brotli: number }> = []

for (const resPath of resources) {
  const full = join(WEB_DIST, resPath.replace(/^\//, ''))
  const raw = await readFile(full)
  rawTotal += raw.length

  let brBytes: number
  try {
    const preBr = await readFile(full + '.br')
    brBytes = preBr.length
  } catch {
    brBytes =
      raw.length < 1600
        ? raw.length
        : brotliCompressSync(raw, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
          }).length
  }
  brotliTotal += brBytes
  files.push({ path: resPath, raw: raw.length, brotli: brBytes })

  if (resPath.endsWith('.js')) {
    const text = raw.toString('utf8')
    const hasZod =
      /\bZodError\b/.test(text) ||
      (text.includes('invalid_type') && text.includes('too_small') && text.includes('safeParse'))
    assert.equal(hasZod, false, `Initial entry chunk ${resPath} must not bundle Zod`)
  }
}

assert.ok(
  brotliTotal <= MAX_INITIAL_BROTLI_BYTES,
  `Initial JS+CSS Brotli bundle (${(brotliTotal / 1024).toFixed(1)} KiB) exceeded ${MAX_INITIAL_BROTLI_BYTES / 1024} KiB budget`,
)

const report = {
  budgetBytes: MAX_INITIAL_BROTLI_BYTES,
  rawBytes: rawTotal,
  brotliBytes: brotliTotal,
  brotliKiB: Math.round((brotliTotal / 1024) * 10) / 10,
  zodInEntry: false,
  files,
}
console.log(JSON.stringify(report))
