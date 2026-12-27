import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { User, Services, Run } from './ports.ts'
import type { Jobs } from './jobs.ts'
import type { Worker } from './worker.ts'
import { objectId, overQuota, notFound } from './errors.ts'

type Progress = Omit<Run, 'payload' | 'result'> & { progress: true }
type Update = Run | Progress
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

/** Full snapshots allow reconnecting late without relying on a single in-memory event queue. */
class Streams {
  private clients = new Map<FastifyReply['raw'], string>()
  close() {
    for (const res of this.clients.keys()) res.end()
    this.clients.clear()
  }
  send(req: FastifyRequest, reply: FastifyReply, first: Update, user: User, s: Services, stamp: string) {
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
    let timer: NodeJS.Timeout | undefined
    const send = (run: Update) => {
      res.write(`data: ${JSON.stringify(run)}\n\n`)
      lastSent = Date.now()
      if (!active(run)) res.end()
    }
    const poll = async () => {
      if (res.destroyed || res.writableEnded) return
      try {
        // Wait for network backpressure before constructing another potentially large snapshot.
        if (res.writableNeedDrain) {
          if (Date.now() - lastSent > 60_000) res.destroy()
          return
        }
        if ((await s.requireUser(req)).id !== user.id) return res.end()
        const version = await liveVersion(s.sql, user.id, first.id)
        if (!version) return res.end()
        if (version !== last) {
          last = version
          send(await snapshot(s, user.id, first.id, compactView(req.query)))
        } else if (Date.now() - lastSent > 15_000) {
          res.write(compactView(req.query) ? 'event: alive\ndata: 1\n\n' : ': keepalive\n\n')
          lastSent = Date.now()
        }
      } catch {
        res.end()
      } finally {
        schedule()
      }
    }
    const schedule = () => {
      if (!res.destroyed && !res.writableEnded) timer = setTimeout(() => void poll(), 700)
    }
    res.once('close', () => {
      this.clients.delete(res)
      clearTimeout(timer)
    })
    send(first)
    schedule()
  }
}

async function liveVersion(sql: Pool, userId: string, id: string) {
  const q = await sql.query('SELECT updated_at::text AS stamp FROM idk_runs WHERE user_id=$1 AND id=$2', [
    userId,
    id,
  ])
  return q.rows[0]?.stamp as string | undefined
}

export function runRoutes(app: FastifyInstance, svc: Services, jobs: Jobs, worker?: Worker) {
  const streams = new Streams()
  app.addHook('preClose', async () => streams.close())
  app.post('/api/projects/:id/runs', async (req, reply) => {
    const user = await svc.requireUser(req)
    const run = await jobs.enqueue(user.id, objectId(req.params), req.body)
    if (active(run)) {
      reply.code(202)
      worker?.wake()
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
    return run
  })
  app.get('/api/runs/:id/events', async (req, reply) => {
    const user = await svc.requireUser(req)
    const id = objectId(req.params)
    const initialStamp = await liveVersion(svc.sql, user.id, id)
    const run = await snapshot(svc, user.id, id, compactView(req.query))
    streams.send(req, reply, run, user, svc, initialStamp ?? '')
  })
}
