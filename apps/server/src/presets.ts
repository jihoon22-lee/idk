import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { presetInputSchema, type ExplorationPreset } from '@idk/contracts'
import { ApiError, isUuid, notFound } from './errors.ts'
import type { Services } from './ports.ts'
import { transaction } from './database.ts'

const MAX_PRESETS_PER_USER = 32

type PresetRow = {
  id: string
  name: string
  config: ExplorationPreset['config']
  created_at: Date
  updated_at: Date
}

function toPreset(row: PresetRow): ExplorationPreset {
  return {
    id: row.id,
    name: row.name,
    config: row.config,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

/** Personal exploration presets (format + strategy + angles + pairCriteria + checkItems).
 * Strictly separated from personal preferences and NEVER auto-applied without explicit user choice. */
export function presetRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/presets', async (req) => {
    const user = await services.requireUser(req)
    const { rows } = await services.sql.query<PresetRow>(
      `SELECT id, name, config, created_at, updated_at
       FROM idk_presets
       WHERE user_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT $2`,
      [user.id, MAX_PRESETS_PER_USER],
    )
    return { presets: rows.map(toPreset) }
  })

  app.post('/api/presets', async (req, reply) => {
    const user = await services.requireUser(req)
    const parsed = presetInputSchema.safeParse(req.body)
    if (!parsed.success) {
      throw new ApiError(400, 'BAD_REQUEST', '프리셋 이름(1~80자)과 탐색 구성을 확인하세요.')
    }
    const { name, config } = parsed.data
    const created = await transaction(services.sql, async (db) => {
      // Lock user row to serialize per-user preset count checks cleanly.
      await db.query('SELECT id FROM idk_users WHERE id = $1 FOR UPDATE', [user.id])
      const {
        rows: [countRow],
      } = await db.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM idk_presets WHERE user_id = $1',
        [user.id],
      )
      if ((countRow?.count ?? 0) >= MAX_PRESETS_PER_USER) {
        throw new ApiError(
          409,
          'CONFLICT',
          `탐색 프리셋은 최대 ${MAX_PRESETS_PER_USER}개까지 저장할 수 있습니다.`,
        )
      }
      const id = randomUUID()
      const {
        rows: [row],
      } = await db.query<PresetRow>(
        `INSERT INTO idk_presets(id, user_id, name, config)
         VALUES($1, $2, $3, $4::jsonb)
         RETURNING id, name, config, created_at, updated_at`,
        [id, user.id, name, JSON.stringify(config)],
      )
      return toPreset(row)
    })
    return reply.code(201).send(created)
  })

  app.delete('/api/presets/:id', async (req, reply) => {
    const user = await services.requireUser(req)
    const { id } = req.params as { id: string }
    if (!isUuid(id)) throw notFound()
    const { rowCount } = await services.sql.query('DELETE FROM idk_presets WHERE id = $1 AND user_id = $2', [
      id,
      user.id,
    ])
    if (!rowCount) throw notFound()
    return reply.code(204).send()
  })
}
