import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { startPostgres } from '../apps/server/test/cluster.ts'
import { serverConfig } from '../apps/server/src/config.ts'
import { createServer } from '../apps/server/src/app.ts'
import type { Job } from '../packages/contracts/src/index.ts'

// Use identical rows and HTTP serializers for both paths. No paid model or external database.
const cluster = await startPostgres()
const dir = await mkdtemp(join(tmpdir(), 'idk-measure-'))
const result: Array<{ name: string; before: number; after: number; unit: string }> = []
try {
  const cfg = await serverConfig({
    IDK_DATA_DIR: dir,
    IDK_WEB_DIR: resolve('apps/web/dist'),
    DATABASE_URL: cluster.databaseUrl,
  })
  const { app, services } = await createServer({
    config: cfg,
    startWorker: false,
    integration: {
      async register() {},
      async run() {
        throw Error('Unexpected request')
      },
    },
  })
  try {
    const headers = { host: 'localhost:4310', origin: cfg.origin, 'x-idk-request': '1', cookie: '' }
    const signed = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers,
      payload: { email: 'performance@example.test', password: 'local-only-measurement' },
    })
    assert.equal(signed.statusCode, 200)
    headers.cookie = 'idk_session=' + signed.cookies[0].value
    const user = signed.json().user.id
    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers,
        payload: { title: 'benchmark', state: { version: 1, rounds: [] } },
      })
    ).json()
    await services.sql.query(
      `INSERT INTO idk_runs
   (id,project_id,user_id,exploration_id,idempotency_key,payload,status,result,seconds_reserved,created_at)
   SELECT gen_random_uuid(),$1,$2,'round-'||(i/3),i::text,
     jsonb_build_object('kind','generate','via','runner','explorationId','round-'||(i/3),'ticket',i::text,'goal',repeat('x',8192)),
     'succeeded',jsonb_build_object('artifact',jsonb_build_object('title','sample '||i,'summary','idea',
      'files',jsonb_build_object('index.html',repeat('a',131072)), 'markdown',repeat('b',2048))),1,
     now()+i*interval '1 second'
   FROM generate_series(0,95) AS i`,
      [project.id, user],
    )
    const endpoint = '/api/projects/' + project.id + '/runs'
    async function open(sparse: boolean) {
      const start = performance.now()
      let bytes = 0,
        cursor = ''
      const rows: Job[] = []
      do {
        const res = await app.inject({
          method: 'GET',
          url:
            endpoint +
            '?view=' +
            (sparse ? 'index' : 'all') +
            '&limit=' +
            (sparse ? 100 : 50) +
            (cursor ? '&cursor=' + cursor : ''),
          headers,
        })
        assert.equal(res.statusCode, 200)
        bytes += res.rawPayload.length
        const data = res.json()
        rows.push(...data.runs)
        cursor = data.nextCursor
      } while (cursor)
      assert.equal(rows.length, 96)
      const current = rows.slice(0, 3)
      if (sparse) {
        for (const entry of current) {
          const full = await app.inject({ method: 'GET', headers, url: '/api/runs/' + entry.id })
          assert.equal(full.statusCode, 200)
          bytes += full.rawPayload.length
          entry.result = full.json().result
        }
      }
      for (const row of current) assert.equal(row.result?.artifact?.files['index.html'].length, 131072)
      return { bytes, ms: performance.now() - start, ids: current.map((j) => j.id) }
    }
    const old: Awaited<ReturnType<typeof open>>[] = [],
      next: typeof old = []
    for (let i = 0; i < 4; i++) {
      const set = i % 2 ? [true, false] : [false, true]
      for (const mode of set) {
        const measure = await open(mode)
        if (i) (mode ? next : old).push(measure)
      }
    }
    const median = (v: typeof old) => Math.round(v.map((x) => x.ms).sort((a, b) => a - b)[1] * 10) / 10
    assert.deepEqual(old[0].ids, next[0].ids)
    assert.ok(
      next[0].bytes * 10 < old[0].bytes,
      'Opening a project should only load the active three results',
    )
    result.push(
      { name: '실행 이력 96건 중 최근 3건 열기', before: old[0].bytes, after: next[0].bytes, unit: 'B' },
      { name: '이력 API 처리와 JSON 해석 중앙값', before: median(old), after: median(next), unit: 'ms' },
    )
    const html = (await app.inject({ method: 'GET', url: '/', headers })).body
    const resources = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1])
    assert.ok(resources.length >= 2, 'Build the website first')
    let raw = 0,
      br = 0
    for (const url of resources) {
      const original = await app.inject({
        method: 'GET',
        url,
        headers: { ...headers, 'accept-encoding': 'identity' },
      })
      assert.equal(original.statusCode, 200)
      raw += original.rawPayload.length
      for (const encoding of ['br', 'gzip']) {
        const encoded = await app.inject({
          method: 'GET',
          url,
          headers: { ...headers, 'accept-encoding': encoding },
        })
        if (original.rawPayload.length < 1600) {
          if (encoding === 'br') br += original.rawPayload.length
          continue
        }
        assert.equal(encoded.headers['content-encoding'], encoding)
        assert.match(String(encoded.headers.vary), /accept-encoding/i)
        assert.deepEqual(
          (encoding === 'br' ? brotliDecompressSync : gunzipSync)(encoded.rawPayload),
          original.rawPayload,
        )
        if (encoding === 'br') br += encoded.rawPayload.length
      }
    }
    result.push({ name: '첫 화면 JS·CSS 원본과 Brotli 응답', before: raw, after: br, unit: 'B' })
    assert.ok(br < raw * 0.55)
    if (process.env.IDK_BENCH_REPORT)
      await writeFile(process.env.IDK_BENCH_REPORT, JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result))
  } finally {
    await app.close()
  }
} finally {
  await cluster.close()
  await rm(dir, { recursive: true, force: true })
}
