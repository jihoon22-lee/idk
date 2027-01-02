import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import {
  VERSION,
  UncertainOutcomeError,
  type RunnerInfo,
  type RunInput,
  type Outcome,
  type StreamDelta,
} from '@idk/contracts'
import { z } from 'zod'
import type { Services } from './ports.ts'
import type { StreamBus } from './stream-bus.ts'
import { ApiError } from './errors.ts'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const MAX_DELTA_CHARS = 16_384
type Connection = { ws: WebSocket; info?: RunnerInfo }
type Pending = {
  ws: WebSocket
  complete: (err?: Error, result?: unknown) => void
  log: (s: string) => void
  onStream?: (delta: StreamDelta) => void
}
const hello = z.object({
  protocol: z.literal(VERSION).optional(),
  release: z
    .string()
    .max(48)
    .regex(/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i)
    .optional(),
  label: z.string().min(1).max(96),
  local: z.boolean(),
  cloud: z.boolean(),
  search: z.boolean(),
  capabilities: z
    .object({
      mcpRead: z.boolean().optional(),
      agui: z.boolean().optional(),
      a2a: z.boolean().optional(),
      astMerge: z.boolean().optional(),
      worktreeRace: z.boolean().optional(),
    })
    .strict()
    .optional(),
  providers: z
    .array(
      z.object({
        id: z.string().max(40),
        name: z.string().max(80),
        models: z.array(z.string().max(220)).max(512),
        kind: z.enum(['api', 'harness']),
        available: z.boolean(),
        capabilities: z.record(z.string(), z.boolean()),
        modelCapabilities: z.record(z.string(), z.record(z.string(), z.boolean())).optional(),
        pricing: z
          .record(
            z.string(),
            z.object({
              input: z.number(),
              output: z.number(),
              cachedInput: z.number().nonnegative().optional(),
              source: z.enum(['env', 'catalog', 'builtin']).optional(),
            }),
          )
          .optional(),
      }),
    )
    .max(40),
})
function unavailable() {
  return new ApiError(409, 'RUNNER_DISCONNECTED', '개인 실행기가 연결되어 있지 않습니다.')
}
export class Bridge {
  private sockets = new Map<string, Connection>()
  private pending = new Map<string, Pending>()
  connected(id: string) {
    return this.sockets.get(id)?.info
  }
  revokeLocal(userId: string, reason = 'unpaired') {
    const existing = this.sockets.get(userId)
    if (!existing) return
    existing.ws.close(4001, reason)
    this.sockets.delete(userId)
  }
  async attach(app: FastifyInstance, s: Services, streamBus?: StreamBus) {
    const instanceId = streamBus?.instanceId
    streamBus?.setHandlers({
      onRunnerRevoke: (userId) => this.revokeLocal(userId, 'unpaired'),
    })
    app.post('/api/runner/pair', async (req, reply) => {
      const { id } = await s.requireUser(req)
      const token = 'idkr_' + randomBytes(32).toString('hex')
      await s.sql.query(
        'INSERT INTO idk_runners(user_id,digest,connected_instance,connected_at) VALUES($1,$2,NULL,NULL) ON CONFLICT(user_id) DO UPDATE SET digest=excluded.digest,connected_instance=NULL,connected_at=NULL,created_at=now()',
        [id, sha(token)],
      )
      this.revokeLocal(id, 'new pairing')
      streamBus?.publishRunnerRevoke(id)
      return reply.header('Cache-Control', 'no-store, no-transform').send({ token, origin: s.origin })
    })
    app.delete('/api/runner/pair', async (req, reply) => {
      const { id } = await s.requireUser(req)
      await s.sql.query('DELETE FROM idk_runners WHERE user_id=$1', [id])
      this.revokeLocal(id, 'unpaired')
      streamBus?.publishRunnerRevoke(id)
      return reply.code(204).send()
    })
    const owners = new WeakMap<object, string>()
    app.get(
      '/api/runner/socket',
      {
        websocket: true,
        preValidation: async (req) => {
          const token = req.headers.authorization?.match(/^Bearer (idkr_[a-f0-9]{64})$/)?.[1]
          if (!token || req.headers.origin)
            throw new ApiError(401, 'RUNNER_AUTH', '연결 정보를 다시 확인하세요.')
          const r = await s.sql.query('SELECT user_id FROM idk_runners WHERE digest=$1', [sha(token)])
          if (!r.rowCount) throw new ApiError(401, 'RUNNER_AUTH', '다시 연결하세요.')
          owners.set(req, r.rows[0].user_id)
        },
      },
      (ws, req) => {
        const user = owners.get(req)!
        const connection: Connection = { ws }
        this.sockets.get(user)?.ws.close(4001, 'replaced')
        this.sockets.set(user, connection)
        let alive = true
        const beat = setInterval(() => {
          if (!alive || !connection.info) return ws.terminate()
          alive = false
          ws.ping()
        }, 20000)
        ws.on('pong', () => {
          alive = true
        })
        ws.on('error', () => ws.terminate())
        ws.on('close', () => {
          clearInterval(beat)
          if (this.sockets.get(user) === connection) {
            this.sockets.delete(user)
            if (instanceId) {
              void s.sql
                .query(
                  'UPDATE idk_runners SET connected_instance=NULL,connected_at=NULL WHERE user_id=$1 AND connected_instance=$2',
                  [user, instanceId],
                )
                .catch(() => {})
            }
          }
          for (const p of this.pending.values())
            if (p.ws === ws)
              p.complete(
                new UncertainOutcomeError(
                  'RUNNER_CONNECTION_LOST',
                  '실행기 연결이 끊겼습니다. 미확인 작업은 자동 재시도하지 않습니다.',
                ),
              )
        })
        ws.on('message', (data) => {
          try {
            if (this.sockets.get(user) !== connection) return
            const msg = JSON.parse(String(data))
            if (msg.type === 'ready') {
              connection.info = hello.parse(msg.info) as RunnerInfo
              if (instanceId) {
                void s.sql
                  .query('UPDATE idk_runners SET connected_instance=$2,connected_at=now() WHERE user_id=$1', [
                    user,
                    instanceId,
                  ])
                  .catch(() => {})
              }
              return
            }
            const req = this.pending.get(msg.id)
            if (!req || req.ws !== ws) return
            if (msg.type === 'log') req.log(String(msg.line).slice(0, 1500))
            if (msg.type === 'delta') {
              if (req.onStream) {
                const text =
                  typeof msg.text === 'string' && msg.text.length > 0
                    ? msg.text.slice(0, MAX_DELTA_CHARS)
                    : undefined
                const reasoning =
                  typeof msg.reasoning === 'string' && msg.reasoning.length > 0
                    ? msg.reasoning.slice(0, MAX_DELTA_CHARS)
                    : undefined
                if (text !== undefined || reasoning !== undefined) {
                  try {
                    req.onStream({
                      ...(text !== undefined ? { text } : {}),
                      ...(reasoning !== undefined ? { reasoning } : {}),
                    })
                  } catch {
                    // Never close the runner socket due to a stream consumer error.
                  }
                }
              }
              return
            }
            if (msg.type === 'cancelled') req.complete(new DOMException('실행 취소', 'AbortError'))
            if (msg.type === 'unknown')
              req.complete(
                new UncertainOutcomeError(
                  'RUNNER_UNCERTAIN',
                  String(msg.error || '실행기 종료 중 작업 완료 여부를 확인할 수 없습니다.').slice(0, 500),
                ),
              )
            if (msg.type === 'done') req.complete(undefined, msg.result)
            if (msg.type === 'failed') req.complete(new Error(String(msg.error).slice(0, 500)))
          } catch {
            ws.close(1007, 'invalid message')
          }
        })
      },
    )
  }
  close() {
    for (const { ws } of this.sockets.values()) ws.terminate()
    this.sockets.clear()
  }
  async paired(s: Services, id: string) {
    return !!(await s.sql.query('SELECT 1 FROM idk_runners WHERE user_id=$1', [id])).rowCount
  }
  async request(
    user: string,
    body: object,
    signal: AbortSignal,
    log: (s: string) => void,
    onStream?: (delta: StreamDelta) => void,
  ): Promise<unknown> {
    const conn = this.sockets.get(user)
    if (!conn?.info || conn.ws.readyState !== 1) throw unavailable()
    const { ws } = conn,
      id = randomUUID()
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      let settled = false
      let timer: NodeJS.Timeout | undefined
      const complete = (err?: Error, r?: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        this.pending.delete(id)
        if (err) reject(err)
        else resolve(r)
      }
      const cancel = () => {
        if (ws.readyState !== 1) {
          complete(unavailable())
          return
        }
        timer = setTimeout(
          () =>
            complete(
              new UncertainOutcomeError('RUNNER_CANCEL_TIMEOUT', '실행기의 종료를 확인할 수 없습니다.'),
            ),
          6000,
        )
        ws.send(JSON.stringify({ type: 'cancel', id }), (err) => {
          if (err) complete(unavailable())
        })
      }
      signal.addEventListener('abort', cancel, { once: true })
      this.pending.set(id, { ws, log, onStream, complete })
      ws.send(JSON.stringify({ ...body, id }), (err) => {
        if (err) complete(unavailable())
      })
    })
  }
  async run(
    input: RunInput,
    signal: AbortSignal,
    log: (s: string) => void,
    onStream?: (delta: StreamDelta) => void,
  ): Promise<Outcome> {
    return (await this.request(input.user, { type: 'run', input }, signal, log, onStream)) as Outcome
  }
  async archive(user: string, project: string, buildId: string) {
    const result = await this.request(
      user,
      { type: 'archive', user, project, buildId },
      AbortSignal.timeout(60000),
      () => {},
    )
    if (typeof result !== 'string') throw new Error('압축 파일을 만들 수 없습니다.')
    return Buffer.from(result, 'base64')
  }
  async probe(user: string, provider: string, signal?: AbortSignal) {
    const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(18_000)]) : AbortSignal.timeout(18_000)
    return await this.request(user, { type: 'probe', provider }, sig, () => {})
  }
}
