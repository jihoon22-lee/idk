import { WebSocket } from 'ws'
import { hostname } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import {
  RELEASE,
  VERSION,
  isGenerationPayload,
  jobSchema,
  redactSensitive,
  type RunInput,
  type StreamDelta,
} from '@idk/contracts'
import { createRuntime } from '@idk/engine/node'
import { runMergirafMerge } from './ast-sidecar.ts'
import { listMcpResources, parseMcpSourcesEnv, readMcpResources } from './mcp-client.ts'
import { z } from 'zod'

function endpoint(address: string) {
  const base = URL.parse(address)
  if (
    !base ||
    !['https:', 'http:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.hash ||
    base.search ||
    (base.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  )
    throw new Error('원격 서버에는 비밀번호나 쿼리 없이 HTTPS 주소를 지정해 주세요.')
  const url = new URL('/api/runner/socket', base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url
}

const token = process.env.IDK_RUNNER_TOKEN
if (!token || !/^idkr_[a-f0-9]{64}$/.test(token))
  throw new Error('설정에서 개인 실행기를 등록하고 IDK_RUNNER_TOKEN을 지정해 주세요.')
const url = endpoint(process.env.IDK_SERVER || 'http://127.0.0.1:4310')
// Only the socket needs the pairing credential. Keep it out of child environments.
delete process.env.IDK_RUNNER_TOKEN
const runtime = createRuntime(process.env, 'paired')
const mcpSources = parseMcpSourcesEnv(process.env.IDK_MCP_SOURCES)
const allowed = new Set(
  (process.env.IDK_RUNNER_ALLOW ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean),
)
type Active = {
  controller: AbortController
  ws: WebSocket
  ticket?: string
  kind?: RunInput['payload']['kind']
  started?: boolean
  shuttingDown?: boolean
  done?: Promise<void>
  cancelNotified?: boolean
}
const jobs = new Map<string, Active>()
// A socket reconnect must never replay the preceding run. The server persists idempotency
// keys and handles restart recovery. The client retains only an in-memory transport window.
const recentDispatches = new Set<string>()
const recentTickets = new Set<string>()
function remember(window: Set<string>, key: string) {
  window.add(key)
  if (window.size > 4096) window.delete(window.values().next().value!)
}

const user = z.uuid()
const runInput = z.object({
  user,
  project: user,
  payload: jobSchema,
  uploads: z
    .array(
      z.object({ name: z.string().max(260), mimeType: z.string().max(160), data: z.string().max(9_000_000) }),
    )
    .max(10),
})
const archive = z.object({ user, project: user, buildId: user })
let stopping = false
let delay = 750
let current: WebSocket | undefined
let retry: NodeJS.Timeout | undefined
let promptQueue = Promise.resolve()

function safeText(text: string) {
  return redactSensitive(text, { maxInputLength: 16_384, stripControls: true })
}

const describe = (i: RunInput) => {
  const p = i.payload
  switch (p.kind) {
    case 'inspect':
      return '파일 목록 확인 · ' + p.source.ref
    case 'generate':
    case 'critique':
    case 'synthesize':
    case 'elicit':
      return (
        '모델 실행 · ' +
        p.route.provider +
        ' / ' +
        p.route.model +
        (p.search ? ' · 웹 검색' : '') +
        (p.urls.length ? ' · 참고 페이지 ' + p.urls.map((v) => new URL(v).hostname).join(', ') : '') +
        (i.uploads.length ? ' · 첨부 ' + i.uploads.length + '개' : '') +
        (p.mcpResources?.length
          ? ' · MCP 읽기 전용 리소스 ' +
            p.mcpResources.length +
            '개 (' +
            p.mcpResources.map((r) => r.uri).join(', ') +
            ')'
          : '') +
        (p.projectFiles
          ? ' · ' + p.projectFiles.source.ref + ' · 소스 전송 ' + p.projectFiles.paths.join(', ')
          : '')
      )
    case 'build':
      return (
        '사본 실행 · ' +
        (p.source?.ref || '새 프로젝트') +
        ' · ' +
        p.location +
        ' · ' +
        Object.keys(p.files).length +
        '개 파일'
      )
    case 'publish':
      return (
        '게시 요청 · ' +
        p.buildId +
        (p.channel === 'git'
          ? ' · ' + (p.gitMode === 'parented' ? 'PR용 부모 커밋 기반 브랜치' : '독립 브랜치')
          : '')
      )
    case 'apply':
      return '원본 반영 · ' + p.buildId + ' · ' + (p.paths?.join(', ') || '선택한 빌드 전체')
    case 'race':
      return (
        '병렬 워크트리 레이스 · ' +
        p.source.ref +
        ' · ' +
        p.sandbox +
        ' · 슬롯 ' +
        p.slots.length +
        '개 (최대 ' +
        p.maxIterations +
        '턴)'
      )
  }
}

async function consent(
  i: RunInput | undefined,
  signal: AbortSignal,
  archiveId?: string,
  publication?: { summary: string; buildId: string },
) {
  const p = i?.payload
  const action = p?.kind ?? 'archive'
  if (
    !publication &&
    action !== 'publish' &&
    action !== 'apply' &&
    action !== 'race' &&
    allowed.has(action) &&
    !(p && isGenerationPayload(p) && p.projectFiles && !allowed.has('source')) &&
    !(p && isGenerationPayload(p) && p.search && !allowed.has('search')) &&
    !(p && isGenerationPayload(p) && p.urls.length > 0 && !allowed.has('urls') && !allowed.has('search')) &&
    !(p && isGenerationPayload(p) && (p.mcpResources?.length ?? 0) > 0 && !allowed.has('mcp_read')) &&
    !(p?.kind === 'build' && p.source?.kind === 'local' && !allowed.has('source')) &&
    !(p?.kind === 'build' && p.location === 'cloud' && !allowed.has('cloud'))
  )
    return
  if (!stdin.isTTY) throw new Error('실행기 터미널에서 직접 승인이 필요합니다.')
  let accepted = false
  const prev = promptQueue.catch(() => {})
  let release!: () => void
  const myTurn = new Promise<void>((r) => {
    release = r
  })
  promptQueue = prev.then(() => myTurn)
  try {
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      signal.addEventListener('abort', onAbort, { once: true })
      void prev.then(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
    signal.throwIfAborted()
    const line = createInterface({ input: stdin, output: stdout })
    try {
      const description = publication?.summary ?? (i ? describe(i) : '빌드 압축 파일 전송 · ' + archiveId)
      const code = publication
        ? 'publish ' + publication.buildId.slice(0, 8)
        : action === 'race' && p
          ? 'race ' + p.ticket.slice(0, 8)
          : 'yes'
      const answer = await line.question(safeText(description) + ' · 허용하려면 ' + code + ' 입력 > ', {
        signal,
      })
      accepted = answer.trim() === code
    } finally {
      line.close()
    }
  } finally {
    release()
  }
  if (!accepted) throw new Error('개인 실행기에서 거절했습니다.')
}

function connect() {
  if (stopping) return
  const ws = new WebSocket(url, {
    headers: { authorization: 'Bearer ' + token },
    maxPayload: 26 * 1024 * 1024,
    perMessageDeflate: false,
    handshakeTimeout: 10000,
    followRedirects: false,
  })
  current = ws
  let watchdog: NodeJS.Timeout | undefined
  function alive() {
    clearTimeout(watchdog)
    // The bridge sends a ping at 20s intervals. Don't continue disconnected work indefinitely.
    watchdog = setTimeout(() => ws.terminate(), 65_000)
    watchdog.unref()
  }
  const send = (body: object) => {
    if (ws.readyState !== WebSocket.OPEN) return
    const raw = JSON.stringify(body)
    if (Buffer.byteLength(raw) > 48 * 1024 * 1024) throw new Error('실행 결과의 전송 한도를 초과했습니다.')
    ws.send(raw)
  }
  ws.on('ping', alive)
  ws.on('open', () => {
    if (stopping) {
      ws.terminate()
      return
    }
    alive()
    delay = 750
    const label =
      safeText(process.env.IDK_RUNNER_NAME || hostname())
        .trim()
        .slice(0, 96) || 'idk'
    send({
      type: 'ready',
      info: {
        ...runtime.info(),
        label,
        release: RELEASE,
        protocol: VERSION,
        capabilities: {
          mcpRead: mcpSources.length > 0,
          agui: true,
          a2a: true,
          astMerge: Boolean(process.env.IDK_MERGIRAF_BIN?.trim()),
          worktreeRace: process.env.IDK_ENABLE_WORKTREE_RACE === '1',
        },
      },
    })
    console.log('idk v' + RELEASE + ' 개인 실행기가 연결됐습니다. ' + url.origin)
    // Opt-in catalog discovery refresh (5m TTL cache) avoids unsolicited outbound model API requests on startup.
    if (process.env.IDK_CATALOG_DISCOVERY === '1') {
      void runtime
        .refreshInfo(undefined, AbortSignal.timeout(4500))
        .then((refreshed) => {
          if (!stopping && current === ws && ws.readyState === WebSocket.OPEN) {
            send({ type: 'ready', info: { ...refreshed, label, release: RELEASE, protocol: VERSION } })
          }
        })
        .catch(() => {})
    }
  })
  ws.on('unexpected-response', (_, r) => {
    r.resume()
    if (r.statusCode === 401 || r.statusCode === 403) {
      console.error('실행기 연결 권한을 확인해 주세요.')
      stopping = true
      process.exitCode = 1
    }
    ws.terminate()
  })
  ws.on('message', (raw) => {
    if (stopping || current !== ws || ws.readyState !== WebSocket.OPEN) return
    let msg: Record<string, unknown> | undefined
    try {
      const parsed: unknown = JSON.parse(String(raw))
      if (parsed && typeof parsed === 'object') msg = parsed as Record<string, unknown>
    } catch {
      return
    }
    if (typeof msg?.id !== 'string' || !user.safeParse(msg.id).success) return
    const { id } = msg
    const active = jobs.get(id)
    if (msg.type === 'cancel') {
      if (active?.ws === ws) active.controller.abort()
      return
    }
    if (msg.type === 'probe') {
      const providerId = typeof msg.provider === 'string' ? msg.provider.slice(0, 40) : ''
      if (!providerId) {
        send({ id, type: 'failed', error: '확인할 공급자가 지정되지 않았습니다.' })
        return
      }
      // Non-billable transport/handshake readiness probe — never sends prompts or credentials.
      void runtime
        .probeProvider(providerId, undefined, AbortSignal.timeout(15_000))
        .then((result) => send({ id, type: 'done', result }))
        .catch((err) =>
          send({
            id,
            type: 'failed',
            error: safeText(err instanceof Error ? err.message : '공급자 상태를 확인하지 못했습니다.'),
          }),
        )
      return
    }
    if (msg.type === 'mcp_list') {
      void Promise.all(
        mcpSources
          .filter((s) => s.transport === 'streamable_http')
          .map((s) => listMcpResources(s, AbortSignal.timeout(5_000)).catch(() => [])),
      )
        .then((groups) => send({ id, type: 'done', result: { resources: groups.flat() } }))
        .catch(() => send({ id, type: 'failed', error: 'MCP 리소스 목록을 읽지 못했습니다.' }))
      return
    }
    if (msg.type === 'ast_merge') {
      const filename = typeof msg.filename === 'string' ? msg.filename.slice(0, 240) : 'file.ts'
      const base = typeof msg.base === 'string' ? msg.base : ''
      const ours = typeof msg.ours === 'string' ? msg.ours : ''
      const theirs = typeof msg.theirs === 'string' ? msg.theirs : ''
      void runMergirafMerge(filename, base, ours, theirs, AbortSignal.timeout(10_000))
        .then((result) => send({ id, type: 'done', result }))
        .catch(() => send({ id, type: 'failed', error: '구조 병합을 완료하지 못했습니다.' }))
      return
    }
    if (msg.type !== 'archive' && msg.type !== 'run') return
    if (active?.ws === ws) return
    if (active || recentDispatches.has(id)) {
      send({ id, type: 'failed', error: '이미 처리한 요청입니다. 현재 실행 상태를 확인하세요.' })
      return
    }
    if (jobs.size >= 6) {
      send({ id, type: 'failed', error: '실행기가 사용 중입니다.' })
      return
    }
    const controller = new AbortController()
    const job: Active = { controller, ws }
    jobs.set(id, job)
    job.done = (async () => {
      const DELTA_FLUSH_MS = 120
      const MAX_DELTA_FRAME_CHARS = 16_384
      const MAX_DELTA_BUFFER_CHARS = 32_768
      const MAX_WS_BUFFERED_BYTES = 512 * 1024
      let pendingText = ''
      let pendingReasoning = ''
      let deltaSeq = 0
      let deltaTimer: NodeJS.Timeout | undefined
      const scheduleDelta = () => {
        if (deltaTimer || job.cancelNotified) return
        deltaTimer = setTimeout(() => {
          deltaTimer = undefined
          flushDelta(false)
        }, DELTA_FLUSH_MS)
        deltaTimer.unref()
      }
      const flushDelta = (force: boolean) => {
        if (deltaTimer) {
          clearTimeout(deltaTimer)
          deltaTimer = undefined
        }
        if (!pendingText && !pendingReasoning) return
        if (job.cancelNotified || ws.readyState !== WebSocket.OPEN) {
          pendingText = ''
          pendingReasoning = ''
          return
        }
        const maxFrames = force ? 4 : 1
        for (let sent = 0; sent < maxFrames && (pendingText || pendingReasoning); sent++) {
          if (ws.bufferedAmount >= MAX_WS_BUFFERED_BYTES) {
            if (force) {
              pendingText = ''
              pendingReasoning = ''
            } else {
              scheduleDelta()
            }
            return
          }
          const text = pendingText.slice(0, MAX_DELTA_FRAME_CHARS)
          const reasoning = pendingReasoning.slice(0, MAX_DELTA_FRAME_CHARS)
          pendingText = pendingText.slice(text.length)
          pendingReasoning = pendingReasoning.slice(reasoning.length)
          try {
            send({
              id,
              type: 'delta',
              seq: ++deltaSeq,
              ...(text ? { text } : {}),
              ...(reasoning ? { reasoning } : {}),
            })
          } catch {
            // Never fail a run due to streaming delta transport backpressure or size limits.
            pendingText = ''
            pendingReasoning = ''
            return
          }
        }
        if ((pendingText || pendingReasoning) && !force) scheduleDelta()
      }
      const onStream = (delta: StreamDelta) => {
        if (job.cancelNotified || ws.readyState !== WebSocket.OPEN) return
        if (typeof delta.text === 'string' && delta.text.length > 0) {
          pendingText += delta.text
          if (pendingText.length > MAX_DELTA_BUFFER_CHARS) {
            pendingText = pendingText.slice(-MAX_DELTA_BUFFER_CHARS)
          }
        }
        if (typeof delta.reasoning === 'string' && delta.reasoning.length > 0) {
          pendingReasoning += delta.reasoning
          if (pendingReasoning.length > MAX_DELTA_BUFFER_CHARS) {
            pendingReasoning = pendingReasoning.slice(-MAX_DELTA_BUFFER_CHARS)
          }
        }
        if (!pendingText && !pendingReasoning) return
        if (
          (pendingText.length >= MAX_DELTA_FRAME_CHARS || pendingReasoning.length >= MAX_DELTA_FRAME_CHARS) &&
          ws.bufferedAmount < MAX_WS_BUFFERED_BYTES
        ) {
          flushDelta(false)
        } else {
          scheduleDelta()
        }
      }
      try {
        const input = msg.type === 'run' ? runInput.parse(msg.input) : undefined
        if (input && input.payload.via !== 'runner') throw new Error('실행 위치가 일치하지 않습니다.')
        if (input) {
          // The bridge can assign a new socket request ID to the same durable job.
          // Explicit retries receive new tickets, and other projects have independent scopes.
          const key = JSON.stringify([input.user, input.project, input.payload.ticket])
          if (recentTickets.has(key) || [...jobs.values()].some((j) => j !== job && j.ticket === key))
            throw new Error('이미 처리한 작업입니다. 현재 실행 상태를 확인하세요.')
          job.ticket = key
          job.kind = input.payload.kind
        }
        const download = input ? undefined : archive.parse(msg)
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout((input?.payload.limits.timeoutSec ?? 120) * 1000),
        ])
        const log = (line: string) => send({ id, type: 'log', line: safeText(line).slice(0, 1500) })
        log('개인 실행기 · 로컬 권한 확인 중')
        // Publications ask for a build-specific phrase after validating the local archive and destination.
        if (input?.payload.kind !== 'publish') await consent(input, signal, download?.buildId)
        signal.throwIfAborted()
        job.started = true
        if (input && isGenerationPayload(input.payload) && input.payload.mcpResources?.length) {
          const needsRead = input.payload.mcpResources.filter((r) => !r.text)
          if (needsRead.length) {
            const loaded = await readMcpResources(mcpSources, needsRead, signal)
            const loadedMap = new Map(loaded.map((item) => [`${item.sourceId}\0${item.uri}`, item]))
            input.payload = {
              ...input.payload,
              mcpResources: input.payload.mcpResources.map(
                (r) => loadedMap.get(`${r.sourceId}\0${r.uri}`) ?? r,
              ),
            }
          }
        }
        const result = input
          ? await runtime.run(input, {
              signal,
              log,
              onStream,
              approvePublish: (summary, buildId) => consent(input, signal, undefined, { summary, buildId }),
            })
          : Buffer.from(
              await runtime.archive(download!.user, download!.project, download!.buildId, signal),
            ).toString('base64')
        flushDelta(true)
        if (!job.cancelNotified) send({ id, type: 'done', result })
      } catch (e) {
        if (job.cancelNotified) return
        if (job.shuttingDown && job.started) {
          job.cancelNotified = true
          send({
            id,
            type: 'unknown',
            error: '개인 실행기가 종료되어 작업 완료 여부를 확인할 수 없습니다.',
          })
        } else if (controller.signal.aborted && e instanceof Error && e.name === 'AbortError') {
          job.cancelNotified = true
          send({ id, type: 'cancelled' })
        } else {
          send({
            id,
            type: 'failed',
            error:
              e instanceof Error && !(e instanceof z.ZodError)
                ? safeText(e.message).slice(0, 320)
                : '실행할 수 없는 요청입니다.',
          })
        }
      } finally {
        clearTimeout(deltaTimer)
        deltaTimer = undefined
        pendingText = ''
        pendingReasoning = ''
        jobs.delete(id)
        remember(recentDispatches, id)
        if (job.ticket) remember(recentTickets, job.ticket)
      }
    })()
  })
  ws.on('error', () => {
    if (!stopping) console.error('idk 연결 오류')
  })
  ws.on('close', (code, reason) => {
    clearTimeout(watchdog)
    for (const job of jobs.values()) if (job.ws === ws) job.controller.abort()
    if (stopping) return
    if (code === 4001) {
      const detail = safeText(reason.toString('utf8')).trim()
      const explanations: Record<string, string> = {
        replaced: '다른 실행기가 같은 토큰으로 연결되어 현재 실행기 연결이 종료되었습니다.',
        unpaired: '설정에서 이 개인 실행기의 연결이 해제되었습니다.',
        'new pairing': '새 실행기 토큰이 발급되어 기존 실행기 연결이 종료되었습니다.',
      }
      const explanation =
        explanations[detail] ??
        (detail
          ? `실행기 연결이 서버에 의해 종료되었습니다 (${detail}).`
          : '실행기 연결이 서버에 의해 종료되었습니다 (replaced/unpaired/new pairing).')
      console.error(`개인 실행기 연결 종료 (code 4001${detail ? `, reason: ${detail}` : ''}): ${explanation}`)
      stopping = true
      return
    }
    const jittered = Math.round(delay * (0.75 + Math.random() * 0.5))
    retry = setTimeout(connect, jittered)
    delay = Math.min(delay * 2, 30000)
  })
}

async function shutdown(code = 0) {
  if (stopping) return
  stopping = true
  if (code) process.exitCode = code
  clearTimeout(retry)
  const active = [...jobs.entries()]
  for (const [, job] of active) {
    job.shuttingDown = true
    job.controller.abort()
  }
  const activeJobPromises = active.map(([, job]) => job.done).filter((p): p is Promise<void> => !!p)
  if (activeJobPromises.length) {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.allSettled(activeJobPromises),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 8_000)
        timer.unref()
      }),
    ])
    clearTimeout(timer)
  }
  for (const [id, job] of active) {
    if (!job.cancelNotified && job.ws.readyState === WebSocket.OPEN) {
      job.cancelNotified = true
      try {
        job.ws.send(
          JSON.stringify(
            job.started
              ? {
                  id,
                  type: 'unknown',
                  error: '개인 실행기가 종료되어 작업 완료 여부를 확인할 수 없습니다.',
                }
              : { id, type: 'cancelled' },
          ),
        )
      } catch {}
    }
  }
  const ws = current
  if (ws) {
    if (ws.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          ws.terminate()
          resolve()
        }, 1_000)
        timer.unref()
        ws.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
        ws.close(1000, 'shutdown')
      })
    } else if (ws.readyState === WebSocket.CONNECTING) {
      ws.terminate()
    }
  }
  process.exit(process.exitCode ?? 0)
}

process.on('uncaughtException', (err) => {
  const detail = err instanceof Error ? err.stack || err.message : String(err)
  console.error('[runner] uncaughtException:', safeText(detail))
  if (stopping) process.exit(1)
  void shutdown(1)
})
process.on('unhandledRejection', (reason) => {
  const detail = reason instanceof Error ? reason.stack || reason.message : String(reason)
  console.error('[runner] unhandledRejection:', safeText(detail))
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void shutdown(0)
  })
}
connect()
