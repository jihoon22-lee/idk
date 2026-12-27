import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { transaction } from './database.ts'
import { checkHistory } from './history.ts'
import { ApiError, conflict, isUuid, notFound, objectId, overQuota } from './errors.ts'
import type { Project, Services } from './ports.ts'

const projectInput = z.object({
  title: z.string().trim().min(1).max(200),
  state: z.record(z.string(), z.unknown()),
})
const updateInput = projectInput.extend({ revision: z.number().int().positive() })
const metadata = `id,title,revision::integer,updated_at AS "updatedAt"`
const shape = `${metadata},state`

export async function getProject(sql: Pool, user: string, id: string): Promise<Project> {
  if (!isUuid(id)) throw notFound()
  const q = await sql.query(`SELECT ${shape} FROM idk_projects WHERE user_id=$1 AND id=$2`, [user, id])
  if (!q.rowCount) throw notFound()
  const value = q.rows[0]
  return { ...value, updatedAt: value.updatedAt.toISOString() }
}
export function projectRoutes(app: FastifyInstance, s: Services, historyBytes: number) {
  app.get('/api/projects', async (req) => {
    const user = await s.requireUser(req)
    const q = await s.sql.query(
      `SELECT ${metadata} FROM idk_projects
      WHERE user_id=$1 ORDER BY updated_at DESC,id ASC`,
      [user.id],
    )
    return { projects: q.rows }
  })
  app.get('/api/projects/:id', async (req) => {
    const user = await s.requireUser(req)
    return s.getProject(user.id, objectId(req.params))
  })
  app.post('/api/projects', async (req, reply) => {
    const user = await s.requireUser(req)
    const { title, state } = projectInput.parse(req.body)
    const value = await transaction(s.sql, async (db) => {
      await db.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [user.id])
      const n = await db.query('SELECT count(*)::int AS n FROM idk_projects WHERE user_id=$1', [user.id])
      if (n.rows[0].n >= 1000) throw overQuota('프로젝트는 계정당 최대 1,000개입니다.')
      const serialized = JSON.stringify(state)
      await checkHistory(db, user.id, historyBytes, Buffer.byteLength(serialized))
      const result = await db.query(
        `INSERT INTO idk_projects (id,user_id,title,state)
        VALUES ($1,$2,$3,$4) RETURNING ${shape}`,
        [randomUUID(), user.id, title, serialized],
      )
      return result.rows[0]
    })
    reply.code(201)
    return value
  })
  app.put('/api/projects/:id', async (req) => {
    const user = await s.requireUser(req)
    const id = objectId(req.params)
    const { title, state, revision } = updateInput.parse(req.body)
    return transaction(s.sql, async (db) => {
      await db.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [user.id])
      const serialized = JSON.stringify(state)
      await checkHistory(db, user.id, historyBytes, Buffer.byteLength(serialized), id)
      const result = await db.query(
        `UPDATE idk_projects SET
        title=$3,state=$4,revision=revision+1,updated_at=clock_timestamp()
        WHERE user_id=$1 AND id=$2 AND revision=$5 RETURNING ${shape}`,
        [user.id, id, title, serialized, revision],
      )
      if (!result.rowCount) {
        const existing = await db.query('SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2', [
          user.id,
          id,
        ])
        if (!existing.rowCount) throw notFound()
        throw conflict()
      }
      return result.rows[0]
    })
  })
  app.delete('/api/projects/:id', async (req, reply) => {
    const user = await s.requireUser(req)
    const id = objectId(req.params)
    await transaction(s.sql, async (db) => {
      const locked = await db.query('SELECT id FROM idk_projects WHERE user_id=$1 AND id=$2 FOR UPDATE', [
        user.id,
        id,
      ])
      if (!locked.rowCount) throw notFound()
      const active = await db.query(
        "SELECT 1 FROM idk_runs WHERE project_id=$1 AND status IN ('running','queued') LIMIT 1",
        [id],
      )
      if (active.rowCount) throw new ApiError(409, 'ACTIVE_RUNS', '실행이 끝난 후 프로젝트를 삭제하세요.')
      await db.query('DELETE FROM idk_projects WHERE user_id=$1 AND id=$2', [user.id, id])
    })
    return reply.code(204).send()
  })
}
