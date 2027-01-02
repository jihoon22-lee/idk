import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { redactSensitive, type AgUiEvent } from '@idk/contracts'
import type { Pool } from 'pg'
import type { User, Services, Run } from './ports.ts'
import type { Jobs } from './jobs.ts'
import type { StreamBus, StreamChunk } from './stream-bus.ts'
import type { Worker } from './worker.ts'
import { objectId, overQuota, notFound } from './errors.ts'

type Progress = Omit<Run, 'payload' | 'result'> & { progress: true }
type Update = Run | Progress

const SAFETY_CHECK_MS = 15_000
const KEEPALIVE_MS = 15_000
const MAX_TOTAL_SSE = 256
const MAX_USER_SSE = 18

// Clients that already have the request only need the mutable fields during execution.
// Keep terminal events complete, including evidence, even after a reconnect.
async function snapshot(s: Services, user: string, id: string, compact: boolean): Promise<Update> {
  if (compact) {
    const q = await s.sql.query(
      `SELECT id,project_id AS "projectId",status,logs,created_at AS "createdAt",
        updated_at AS "updatedAt",cancel_requested AS "cancelRequested",true AS progress
        FROM idk_runs WHERE user_id=$1 AND id=$2 AND status IN ('queued','running')`,
      [user, id],
    )
    if (q.rowCount) return q.rows[0]
  }
  return s.getRun(user, id)
}
function compactView(query: unknown) {
  return (query as { view?: string })?.view === 'progress'
}
function isAgUiProtocol(query: unknown) {
  return (query as { protocol?: string })?.protocol === 'agui-1'
}
function active(job: Update) {
  return job.status === 'running' || job.status === 'queued'
}

function parseLastEventId(header: string | string[] | undefined): number {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) return 0
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

function sanitizeAgUiForSse(event: AgUiEvent): AgUiEvent {
  if (event.type === 'TOOL_CALL_RESULT') {
    return {
      ...event,
      summary: redactSensitive(event.summary, { maxInputLength: 4_000, stripControls: true }),
    }
  }
  return event
}

function formatAgUiEvents(runId: string, chunk: StreamChunk): string {
  const frames: string[] = []
  if (chunk.agui) {
    frames.push(`id: ${chunk.seq}\nevent: agui\ndata: ${JSON.stringify(sanitizeAgUiForSse(chunk.agui))}\n\n`)
  }
  if (chunk.text !== undefined) {
    const ev: AgUiEvent = {
      type: 'TEXT_MESSAGE_CONTENT',
      runId,
      messageId: `msg-${runId}`,
      delta: chunk.text,
    }
    frames.push(`id: ${chunk.seq}\nevent: agui\ndata: ${JSON.stringify(ev)}\n\n`)
  }
  if (chunk.reasoning !== undefined) {
    const ev: AgUiEvent = {
      type: 'REASONING_DELTA',
      runId,
      delta: chunk.reasoning,
    }
    frames.push(`id: ${chunk.seq}\nevent: agui\ndata: ${JSON.stringify(ev)}\n\n`)
  }
  return frames.join('')
}

function formatDelta(runId: string, chunk: StreamChunk, agui = false): string {
  if (agui) return formatAgUiEvents(runId, chunk)
  const payload: { id: string; seq: number; text?: string; reasoning?: string } = {
    id: runId,
    seq: chunk.seq,
  }
  if (chunk.text !== undefined) payload.text = chunk.text
  if (chunk.reasoning !== undefined) payload.reasoning = chunk.reasoning
  if (payload.text === undefined && payload.reasoning === undefined) return ''
  return `id: ${chunk.seq}\nevent: delta\ndata: ${JSON.stringify(payload)}\n\n`
}

/** Event-driven SSE stream backed by StreamBus with drain-replay backpressure recovery
 * and O(1) per-user client accounting. Supports both single-run and multiplexed project streams. */
class Streams {
  private clients = new Map<FastifyReply['raw'], string>()
  private userCounts = new Map<string, number>()

  private register(res: FastifyReply['raw'], userId: string): boolean {
    const userCount = this.userCounts.get(userId) ?? 0
    if (this.clients.size >= MAX_TOTAL_SSE || userCount >= MAX_USER_SSE) {
      throw overQuota('열려 있는 실시간 연결이 너무 많습니다.')
    }
    if (res.destroyed) return false
    this.clients.set(res, userId)
    this.userCounts.set(userId, userCount + 1)
    return true
  }

  private unregister(res: FastifyReply['raw']) {
    const userId = this.clients.get(res)
    if (!userId) return
    this.clients.delete(res)
    const next = (this.userCounts.get(userId) ?? 1) - 1
    if (next <= 0) this.userCounts.delete(userId)
    else this.userCounts.set(userId, next)
  }

  close() {
    for (const res of this.clients.keys()) res.end()
    this.clients.clear()
    this.userCounts.clear()
  }

  send(
    req: FastifyRequest,
    reply: FastifyReply,
    first: Update,
    user: User,
    s: Services,
    stamp: string,
    streamBus?: StreamBus,
  ) {
    const res = reply.raw
    if (!this.register(res, user.id)) return
    reply.hijack()
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    let last = stamp
    let lastSent = Date.now()
    const agui = isAgUiProtocol(req.query)
    let lastDeltaSeq = parseLastEventId(req.headers['last-event-id'])
    let paused = false
    let timer: NodeJS.Timeout | undefined
    let unsubscribe: (() => void) | undefined
    let checking = false
    let pendingCheck = false
    let pendingForce = false

    const cleanup = () => {
      this.unregister(res)
      clearTimeout(timer)
      timer = undefined
      unsubscribe?.()
      unsubscribe = undefined
    }

    const endStream = () => {
      cleanup()
      if (!res.destroyed && !res.writableEnded) res.end()
    }

    const sendSnapshot = (run: Update) => {
      if (res.destroyed || res.writableEnded) return
      res.write(`data: ${JSON.stringify(run)}\n\n`)
      lastSent = Date.now()
      if (!active(run)) endStream()
    }

    const flushReplay = () => {
      if (!streamBus || res.destroyed || res.writableEnded) return
      for (const chunk of streamBus.replay(first.id, lastDeltaSeq)) {
        if (res.destroyed || res.writableEnded) return
        if (res.writableNeedDrain) {
          scheduleDrainReplay()
          return
        }
        const formatted = formatDelta(first.id, chunk, agui)
        if (formatted) res.write(formatted)
        lastDeltaSeq = chunk.seq
        lastSent = Date.now()
      }
    }

    const scheduleDrainReplay = () => {
      if (paused || res.destroyed || res.writableEnded) return
      if (Date.now() - lastSent > 60_000) {
        res.destroy()
        return
      }
      paused = true
      res.once('drain', () => {
        paused = false
        flushReplay()
        if (pendingCheck && !checking && !res.destroyed && !res.writableEnded) {
          const nextForce = pendingForce
          pendingCheck = false
          pendingForce = false
          void check(false, nextForce)
        }
      })
    }

    const writeDelta = (chunk: StreamChunk) => {
      if (res.destroyed || res.writableEnded) return
      if (chunk.seq <= lastDeltaSeq) return
      if (paused || res.writableNeedDrain) {
        scheduleDrainReplay()
        return
      }
      const formatted = formatDelta(first.id, chunk, agui)
      if (formatted) res.write(formatted)
      lastDeltaSeq = chunk.seq
      lastSent = Date.now()
    }

    const check = async (fromTimer: boolean, force = false) => {
      if (res.destroyed || res.writableEnded) return
      if (checking) {
        pendingCheck = true
        if (force) pendingForce = true
        return
      }
      checking = true
      try {
        if (res.writableNeedDrain) {
          pendingCheck = true
          if (force) pendingForce = true
          scheduleDrainReplay()
          return
        }
        if ((await s.requireUser(req)).id !== user.id) {
          endStream()
          return
        }
        const version = await liveVersion(s.sql, user.id, first.id)
        if (!version) {
          endStream()
          return
        }
        if (version !== last || force) {
          const snap = await snapshot(s, user.id, first.id, compactView(req.query))
          if (version !== last || !active(snap)) {
            last = version
            sendSnapshot(snap)
          }
        } else if (fromTimer && Date.now() - lastSent >= KEEPALIVE_MS) {
          res.write(compactView(req.query) ? 'event: alive\ndata: 1\n\n' : ': keepalive\n\n')
          lastSent = Date.now()
        }
      } catch {
        endStream()
      } finally {
        checking = false
        if (pendingCheck && !paused && !res.destroyed && !res.writableEnded) {
          const nextForce = pendingForce
          pendingCheck = false
          pendingForce = false
          void check(false, nextForce)
        }
      }
    }

    const scheduleSafety = () => {
      clearTimeout(timer)
      if (res.destroyed || res.writableEnded) return
      timer = setTimeout(() => {
        void check(true, false).finally(() => {
          scheduleSafety()
        })
      }, SAFETY_CHECK_MS)
    }

    res.once('close', cleanup)
    sendSnapshot(first)
    if (!active(first) || res.destroyed || res.writableEnded) return

    if (streamBus) {
      flushReplay()
      unsubscribe = streamBus.subscribe(first.id, (ev) => {
        if (res.destroyed || res.writableEnded) return
        if (ev.kind === 'delta') {
          writeDelta(ev.chunk)
        } else if (ev.kind === 'update') {
          void check(false, false)
        } else if (ev.kind === 'done') {
          void check(false, true)
        }
      })
      if (streamBus.isFinished(first.id)) {
        void check(false, true)
      }
    }
    scheduleSafety()
  }

  /** Multiplexed SSE endpoint: streams updates and live token deltas for ALL active runs
   * in a project over a single EventSource connection (eliminating HTTP/1.1 4-stream caps). */
  sendProject(
    req: FastifyRequest,
    reply: FastifyReply,
    projectId: string,
    initialRuns: Array<{ run: Update; stamp: string }>,
    user: User,
    s: Services,
    streamBus?: StreamBus,
  ) {
    const res = reply.raw
    if (!this.register(res, user.id)) return
    reply.hijack()
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    const compact = compactView(req.query)
    const agui = isAgUiProtocol(req.query)
    const stamps = new Map<string, string>()
    const lastDeltaSeqs = new Map<string, number>()
    const dirtyRuns = new Set<string>()
    let paused = false
    let lastSent = Date.now()
    let timer: NodeJS.Timeout | undefined
    let unsubscribe: (() => void) | undefined
    let checking = false

    const cleanup = () => {
      this.unregister(res)
      clearTimeout(timer)
      timer = undefined
      unsubscribe?.()
      unsubscribe = undefined
    }

    const endStream = () => {
      cleanup()
      if (!res.destroyed && !res.writableEnded) res.end()
    }

    const scheduleDrain = () => {
      if (paused || res.destroyed || res.writableEnded) return
      if (Date.now() - lastSent > 60_000) {
        res.destroy()
        return
      }
      paused = true
      res.once('drain', () => {
        paused = false
        if (streamBus) {
          for (const runId of stamps.keys()) {
            const after = lastDeltaSeqs.get(runId) ?? 0
            for (const chunk of streamBus.replay(runId, after)) {
              if (res.destroyed || res.writableEnded) return
              if (res.writableNeedDrain) {
                scheduleDrain()
                return
              }
              const formatted = formatDelta(runId, chunk, agui)
              if (formatted) res.write(formatted)
              lastDeltaSeqs.set(runId, chunk.seq)
              lastSent = Date.now()
            }
          }
        }
        if (dirtyRuns.size > 0) void flushDirty()
      })
    }

    const writeSnapshot = (run: Update, stamp: string) => {
      if (res.destroyed || res.writableEnded) return
      res.write(`data: ${JSON.stringify(run)}\n\n`)
      lastSent = Date.now()
      if (active(run)) stamps.set(run.id, stamp)
      else {
        stamps.delete(run.id)
        lastDeltaSeqs.delete(run.id)
      }
    }

    const writeDelta = (runId: string, chunk: StreamChunk) => {
      if (res.destroyed || res.writableEnded) return
      const prev = lastDeltaSeqs.get(runId) ?? 0
      if (chunk.seq <= prev) return
      if (paused || res.writableNeedDrain) {
        scheduleDrain()
        return
      }
      const formatted = formatDelta(runId, chunk, agui)
      if (formatted) res.write(formatted)
      lastDeltaSeqs.set(runId, chunk.seq)
      lastSent = Date.now()
    }

    const flushDirty = async (fullSweep = false) => {
      if (checking || res.destroyed || res.writableEnded) return
      if (paused || res.writableNeedDrain) {
        scheduleDrain()
        return
      }
      checking = true
      try {
        if ((await s.requireUser(req)).id !== user.id) {
          endStream()
          return
        }
        const ids = new Set<string>(dirtyRuns)
        dirtyRuns.clear()
        if (fullSweep) {
          const activeQ = await s.sql.query(
            `SELECT id, updated_at::text AS stamp FROM idk_runs
             WHERE user_id=$1 AND project_id=$2 AND status IN ('queued','running')`,
            [user.id, projectId],
          )
          for (const row of activeQ.rows) {
            if (stamps.get(row.id) !== row.stamp) ids.add(row.id)
          }
          for (const trackedId of stamps.keys()) {
            if (!activeQ.rows.some((r) => r.id === trackedId)) ids.add(trackedId)
          }
        }
        let emitted = false
        for (const runId of ids) {
          if (res.destroyed || res.writableEnded) return
          const version = await liveVersion(s.sql, user.id, runId)
          if (!version) {
            stamps.delete(runId)
            continue
          }
          const snap = await snapshot(s, user.id, runId, compact)
          if (snap.projectId !== projectId) continue
          if (stamps.get(runId) !== version || !active(snap)) {
            writeSnapshot(snap, version)
            emitted = true
          }
        }
        if (!emitted && fullSweep && Date.now() - lastSent >= KEEPALIVE_MS) {
          res.write(compact ? 'event: alive\ndata: 1\n\n' : ': keepalive\n\n')
          lastSent = Date.now()
        }
      } catch {
        endStream()
      } finally {
        checking = false
        if (dirtyRuns.size > 0 && !paused && !res.destroyed && !res.writableEnded) {
          void flushDirty(false)
        }
      }
    }

    const scheduleSafety = () => {
      clearTimeout(timer)
      if (res.destroyed || res.writableEnded) return
      timer = setTimeout(() => {
        void flushDirty(true).finally(() => {
          scheduleSafety()
        })
      }, SAFETY_CHECK_MS)
    }

    res.once('close', cleanup)
    if (streamBus) {
      unsubscribe = streamBus.subscribeProject(projectId, (runId, ev) => {
        if (res.destroyed || res.writableEnded) return
        if (ev.kind === 'delta') {
          writeDelta(runId, ev.chunk)
        } else {
          dirtyRuns.add(runId)
          void flushDirty(false)
        }
      })
    }
    for (const item of initialRuns) {
      writeSnapshot(item.run, item.stamp)
      if (streamBus && active(item.run)) {
        streamBus.associateProject(item.run.id, projectId)
        for (const chunk of streamBus.replay(item.run.id, 0)) {
          writeDelta(item.run.id, chunk)
        }
        if (streamBus.isFinished(item.run.id)) {
          dirtyRuns.add(item.run.id)
        }
      }
    }
    if (res.destroyed || res.writableEnded) return
    if (dirtyRuns.size > 0) void flushDirty(false)
    scheduleSafety()
  }
}

async function liveVersion(sql: Pool, userId: string, id: string) {
  const q = await sql.query('SELECT updated_at::text AS stamp FROM idk_runs WHERE user_id=$1 AND id=$2', [
    userId,
    id,
  ])
  return q.rows[0]?.stamp as string | undefined
}

export function runRoutes(
  app: FastifyInstance,
  svc: Services,
  jobs: Jobs,
  worker?: Worker,
  streamBus?: StreamBus,
) {
  const streams = new Streams()
  app.addHook('preClose', async () => streams.close())
  app.post('/api/projects/:id/runs', async (req, reply) => {
    const user = await svc.requireUser(req)
    const projectId = objectId(req.params)
    const run = await jobs.enqueue(user.id, projectId, req.body)
    if (active(run)) {
      reply.code(202)
      worker?.wake()
      streamBus?.publishWake(run.id, projectId)
    }
    return run
  })
  app.get('/api/projects/:id/runs', async (req) => {
    const user = await svc.requireUser(req)
    return jobs.list(user.id, objectId(req.params), req.query)
  })
  app.get('/api/projects/:id/events', async (req, reply) => {
    const user = await svc.requireUser(req)
    const projectId = objectId(req.params)
    const exists = await svc.sql.query(
      "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [user.id, projectId],
    )
    if (!exists.rowCount) throw notFound()
    const compact = compactView(req.query)
    const rawIds =
      typeof (req.query as { ids?: unknown } | undefined)?.ids === 'string'
        ? (req.query as { ids: string }).ids.split(',')
        : []
    const requestedIds = [
      ...new Set(
        rawIds
          .map((v) => v.trim())
          .filter((v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)),
      ),
    ].slice(0, 32)
    const activeQ = requestedIds.length
      ? await svc.sql.query(
          `SELECT id, updated_at::text AS stamp FROM idk_runs
           WHERE user_id=$1 AND project_id=$2 AND (status IN ('queued','running') OR id = ANY($3::uuid[]))
           ORDER BY created_at ASC`,
          [user.id, projectId, requestedIds],
        )
      : await svc.sql.query(
          `SELECT id, updated_at::text AS stamp FROM idk_runs
           WHERE user_id=$1 AND project_id=$2 AND status IN ('queued','running')
           ORDER BY created_at ASC`,
          [user.id, projectId],
        )
    const initialRuns: Array<{ run: Update; stamp: string }> = []
    for (const row of activeQ.rows) {
      const snap = await snapshot(svc, user.id, row.id, compact)
      initialRuns.push({ run: snap, stamp: row.stamp })
    }
    streams.sendProject(req, reply, projectId, initialRuns, user, svc, streamBus)
  })
  app.get('/api/runs/:id/artifact', async (req, reply) => {
    const user = await svc.requireUser(req)
    const id = objectId(req.params)
    const etag = `"art-${id}"`
    if (req.headers['if-none-match'] === etag) {
      return reply
        .header('ETag', etag)
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .code(304)
        .send()
    }
    const result = await svc.sql.query(
      `SELECT j.project_id AS "projectId",j.payload->>'ticket' AS ticket,j.result->'artifact' AS artifact
      FROM idk_runs j JOIN idk_projects p ON j.user_id=p.user_id AND j.project_id=p.id
      WHERE j.user_id=$1 AND j.id=$2 AND p.bucket<>'trash' AND j.status='succeeded' AND j.result ? 'artifact'`,
      [user.id, id],
    )
    if (!result.rowCount) throw notFound()
    reply.header('ETag', etag).header('Cache-Control', 'private, max-age=31536000, immutable')
    return result.rows[0]
  })
  app.get('/api/runs/:id', async (req, reply) => {
    const user = await svc.requireUser(req)
    const id = objectId(req.params)
    const run = await snapshot(svc, user.id, id, compactView(req.query))
    if (!active(run)) {
      const etag = `"run-${id}-${run.status}"`
      reply.header('ETag', etag).header('Cache-Control', 'private, max-age=31536000, immutable')
      if (req.headers['if-none-match'] === etag) {
        return reply.code(304).send()
      }
    }
    return run
  })
  app.post('/api/runs/:id/cancel', async (req) => {
    const user = await svc.requireUser(req)
    const run = await jobs.cancel(user.id, objectId(req.params))
    if (run.status === 'running') worker?.cancel(run.id)
    if (run.cancelRequested) {
      streamBus?.publishCancel(run.id)
      if (!active(run)) streamBus?.finish(run.id, run.projectId)
    }
    return run
  })
  app.get('/api/runs/:id/events/:seq', async (req) => {
    const user = await svc.requireUser(req)
    const params = req.params as { id?: string; seq?: string }
    const runId = objectId({ id: params.id ?? '' })
    const seq = Number(params.seq)
    if (!Number.isSafeInteger(seq) || seq < 1) throw notFound()
    const q = await svc.sql.query(
      `SELECT event_type AS "eventType", payload FROM idk_run_events
       WHERE user_id=$1 AND run_id=$2 AND seq=$3`,
      [user.id, runId, seq],
    )
    if (!q.rowCount) throw notFound()
    return q.rows[0]
  })
  app.get('/api/runs/:id/events', async (req, reply) => {
    const user = await svc.requireUser(req)
    const id = objectId(req.params)
    const initialStamp = await liveVersion(svc.sql, user.id, id)
    const run = await snapshot(svc, user.id, id, compactView(req.query))
    streams.send(req, reply, run, user, svc, initialStamp ?? '', streamBus)
  })
}
