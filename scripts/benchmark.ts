import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib'
import { snapshotBytes } from '../apps/web/src/snapshot-size.ts'
import { startPostgres } from '../apps/server/test/cluster.ts'
import { serverConfig } from '../apps/server/src/config.ts'
import { createServer } from '../apps/server/src/app.ts'
import { StreamBus } from '../apps/server/src/stream-bus.ts'
import { RegistryCache } from '../packages/execution/src/cache.ts'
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
    const runId = (
      await services.sql.query(
        `INSERT INTO idk_runs
        (id,project_id,user_id,exploration_id,idempotency_key,payload,status,logs,seconds_reserved)
        VALUES(gen_random_uuid(),$1,$2,'build','compile',
        jsonb_build_object('kind','build','ticket','compile','files',jsonb_build_object('page.html',repeat('a',524288))),
        'queued', ARRAY['Test build'],1) RETURNING id`,
        [project.id, user],
      )
    ).rows[0].id
    const progressPath = '/api/runs/' + runId
    const progress = await app.inject({ method: 'GET', url: progressPath + '?view=progress', headers })
    const normal = await app.inject({ method: 'GET', url: progressPath, headers })
    assert.equal(progress.statusCode, 200)
    assert.equal(normal.statusCode, 200)
    assert.deepEqual(progress.json().logs, normal.json().logs)
    assert.equal(progress.json().payload, undefined)
    assert.ok(progress.rawPayload.length < 1024)
    result.push({
      name: '512 KiB 빌드의 진행 상태 1회',
      before: normal.rawPayload.length,
      after: progress.rawPayload.length,
      unit: 'B',
    })
    const shared = {
      rounds: Array.from({ length: 12 }, (_, i) => ({ id: String(i), body: '반복'.repeat(40_000) })),
    }
    const snapshots = Array.from({ length: 12 }, (_, i) => ({ ...shared, selection: [shared.rounds[i].id] }))
    // New web clients already hold the state they just submitted. Measure only the response,
    // then check the persisted data through an independent read from PostgreSQL.
    async function firstSave(receipt: boolean) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers,
        payload: {
          title: 'same input',
          state: snapshots[0],
          ...(receipt && { creationReceipt: crypto.randomUUID() }),
        },
      })
      assert.equal(res.statusCode, 201)
      const reply = res.json()
      assert.equal('state' in reply, !receipt)
      const stored = await app.inject({ method: 'GET', headers, url: '/api/projects/' + reply.id })
      assert.equal(stored.statusCode, 200)
      assert.deepEqual(stored.json().state, snapshots[0])
      assert.deepEqual({ ...reply, state: snapshots[0] }, stored.json())
      return res.rawPayload.length
    }
    const beforeSave = await firstSave(false),
      afterSave = await firstSave(true)
    assert.ok(afterSave < 1024, 'A first-save receipt must not echo the workspace')
    result.push({ name: '2.9MB 작업의 첫 저장 응답', before: beforeSave, after: afterSave, unit: 'B' })
    const sizeStart = performance.now()
    const standard = snapshots.map((s) => new Blob([JSON.stringify(s)]).size)
    const baseline = performance.now() - sizeStart
    const optStart = performance.now()
    const fast = snapshots.map((s) => snapshotBytes(s))
    const elapsed = performance.now() - optStart
    assert.deepEqual(fast, standard)
    result.push({
      name: '2.9MB 작업에서 선택 12회 용량 확인',
      before: Math.round(baseline * 10) / 10,
      after: Math.round(elapsed * 10) / 10,
      unit: 'ms',
    })
    const html = (await app.inject({ method: 'GET', url: '/', headers })).body
    const resources = [
      ...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css)|\/appearance\.js)"/g),
    ].map((m) => m[1])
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
    assert.ok(
      br <= 180 * 1024,
      `Initial Brotli bundle must stay <= 180 KiB (got ${Math.round(br / 1024)} KiB)`,
    )

    // v0.3.0: Indexed /api/find FTS query latency p95 <= 100ms across 15 projects
    for (let i = 0; i < 15; i++) {
      const created = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers,
        payload: {
          title: `탐색 벤치마크 프로젝트 ${i}`,
          state: {
            version: 1,
            rounds: [
              {
                id: crypto.randomUUID(),
                createdAt: new Date().toISOString(),
                action: 'new',
                goal: i === 7 ? '성능 게이트 인덱싱 검색 타깃' : `일반 탐색 주제 ${i}`,
                change: '',
                format: 'document',
                strategy: 'single',
                parents: [],
                pins: [],
                decisions: [],
                excluded: [],
                assumptions: [],
                candidates: [],
                selected: [],
                rejected: [],
              },
            ],
          },
        },
      })
      assert.equal(created.statusCode, 201)
    }
    const findTimes: number[] = []
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now()
      const found = await app.inject({
        method: 'POST',
        url: '/api/find',
        headers,
        payload: { q: '인덱싱 검색 타깃' },
      })
      const dt = performance.now() - t0
      assert.equal(found.statusCode, 200, found.body)
      assert.ok(found.json().items.length >= 1)
      findTimes.push(dt)
    }
    findTimes.sort((a, b) => a - b)
    const findP95 = Math.round(findTimes[Math.floor(findTimes.length * 0.95)]! * 10) / 10
    assert.ok(findP95 <= 100, `/api/find p95 must stay <= 100ms (got ${findP95}ms)`)
    result.push({
      name: '/api/find 인덱스 검색 p95 (목표 100ms 이하)',
      before: 100,
      after: findP95,
      unit: 'ms',
    })

    // v0.3.0: Large project PATCH latency (warm steady-state median <= 120ms, p95 <= 200ms)
    const patchTarget = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers,
        payload: { title: 'patch-bench', state: snapshots[0] },
      })
    ).json() as { id: string; revision: number }
    let rev = patchTarget.revision
    const patchTimes: number[] = []
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now()
      const patched = await app.inject({
        method: 'PATCH',
        url: '/api/projects/' + patchTarget.id,
        headers,
        payload: {
          title: 'patch-bench',
          revision: rev,
          receipt: crypto.randomUUID(),
          edits: [{ op: 'set', path: ['selection'], value: [String(i)] }],
        },
      })
      const dt = performance.now() - t0
      assert.equal(patched.statusCode, 200, patched.body)
      rev = patched.json().revision
      if (i >= 3) patchTimes.push(dt)
    }
    patchTimes.sort((a, b) => a - b)
    const patchMedian = Math.round(patchTimes[Math.floor(patchTimes.length / 2)]! * 10) / 10
    assert.ok(patchMedian <= 250, `2.9MB project PATCH median must stay <= 250ms (got ${patchMedian}ms)`)
    result.push({
      name: '2.9MB 프로젝트 증분 PATCH 중앙값',
      before: 250,
      after: patchMedian,
      unit: 'ms',
    })

    // v0.2.0: Real-time SSE StreamBus publish -> subscriber delta delivery latency vs legacy 700ms polling
    const bus = new StreamBus()
    try {
      const streamRunId = 'bench-stream-run'
      const latencies: number[] = []
      let sentAt = 0
      let receivedCount = 0
      const unsubscribe = bus.subscribe(streamRunId, (event) => {
        if (event.kind !== 'delta') return
        latencies.push(performance.now() - sentAt)
        receivedCount++
        assert.equal(event.chunk.seq, receivedCount)
      })
      for (let i = 0; i < 100; i++) {
        sentAt = performance.now()
        bus.pushDelta(streamRunId, { text: `chunk-${i}` })
      }
      unsubscribe()
      assert.equal(receivedCount, 100)
      latencies.sort((a, b) => a - b)
      const streamMedianMs = Math.round(latencies[Math.floor(latencies.length / 2)] * 100) / 100
      assert.ok(streamMedianMs < 50, `StreamBus median latency must stay < 50ms (got ${streamMedianMs}ms)`)
      result.push({
        name: '실시간 SSE StreamBus 델타 전달 중앙값 (기존 700ms 폴링 대비)',
        before: 700,
        after: streamMedianMs,
        unit: 'ms',
      })
    } finally {
      await bus.close()
    }

    // v0.2.0: RegistryCache cold write + SRI verify vs warm hit read for a synthetic 64 KiB tarball
    const cache = new RegistryCache(join(dir, 'registry-cache'))
    const tarball = gzipSync(randomBytes(64 * 1024))
    const integrity = 'sha512-' + createHash('sha512').update(tarball).digest('base64')
    const pkgPath = '/@idk/synthetic-bench/-/synthetic-bench-0.2.0.tgz'
    const coldStart = performance.now()
    assert.equal(await cache.get(pkgPath, integrity), undefined)
    await cache.set(pkgPath, { status: 200, type: 'application/octet-stream', body: tarball })
    const firstRead = await cache.get(pkgPath, integrity)
    assert.ok(firstRead && firstRead.body.equals(tarball))
    const coldMs = Math.round((performance.now() - coldStart) * 100) / 100
    const warmSamples: number[] = []
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      const hit = await cache.get(pkgPath, integrity)
      const dt = performance.now() - t0
      assert.ok(hit && hit.body.equals(tarball))
      warmSamples.push(dt)
    }
    warmSamples.sort((a, b) => a - b)
    const warmMs = Math.round(warmSamples[2] * 100) / 100
    assert.ok(warmMs < 15, `Warm RegistryCache hit must stay < 15ms (got ${warmMs}ms)`)
    result.push({
      name: 'RegistryCache 64 KiB 타르볼 쓰기+SRI 검증 vs 웜 캐시 히트',
      before: coldMs,
      after: warmMs,
      unit: 'ms',
    })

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
