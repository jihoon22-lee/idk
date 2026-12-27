import { copyWorkspace, studyArtifact } from './study-fixture.ts'
import { createServer as http } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startPostgres } from '../apps/server/test/cluster.ts'
import { serverConfig } from '../apps/server/src/config.ts'
import { createServer } from '../apps/server/src/app.ts'
import { makeIntegration } from '../apps/server/src/integration.ts'

const study = process.env.IDK_BROWSER_STUDY === '1'
const pg = await startPostgres()
const dir = await mkdtemp(join(tmpdir(), 'idk-app-'))
const root = join(dir, 'source')
await mkdir(root)
if (study) await copyWorkspace(root)
else
  await writeFile(
    join(root, 'index.html'),
    '<!doctype html><html lang="ko"><title>idk</title><h1>준비</h1></html>',
  )
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: dir,
  IDK_LOCAL_ROOTS: root,
  IDK_PORT: process.env.IDK_BROWSER_PORT ?? '4385',
  DATABASE_URL: pg.databaseUrl,
  IDK_DATA_DIR: dir,
  IDK_EXECUTION_DIR: join(dir, 'builds'),
  IDK_CHROMIUM_PATH: process.env.IDK_CHROMIUM_PATH,
  ...(study
    ? { IDK_DOCKER_MEMORY_MIB: '2048', IDK_EXECUTION_TIMEOUT_MS: '600000', IDK_EXECUTION_PARALLEL: '1' }
    : {}),
  IDK_ORIGIN: 'http://127.0.0.1:' + (process.env.IDK_BROWSER_PORT ?? '4385'),
}
// Only a loopback provider in this synthetic test server. Never inherit BYOK settings.
let count = 0,
  failedOnce = false
const model = http(async (req, res) => {
  let data = ''
  for await (const part of req) data += part
  const q = JSON.parse(data),
    prompt = JSON.stringify(q)
  const i = ++count
  if (prompt.includes('FAIL_ONCE') && prompt.includes('집중형') && !failedOnce) {
    failedOnce = true
    res.writeHead(429)
    res.end()
    return
  }
  if (
    prompt.includes('CHECK_SCREENSHOT') &&
    prompt.includes('새 탐색') &&
    !prompt.includes('data:image/png;base64,')
  ) {
    res.writeHead(400)
    res.end()
    return
  }
  if (prompt.includes('WAIT_ME')) {
    await new Promise<void>((done) => {
      const t = setTimeout(done, 15000)
      res.once('close', () => {
        clearTimeout(t)
        done()
      })
    })
  }
  const markers = ['집중형', '작업대', '직접 조작', '비용', '운영 부담']
  const key = markers.find((v) => prompt.includes(v)) ?? '테스트'
  const output = {
    title: '대안 ' + i,
    summary: key + ' 방향을 확인합니다.',
    markdown: '## 제안\n반복 테스트용 결과입니다.\n\n- 화면 비교\n- 직접 변경',
    files: /핵심 동작을 실제로|실제로 실행/.test(prompt)
      ? {
          'index.html':
            '<!doctype html><html lang="ko"><head><title>idk</title></head><body><h1 data-idk="headline">탐색 ' +
            i +
            '</h1><button onclick="this.textContent=123">눌러보기</button><script>window.parent.postMessage({type:"unrelated"},"*")</script></body></html>',
        }
      : {},
    checks: [{ selector: 'h1' }],
    parts: [
      { label: '표현', value: '핵심부터 ' + i },
      { label: '동작', value: '순서대로 진행 ' + i },
    ],
    table: {
      columns: ['기준', '속도', '품질'],
      rows: [
        ['왼쪽', '2', '3'],
        ['오른쪽', '4', '2'],
      ],
      weights: [1, 2],
    },
    assumption: '구체적인 검토 기준을 선택해 보세요.',
  }
  if (prompt.includes('WAIT_FOR_FIVE') && i % 2 === 1) {
    await new Promise((done) => setTimeout(done, 1200))
  }
  let text = JSON.stringify(output)
  if (prompt.includes(' · 탐색 방향 추천'))
    text = JSON.stringify({
      ...output,
      title: '탐색 추천',
      files: {},
      proposal: { format: 'document', strategy: 'varied', angles: ['담백한 버전', '위트 있는 버전'] },
    })
  if (study) {
    try {
      const content = q.messages.at(-1).content
      const question =
        typeof content === 'string' ? content : content.find((c: { type: string }) => c.type === 'text').text
      text = JSON.stringify(studyArtifact(question, prompt.includes('data:image/png;base64,')))
    } catch (err) {
      console.error(err instanceof Error ? err.message : 'Invalid test case')
      res.writeHead(422)
      res.end()
      return
    }
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.end(
    'data: ' +
      JSON.stringify({
        choices: [{ delta: { content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 151, completion_tokens: 72 },
      }) +
      '\n\ndata: [DONE]\n\n',
  )
})
model.listen(0, '127.0.0.1')
await once(model, 'listening')
const addr = model.address()
if (!addr || typeof addr === 'string') throw Error()
env.IDK_COMPATIBLE_BASE_URL = 'http://127.0.0.1:' + addr.port + '/v1'
env.IDK_COMPATIBLE_MODELS = 'test-model,second'
env.IDK_COMPATIBLE_PRICING = JSON.stringify({ 'test-model': { input: 2, output: 8 } })
const integration = makeIntegration(env)
const { app } = await createServer({
  config: await serverConfig(env),
  integration: {
    ...integration,
    async register(server, services) {
      await integration.register(server, services)
      server.get('/api/test/scope', async (req) => {
        await services.requireUser(req)
        return { root }
      })
    },
  },
}).catch(async (e) => {
  model.close()
  await pg.close()
  await rm(dir, { recursive: true })
  throw e
})
let stopped = false
async function cleanup() {
  if (stopped) return
  stopped = true
  try {
    await app.close()
  } finally {
    model.closeAllConnections()
    model.close()
    await pg.close()
    await rm(dir, { recursive: true })
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => void cleanup())
try {
  await app.listen({ port: Number(env.IDK_PORT), host: '127.0.0.1' })
  console.log('Browser fixtures ready at ' + env.IDK_ORIGIN + ' with isolated sources at ' + root)
} catch (e) {
  await cleanup()
  throw e
}
