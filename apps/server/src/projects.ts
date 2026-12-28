import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { applyEdits, allowedKey, formats, type Format, type ProjectSummary } from '@idk/contracts'
import { transaction } from './database.ts'
import { checkHistory } from './history.ts'
import { ApiError, conflict, isUuid, notFound, objectId, overQuota, tooLarge } from './errors.ts'
import type { Project, Services } from './ports.ts'
import { MAX_FILE_BYTES } from './uploads.ts'

const titleSchema = z.string().trim().min(1).max(200)
const projectInput = z.object({ title: titleSchema, state: z.record(z.string(), z.unknown()) })
const creation = projectInput.extend({ creationReceipt: z.uuid().optional() })
const rev = z.number().int().positive()
const updateInput = projectInput.extend({ revision: rev })
const path = z.array(z.union([z.string().refine(allowedKey), z.number().int().nonnegative()])).max(20)
const patchSchema = z
  .object({
    title: titleSchema,
    revision: rev,
    receipt: z.uuid(),
    edits: z
      .array(
        z.discriminatedUnion('op', [
          z.object({ op: z.literal('set'), path, value: z.unknown() }).strict(),
          z.object({ op: z.literal('remove'), path }).strict(),
          z
            .object({
              op: z.literal('splice'),
              path,
              index: z.number().int().nonnegative(),
              deleteCount: z.number().int().nonnegative(),
              items: z.array(z.unknown()).max(192).optional(),
            })
            .strict(),
        ]),
      )
      .max(192),
  })
  .strict()
const placement = z.enum(['active', 'archive', 'trash'])
const organization = z.union([
  z.object({ starred: z.boolean() }).strict(),
  z.object({ bucket: placement, revision: rev }).strict(),
])
const meta = `id,title,starred,bucket,overview AS info,revision::integer,updated_at AS "updatedAt"`
const shape = `${meta},state`
const checkpointMeta = `id,name,kind,rounds,revision::integer,created_at AS "createdAt"`
const checkpointName = z.string().trim().min(1).max(90)
const checkpointParams = z.object({ id: z.uuid(), point: z.uuid() })

function summarize(state: Record<string, unknown>): ProjectSummary {
  const list = Array.isArray(state.rounds) ? state.rounds : []
  const current = list.find((r) => r?.id === state.active) ?? list.at(-1)
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0)
  const phrase = [current?.change, current?.goal].find((x) => typeof x === 'string' && x.trim())
  const todo = Array.isArray(current?.followUp?.items)
    ? current.followUp.items.find((item: any) => item?.done === false && typeof item?.label === 'string')
        ?.label
    : undefined
  const next = todo ?? current?.followUp?.note
  const format =
    typeof current?.format === 'string' && Object.hasOwn(formats, current.format)
      ? (current.format as Format)
      : undefined
  return {
    rounds: list.length,
    candidates: list.reduce((sum, r) => sum + count(r?.candidates), 0),
    progress: state.completed ? 'decided' : list.length ? 'exploring' : 'empty',
    format,
    caption: phrase?.trim().slice(0, 180) ?? '',
    ...(typeof next === 'string' && next.trim() ? { next: next.trim().slice(0, 180) } : {}),
    pins: count(state.pins),
    decisions: count(state.decisions),
  }
}

function serialize(state: Record<string, unknown>) {
  let encoded: string
  try {
    encoded = JSON.stringify(state)
  } catch {
    throw new ApiError(400, 'INVALID_STATE', '프로젝트의 데이터 구조를 확인하세요.')
  }
  const length = Buffer.byteLength(encoded)
  if (length > MAX_FILE_BYTES) throw tooLarge()
  return { encoded, length, info: JSON.stringify(summarize(state)) }
}

async function requireIdle(db: PoolClient, user: string, project: string) {
  const active = await db.query(
    "SELECT 1 FROM idk_runs WHERE user_id=$1 AND project_id=$2 AND status IN ('running','queued') LIMIT 1",
    [user, project],
  )
  if (active.rowCount) throw new ApiError(409, 'ACTIVE_RUNS', '실행이 끝난 뒤 다시 시도하세요.')
}

async function locked(db: PoolClient, user: string, id: string, includeTrash = false) {
  await db.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [user])
  const result = await db.query(
    `SELECT ${shape},receipt,receipt_digest FROM idk_projects WHERE user_id=$1 AND id=$2 FOR UPDATE`,
    [user, id],
  )
  if (!result.rowCount || (!includeTrash && result.rows[0].bucket === 'trash')) throw notFound()
  return result.rows[0] as Project & { bucket: string; receipt: string | null; receipt_digest: string | null }
}

export async function getProject(sql: Pool, user: string, id: string): Promise<Project> {
  if (!isUuid(id)) throw notFound()
  const q = await sql.query(
    `SELECT ${shape} FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'`,
    [user, id],
  )
  if (!q.rowCount) throw notFound()
  const value = q.rows[0]
  return { ...value, updatedAt: value.updatedAt.toISOString() }
}

function registerCheckpoints(app: FastifyInstance, s: Services, capacity: number) {
  const endpoint = '/api/projects/:id/checkpoints'
  async function insert(
    db: PoolClient,
    user: string,
    p: Project,
    name: string,
    kind: 'manual' | 'recovery' | 'automatic',
    options?: { excludeFromEviction?: string },
  ) {
    const { encoded, length } = serialize(p.state)
    const count = await db.query(
      'SELECT count(*)::integer AS count FROM idk_checkpoints WHERE user_id=$1 AND project_id=$2',
      [user, p.id],
    )
    const current = count.rows[0].count as number
    if (kind === 'automatic') {
      if (current >= 32) {
        // Evict oldest automatic checkpoint(s) (excluding the restore target) so restore never deadlocks at 32.
        const evicted = await db.query(
          `DELETE FROM idk_checkpoints WHERE id IN (
            SELECT id FROM idk_checkpoints
            WHERE user_id=$1 AND project_id=$2 AND kind='automatic' AND ($3::uuid IS NULL OR id<>$3)
            ORDER BY created_at ASC, id ASC LIMIT $4
          )`,
          [user, p.id, options?.excludeFromEviction ?? null, Math.max(1, current - 31)],
        )
        const remaining = current - (evicted.rowCount ?? 0)
        // If all 32 existing checkpoints are non-automatic (or only the target is automatic),
        // allow a single pre-restore automatic backup up to 33.
        if (remaining >= 33) {
          throw overQuota('프로젝트당 저장 지점은 최대 32개입니다. 필요 없는 지점을 정리하세요.')
        }
      }
    } else if (current >= 32) {
      throw overQuota('프로젝트당 저장 지점은 최대 32개입니다. 필요 없는 지점을 정리하세요.')
    }
    const result = await db.query(
      `INSERT INTO idk_checkpoints(id,user_id,project_id,revision,name,kind,title,state,rounds)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${checkpointMeta}`,
      [randomUUID(), user, p.id, p.revision, name, kind, p.title, encoded, summarize(p.state).rounds],
    )
    await checkHistory(db, user, capacity, { kind: 'checkpoint', id: result.rows[0].id, bytes: length })
    return result.rows[0]
  }
  app.get(endpoint, async (req) => {
    const { id: user } = await s.requireUser(req)
    const id = objectId(req.params)
    const project = await s.sql.query(
      "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [user, id],
    )
    if (!project.rowCount) throw notFound()
    const result = await s.sql.query(
      `SELECT ${checkpointMeta} FROM idk_checkpoints WHERE user_id=$1 AND project_id=$2 ORDER BY created_at DESC,id DESC`,
      [user, id],
    )
    return { items: result.rows }
  })
  app.post(endpoint, async (req, reply) => {
    const { id: user } = await s.requireUser(req)
    const id = objectId(req.params)
    const { name, revision, local } = z
      .object({ name: checkpointName, revision: rev, local: projectInput.optional() })
      .strict()
      .parse(req.body)
    const point = await transaction(s.sql, async (db) => {
      const p = await locked(db, user, id)
      if (revision > p.revision || (!local && revision !== p.revision)) throw conflict()
      if (local && (local.state.version !== 1 || !Array.isArray(local.state.rounds)))
        throw new ApiError(400, 'INVALID_STATE', '지원하는 복구 사본 형식이 아닙니다.')
      return insert(db, user, local ? { ...p, ...local, revision } : p, name, local ? 'recovery' : 'manual')
    })
    reply.code(201)
    return point
  })
  app.post(endpoint + '/:point/restore', async (req) => {
    const { id: user } = await s.requireUser(req)
    const { id, point } = checkpointParams.parse(req.params)
    const { revision } = z.object({ revision: rev }).strict().parse(req.body)
    return transaction(s.sql, async (db) => {
      const p = await locked(db, user, id)
      if (revision !== p.revision) throw conflict()
      await requireIdle(db, user, id)
      const chosen = await db.query(
        'SELECT title,state FROM idk_checkpoints WHERE user_id=$1 AND project_id=$2 AND id=$3',
        [user, id, point],
      )
      if (!chosen.rowCount) throw notFound()
      const saved = chosen.rows[0]
      if (saved.state.version !== 1 || !Array.isArray(saved.state.rounds))
        throw new ApiError(409, 'INVALID_STATE', '이 저장 지점의 형식을 확인할 수 없습니다.')
      // No run is enqueued here. A restore always leaves an explicit return point.
      await insert(db, user, p, '복원 전 · 버전 ' + p.revision, 'automatic', { excludeFromEviction: point })
      const next = serialize(saved.state)
      const result = await db.query(
        `UPDATE idk_projects SET state=$3,title=$4,overview=$5,revision=revision+1,
        updated_at=clock_timestamp(),receipt=NULL,receipt_digest=NULL WHERE user_id=$1 AND id=$2 RETURNING ${shape}`,
        [user, id, next.encoded, saved.title, next.info],
      )
      await checkHistory(db, user, capacity, { kind: 'project', id, bytes: next.length })
      return result.rows[0]
    })
  })
  app.delete(endpoint + '/:point', async (req, reply) => {
    const { id: user } = await s.requireUser(req)
    const { id, point } = checkpointParams.parse(req.params)
    await transaction(s.sql, async (db) => {
      await locked(db, user, id)
      const r = await db.query('DELETE FROM idk_checkpoints WHERE user_id=$1 AND project_id=$2 AND id=$3', [
        user,
        id,
        point,
      ])
      if (!r.rowCount) throw notFound()
    })
    return reply.code(204).send()
  })
}

export function projectRoutes(app: FastifyInstance, s: Services, historyBytes: number) {
  registerCheckpoints(app, s, historyBytes)
  app.post('/api/find', async (req) => {
    const { id: user } = await s.requireUser(req)
    const { q } = z.object({ q: z.string().trim().min(1).max(120) }).parse(req.body)
    // Only entries still reachable from this project's workspace are searchable.
    const matches = await s.sql.query(
      `WITH matches AS (
      SELECT id,title,updated_at,0 AS pos,title AS label,NULL AS rid,NULL AS cid
        FROM idk_projects WHERE user_id=$1 AND bucket<>'trash' AND strpos(lower(title),lower($2))>0
      UNION ALL
      SELECT p.id,p.title,p.updated_at,entry.ord,
        concat_ws(' · ',left(coalesce(j.overview->>'title',j.result#>>'{artifact,title}'),180),
          nullif(entry.e->>'l',''),left(coalesce(j.overview->>'summary',j.result#>>'{artifact,summary}'),200)),entry.e->>'r',entry.e->>'c'
      FROM idk_projects p
      CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.catalog,idk_catalog(p.state))) WITH ORDINALITY AS entry(e,ord)
      LEFT JOIN idk_runs j ON j.project_id=p.id AND j.user_id=p.user_id AND j.payload->>'ticket'=entry.e->>'t'
      WHERE p.user_id=$1 AND p.bucket<>'trash'
    ) SELECT id,title,label,rid AS "roundId",cid AS "candidateId" FROM matches
      WHERE strpos(lower(label),lower($2))>0 ORDER BY (pos=0) DESC,updated_at DESC,id,pos LIMIT 41`,
      [user, q],
    )
    return { items: matches.rows.slice(0, 40), more: matches.rows.length > 40 }
  })
  app.get('/api/projects', async (req) => {
    const user = await s.requireUser(req)
    const { bucket } = z
      .object({ bucket: z.union([placement, z.literal('all')]).default('active') })
      .parse(req.query)
    const q = await s.sql.query(
      `SELECT ${meta} FROM idk_projects
      WHERE user_id=$1 AND ($2='all' OR bucket=$2) ORDER BY updated_at DESC,id ASC`,
      [user.id, bucket],
    )
    return { projects: q.rows }
  })
  app.get('/api/projects/:id', async (req) => {
    const user = await s.requireUser(req)
    return s.getProject(user.id, objectId(req.params))
  })
  app.get('/api/projects/created/:id', async (req) => {
    const { id: user } = await s.requireUser(req)
    const found = await s.sql.query(
      `SELECT ${meta} FROM idk_projects WHERE user_id=$1 AND creation_receipt=$2 AND bucket<>'trash'`,
      [user, objectId(req.params)],
    )
    if (!found.rowCount) throw notFound()
    return found.rows[0]
  })
  app.post('/api/projects', async (req, reply) => {
    const user = await s.requireUser(req)
    const { title, state, creationReceipt } = creation.parse(req.body)
    const value = await transaction(s.sql, async (db) => {
      await db.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [user.id])
      const next = serialize(state)
      if (creationReceipt) {
        const prior = await db.query(
          `SELECT ${meta},title=$3 AND state=$4::jsonb AS same FROM idk_projects WHERE user_id=$1 AND creation_receipt=$2`,
          [user.id, creationReceipt, title, next.encoded],
        )
        if (prior.rowCount) {
          const { same, ...info } = prior.rows[0]
          if (!same || info.revision !== 1 || info.bucket !== 'active') throw conflict()
          return info
        }
      }
      const n = await db.query('SELECT count(*)::int AS n FROM idk_projects WHERE user_id=$1', [user.id])
      if (n.rows[0].n >= 1000) throw overQuota('프로젝트는 계정당 최대 1,000개입니다.')
      const result = await db.query(
        `INSERT INTO idk_projects (id,user_id,title,state,overview,creation_receipt)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${creationReceipt ? meta : shape}`,
        [randomUUID(), user.id, title, next.encoded, next.info, creationReceipt ?? null],
      )
      await checkHistory(db, user.id, historyBytes, {
        kind: 'project',
        id: result.rows[0].id,
        bytes: next.length,
      })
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
      const p = await locked(db, user.id, id)
      if (revision !== p.revision) throw conflict()
      const next = serialize(state)
      const result = await db.query(
        `UPDATE idk_projects SET
        title=$3,state=$4,overview=$5,receipt=NULL,receipt_digest=NULL,revision=revision+1,updated_at=clock_timestamp()
        WHERE user_id=$1 AND id=$2 RETURNING ${shape}`,
        [user.id, id, title, next.encoded, next.info],
      )
      await checkHistory(db, user.id, historyBytes, { kind: 'project', id, bytes: next.length })
      return result.rows[0]
    })
  })
  app.patch('/api/projects/:id', async (req) => {
    const { id: user } = await s.requireUser(req)
    const id = objectId(req.params)
    const input = patchSchema.parse(req.body)
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    return transaction(s.sql, async (db) => {
      const p = await locked(db, user, id)
      if (p.receipt === input.receipt) {
        if (p.receipt_digest !== fingerprint) throw conflict()
        return (await db.query(`SELECT ${meta} FROM idk_projects WHERE user_id=$1 AND id=$2`, [user, id]))
          .rows[0]
      }
      if (p.revision !== input.revision) throw conflict()
      let state
      try {
        state = applyEdits(p.state, input.edits)
      } catch {
        throw new ApiError(400, 'INVALID_EDIT', '현재 버전에 적용할 수 없는 변경입니다.')
      }
      const next = serialize(state)
      const result = await db.query(
        `UPDATE idk_projects SET title=$3,state=$4,overview=$5,revision=revision+1,updated_at=clock_timestamp(),
        receipt=$6,receipt_digest=$7 WHERE user_id=$1 AND id=$2 RETURNING ${meta}`,
        [user, id, input.title, next.encoded, next.info, input.receipt, fingerprint],
      )
      await checkHistory(db, user, historyBytes, { kind: 'project', id, bytes: next.length })
      return result.rows[0]
    })
  })
  app.patch('/api/projects/:id/filing', async (req) => {
    const { id: user } = await s.requireUser(req)
    const id = objectId(req.params)
    const input = organization.parse(req.body)
    return transaction(s.sql, async (db) => {
      const p = await locked(db, user, id, true)
      if ('starred' in input) {
        const result = await db.query(
          `UPDATE idk_projects SET starred=$3 WHERE user_id=$1 AND id=$2 RETURNING ${meta}`,
          [user, id, input.starred],
        )
        return result.rows[0]
      }
      if (p.revision !== input.revision) throw conflict()
      if (input.bucket === 'trash') await requireIdle(db, user, id)
      const result = await db.query(
        `UPDATE idk_projects SET bucket=$3,revision=revision+1,receipt=NULL,receipt_digest=NULL WHERE user_id=$1 AND id=$2 RETURNING ${meta}`,
        [user, id, input.bucket],
      )
      return result.rows[0]
    })
  })
  app.delete('/api/projects/:id', async (req, reply) => {
    const user = await s.requireUser(req)
    const id = objectId(req.params)
    await transaction(s.sql, async (db) => {
      const p = await locked(db, user.id, id, true)
      await requireIdle(db, user.id, id)
      if (p.bucket !== 'trash')
        throw new ApiError(409, 'TRASH_REQUIRED', '프로젝트를 먼저 휴지통으로 옮겨 주세요.')
      const { revision } = z.strictObject({ revision: rev }).parse(req.body)
      if (p.revision !== revision) throw conflict()
      await db.query('DELETE FROM idk_projects WHERE user_id=$1 AND id=$2', [user.id, id])
    })
    return reply.code(204).send()
  })
}
