import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  hypothesisResolveInputSchema,
  preferenceHypothesisSchema,
  type PreferenceHypothesis,
} from '@idk/contracts'
import { transaction } from './database.ts'
import { ApiError, isUuid, notFound, objectId } from './errors.ts'
import type { Services } from './ports.ts'

const MAX_HYPOTHESES_PER_PROJECT = 64

type HypothesisRow = {
  id: string
  project_id: string
  round_id: string
  statement: string
  evidence: PreferenceHypothesis['evidence']
  status: PreferenceHypothesis['status']
  created_at: Date
  resolved_at: Date | null
}

function toHypothesis(row: HypothesisRow): PreferenceHypothesis & { roundId: string } {
  return {
    id: row.id,
    roundId: row.round_id,
    statement: row.statement,
    evidence: row.evidence,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    ...(row.resolved_at ? { resolvedAt: row.resolved_at.toISOString() } : {}),
  }
}

const createHypothesisSchema = z.strictObject({
  id: preferenceHypothesisSchema.shape.id,
  roundId: z.string().min(1).max(100),
  statement: preferenceHypothesisSchema.shape.statement,
  evidence: preferenceHypothesisSchema.shape.evidence,
})

/**
 * Transparent preference hypothesis routes (Migration v14).
 * Strictly enforces owner isolation and NEVER silently promotes pending/dismissed hypotheses.
 */
export function hypothesisRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/projects/:id/hypotheses', async (req) => {
    const user = await services.requireUser(req)
    const projectId = objectId(req.params)
    const owned = await services.sql.query(
      "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [user.id, projectId],
    )
    if (!owned.rowCount) throw notFound()
    const { rows } = await services.sql.query<HypothesisRow>(
      `SELECT id, project_id, round_id, statement, evidence, status, created_at, resolved_at
       FROM idk_preference_hypotheses
       WHERE user_id=$1 AND project_id=$2
       ORDER BY created_at DESC
       LIMIT $3`,
      [user.id, projectId, MAX_HYPOTHESES_PER_PROJECT],
    )
    return { hypotheses: rows.map(toHypothesis) }
  })

  app.post('/api/projects/:id/hypotheses', async (req, reply) => {
    const user = await services.requireUser(req)
    const projectId = objectId(req.params)
    const parsed = createHypothesisSchema.safeParse(req.body)
    if (!parsed.success) {
      throw new ApiError(400, 'BAD_REQUEST', '가설 형식과 근거를 확인하세요.')
    }
    const { id, roundId, statement, evidence } = parsed.data
    if (!isUuid(id)) {
      throw new ApiError(400, 'BAD_REQUEST', '유효한 가설 식별자가 필요합니다.')
    }
    const created = await transaction(services.sql, async (db) => {
      const owned = await db.query(
        "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash' FOR UPDATE",
        [user.id, projectId],
      )
      if (!owned.rowCount) throw notFound()
      const {
        rows: [row],
      } = await db.query<HypothesisRow>(
        `INSERT INTO idk_preference_hypotheses(id, user_id, project_id, round_id, statement, evidence, status)
         VALUES($1, $2, $3, $4, $5, $6::jsonb, 'pending')
         RETURNING id, project_id, round_id, statement, evidence, status, created_at, resolved_at`,
        [id, user.id, projectId, roundId, statement, JSON.stringify(evidence)],
      )
      return toHypothesis(row)
    })
    return reply.code(201).send(created)
  })

  app.post('/api/projects/:id/hypotheses/:hid/resolve', async (req) => {
    const user = await services.requireUser(req)
    const projectId = objectId(req.params)
    const { hid } = req.params as { hid: string }
    if (!isUuid(hid)) throw notFound()
    const parsed = hypothesisResolveInputSchema.safeParse(req.body)
    if (!parsed.success) {
      throw new ApiError(400, 'BAD_REQUEST', '올바른 가설 처리 상태를 선택하세요.')
    }
    const { status } = parsed.data
    return transaction(services.sql, async (db) => {
      const {
        rows: [row],
      } = await db.query<HypothesisRow>(
        `UPDATE idk_preference_hypotheses
         SET status=$4, resolved_at=clock_timestamp()
         WHERE user_id=$1 AND project_id=$2 AND id=$3
         RETURNING id, project_id, round_id, statement, evidence, status, created_at, resolved_at`,
        [user.id, projectId, hid, status],
      )
      if (!row) throw notFound()

      // Only explicit user action 'promoted_long_term' appends to idk_users.preferences.
      if (status === 'promoted_long_term') {
        const userRow = await db.query<{ preferences: unknown }>(
          'SELECT preferences FROM idk_users WHERE id=$1 FOR UPDATE',
          [user.id],
        )
        const current = Array.isArray(userRow.rows[0]?.preferences)
          ? (userRow.rows[0].preferences as unknown[]).filter((x): x is string => typeof x === 'string')
          : []
        if (!current.includes(row.statement)) {
          const next = [...current, row.statement].slice(-100)
          await db.query('UPDATE idk_users SET preferences=$2::jsonb WHERE id=$1', [
            user.id,
            JSON.stringify(next),
          ])
        }
      }
      return toHypothesis(row)
    })
  })
}
