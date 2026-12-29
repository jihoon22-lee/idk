import type { Pool, PoolClient } from 'pg'
import { overQuota } from './errors.ts'

export const MAX_RESULT_BYTES = 12 * 1024 ** 2
// Reserve room for a result, bounded logs and an error for each unfinished request.
export const RUN_RESERVATION = MAX_RESULT_BYTES + 384 * 1024

export type UserUsage = {
  projectsBytes: number
  checkpointsBytes: number
  runsBytes: number
}

export type HistoryDelta = {
  projects?: number
  checkpoints?: number
  runs?: number
}

export type Admission = {
  kind: 'project' | 'checkpoint' | 'run'
  id: string
  bytes: number
  previousBytes?: number
}

function toUsage(row: Record<string, unknown>): UserUsage {
  return {
    projectsBytes: Number(row.projects_bytes ?? 0),
    checkpointsBytes: Number(row.checkpoints_bytes ?? 0),
    runsBytes: Number(row.runs_bytes ?? 0),
  }
}

export async function reconcileUserUsage(
  db: Pool | PoolClient,
  user: string,
  overwrite = true,
): Promise<UserUsage> {
  const onConflict = overwrite
    ? `ON CONFLICT (user_id) DO UPDATE SET
       projects_bytes = excluded.projects_bytes,
       checkpoints_bytes = excluded.checkpoints_bytes,
       runs_bytes = excluded.runs_bytes,
       updated_at = now()`
    : 'ON CONFLICT (user_id) DO NOTHING'
  const result = await db.query(
    `INSERT INTO idk_user_usage (user_id, projects_bytes, checkpoints_bytes, runs_bytes, updated_at)
     VALUES (
       $1,
       (SELECT coalesce(sum(pg_column_size(state) + coalesce(pg_column_size(catalog), 0) + coalesce(pg_column_size(overview), 0)), 0)::bigint
          FROM idk_projects WHERE user_id = $1),
       (SELECT coalesce(sum(pg_column_size(state)), 0)::bigint
          FROM idk_checkpoints WHERE user_id = $1),
       (SELECT coalesce(sum(
          pg_column_size(payload) + coalesce(pg_column_size(overview), 0) +
          CASE WHEN status IN ('queued', 'running') THEN 0
          ELSE coalesce(pg_column_size(result), 0) + pg_column_size(logs) + coalesce(pg_column_size(error), 0) END
        ), 0)::bigint
          FROM idk_runs WHERE user_id = $1),
       now()
     )
     ${onConflict}
     RETURNING projects_bytes, checkpoints_bytes, runs_bytes`,
    [user],
  )
  if (result.rowCount) return toUsage(result.rows[0])
  const current = await db.query(
    'SELECT projects_bytes, checkpoints_bytes, runs_bytes FROM idk_user_usage WHERE user_id = $1',
    [user],
  )
  return current.rowCount ? toUsage(current.rows[0]) : { projectsBytes: 0, checkpointsBytes: 0, runsBytes: 0 }
}

export async function recordHistoryDelta(
  db: Pool | PoolClient,
  user: string,
  delta: HistoryDelta,
): Promise<UserUsage | undefined> {
  const dp = Math.trunc(delta.projects ?? 0)
  const dc = Math.trunc(delta.checkpoints ?? 0)
  const dr = Math.trunc(delta.runs ?? 0)
  if (dp === 0 && dc === 0 && dr === 0) return undefined
  const updated = await db.query(
    `UPDATE idk_user_usage
     SET projects_bytes = greatest(0, projects_bytes + $2::bigint),
         checkpoints_bytes = greatest(0, checkpoints_bytes + $3::bigint),
         runs_bytes = greatest(0, runs_bytes + $4::bigint),
         updated_at = now()
     WHERE user_id = $1
     RETURNING projects_bytes, checkpoints_bytes, runs_bytes`,
    [user, dp, dc, dr],
  )
  if (updated.rowCount) return toUsage(updated.rows[0])
  return reconcileUserUsage(db, user)
}

async function singleRowSize(
  db: PoolClient,
  user: string,
  kind: Admission['kind'],
  id: string,
): Promise<{ primaryBytes: number; rowBytes: number }> {
  if (kind === 'project') {
    const q = await db.query(
      `SELECT pg_column_size(state)::bigint AS primary_bytes,
        (pg_column_size(state) + coalesce(pg_column_size(catalog), 0) + coalesce(pg_column_size(overview), 0))::bigint AS row_bytes
       FROM idk_projects WHERE user_id = $1 AND id = $2`,
      [user, id],
    )
    return {
      primaryBytes: Number(q.rows[0]?.primary_bytes ?? 0),
      rowBytes: Number(q.rows[0]?.row_bytes ?? 0),
    }
  }
  if (kind === 'checkpoint') {
    const q = await db.query(
      `SELECT pg_column_size(state)::bigint AS primary_bytes,
        pg_column_size(state)::bigint AS row_bytes
       FROM idk_checkpoints WHERE user_id = $1 AND id = $2`,
      [user, id],
    )
    return {
      primaryBytes: Number(q.rows[0]?.primary_bytes ?? 0),
      rowBytes: Number(q.rows[0]?.row_bytes ?? 0),
    }
  }
  const q = await db.query(
    `SELECT pg_column_size(payload)::bigint AS primary_bytes,
      (pg_column_size(payload) + coalesce(pg_column_size(overview), 0) +
       CASE WHEN status IN ('queued', 'running') THEN 0
       ELSE coalesce(pg_column_size(result), 0) + pg_column_size(logs) + coalesce(pg_column_size(error), 0) END)::bigint AS row_bytes
     FROM idk_runs WHERE user_id = $1 AND id = $2`,
    [user, id],
  )
  return {
    primaryBytes: Number(q.rows[0]?.primary_bytes ?? 0),
    rowBytes: Number(q.rows[0]?.row_bytes ?? 0),
  }
}

/** Call after writing, inside the transaction holding the user row lock. Maintains
 * idk_user_usage incrementally without scanning all three tables. The uncompressed JSON
 * size is a lower bound at admission even when PostgreSQL compressed the stored value.
 * Failure rolls back both the write and the usage update. */
export async function checkHistory(db: PoolClient, user: string, capacity: number, incoming: Admission) {
  const { primaryBytes, rowBytes } = await singleRowSize(db, user, incoming.kind, incoming.id)
  const delta = rowBytes - (incoming.previousBytes ?? 0)
  const deltaSpec: HistoryDelta =
    incoming.kind === 'project'
      ? { projects: delta }
      : incoming.kind === 'checkpoint'
        ? { checkpoints: delta }
        : { runs: delta }

  let usage: UserUsage
  if (delta === 0) {
    const existing = await db.query(
      'SELECT projects_bytes, checkpoints_bytes, runs_bytes FROM idk_user_usage WHERE user_id = $1',
      [user],
    )
    usage = existing.rowCount ? toUsage(existing.rows[0]) : await reconcileUserUsage(db, user)
  } else {
    usage = (await recordHistoryDelta(db, user, deltaSpec))!
  }

  const active = await db.query(
    "SELECT count(*)::int AS n FROM idk_runs WHERE user_id = $1 AND status IN ('queued', 'running')",
    [user],
  )
  const lowerBoundExtra = Math.max(0, incoming.bytes - primaryBytes)
  const used =
    usage.projectsBytes +
    usage.checkpointsBytes +
    usage.runsBytes +
    Number(active.rows[0].n) * RUN_RESERVATION +
    lowerBoundExtra
  if (used > capacity) {
    throw overQuota(
      '프로젝트와 실행 이력의 저장 한도를 초과했습니다. 진행 중인 실행이 끝나면 다시 시도하거나 불필요한 프로젝트를 정리해 주세요.',
    )
  }
}

export async function historyUsage(db: Pool | PoolClient, user: string, activeRuns?: number) {
  const existing = await db.query(
    'SELECT projects_bytes, checkpoints_bytes, runs_bytes FROM idk_user_usage WHERE user_id = $1',
    [user],
  )
  const usage = existing.rowCount ? toUsage(existing.rows[0]) : await reconcileUserUsage(db, user, false)
  const active =
    activeRuns ??
    Number(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM idk_runs WHERE user_id = $1 AND status IN ('queued', 'running')",
          [user],
        )
      ).rows[0].n,
    )
  return usage.projectsBytes + usage.checkpointsBytes + usage.runsBytes + active * RUN_RESERVATION
}
