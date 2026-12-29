import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { User, Services, Run } from './ports.ts'
import type { Jobs } from './jobs.ts'
import type { StreamBus, StreamChunk } from './stream-bus.ts'
import type { Worker } from './worker.ts'
import { objectId, overQuota, notFound } from './errors.ts'

type Progress = Omit<Run, 'payload' | 'result'> & { progress: true }
type Update = Run | Progress

const SAFETY_CHECK_MS = 4_000
const KEEPALIVE_MS = 15_000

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
function active(job: Update) {
  return job.status === 'running' || job.status === 'queued'
}

function parseLastEventId(header: string | string[] | undefined): number {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) return 0
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

function formatDelta(runId: string, chunk: StreamChunk): string {
  const payload: { id: string; seq: number; text?: string; reasoning?: string } = {
    id: runId,
    seq: chunk.seq,
  }
  if (chunk.text !== undefined) payload.text = chunk.text
  if (chunk.reasoning !== undefined) payload.reasoning = chunk.reasoning
  return `id: ${chunk.seq}\nevent: delta\ndata: ${JSON.stringify(payload)}\n\n`
}

/** Event-driven SSE stream backed by StreamBus with delta replay and a 4s safety fallback. */
class Streams {
  private clients = new Map<FastifyReply['raw'], string>()
  close() {
    for (const res of this.clients.keys()) res.end()
    this.clients.clear()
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
    if (
      this.clients.size >= 256 ||
      Array.from(this.clients.values()).filter((u) => u === user.id).length >= 18
    ) {
      throw overQuota('열려 있는 실시간 연결이 너무 많습니다.')
    }
    const res = reply.raw
    if (res.destroyed) return
    this.clients.set(res, user.id)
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
    let lastDeltaSeq = parseLastEventId(req.headers['last-event-id'])
    let timer: NodeJS.Timeout | undefined
    let unsubscribe: (() => void) | undefined
    let checking = false
    let pendingCheck = false
    let pendingForce = false

    const cleanup = () => {
      this.clients.delete(res)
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

    const writeDelta = (chunk: StreamChunk) => {
      if (res.destroyed || res.writableEnded) return
      if (chunk.seq <= lastDeltaSeq) return
      if (res.writableNeedDrain) {
        if (Date.now() - lastSent > 60_000) res.destroy()
        return
      }
      res.write(formatDelta(first.id, chunk))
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
        // Wait for network backpressure before constructing another potentially large snapshot.
        if (res.writableNeedDrain) {
          if (Date.now() - lastSent > 60_000) res.destroy()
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
        if (pendingCheck && !res.destroyed && !res.writableEnded) {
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
      for (const chunk of streamBus.replay(first.id, lastDeltaSeq)) {
        if (res.destroyed || res.writableEnded) return
        writeDelta(chunk)
      }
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
    const run = await jobs.enqueue(user.id, objectId(req.params), req.body)
    if (active(run)) {
      reply.code(202)
      worker?.wake()
      streamBus?.publishWake(run.id)
    }
    return run
  })
  app.get('/api/projects/:id/runs', async (req) => {
    const user = await svc.requireUser(req)
    return jobs.list(user.id, objectId(req.params), req.query)
  })
  app.get('/api/runs/:id/artifact', async (req) => {
    const user = await svc.requireUser(req)
    const result = await svc.sql.query(
      `SELECT j.project_id AS "projectId",j.payload->>'ticket' AS ticket,j.result->'artifact' AS artifact
      FROM idk_runs j JOIN idk_projects p ON j.user_id=p.user_id AND j.project_id=p.id
      WHERE j.user_id=$1 AND j.id=$2 AND p.bucket<>'trash' AND j.status='succeeded' AND j.result ? 'artifact'`,
      [user.id, objectId(req.params)],
    )
    if (!result.rowCount) throw notFound()
    return result.rows[0]
  })
  app.get('/api/runs/:id', async (req) => {
    const user = await svc.requireUser(req)
    return snapshot(svc, user.id, objectId(req.params), compactView(req.query))
  })
  app.post('/api/runs/:id/cancel', async (req) => {
    const user = await svc.requireUser(req)
    const run = await jobs.cancel(user.id, objectId(req.params))
    if (run.status === 'running') worker?.cancel(run.id)
    if (run.cancelRequested) {
      streamBus?.publishCancel(run.id)
      if (!active(run)) streamBus?.finish(run.id)
    }
    return run
  })
  app.get('/api/runs/:id/events', async (req, reply) => {
    const user = await svc.requireUser(req)
    const id = objectId(req.params)
    const initialStamp = await liveVersion(svc.sql, user.id, id)
    const run = await snapshot(svc, user.id, id, compactView(req.query))
    streams.send(req, reply, run, user, svc, initialStamp ?? '', streamBus)
  })
}
