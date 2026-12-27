import type { Pool, PoolClient } from 'pg'
import { overQuota } from './errors.ts'

export const MAX_RESULT_BYTES = 12 * 1024 ** 2
// Reserve room for a result, bounded logs and an error for each unfinished request.
export const RUN_RESERVATION = MAX_RESULT_BYTES + 384 * 1024

/** Caller holds the user's row lock. Count stored values, excluding the snapshot being replaced.
 * Pending jobs hold their full reservation until completion. No cleanup by silent truncation. */
export async function checkHistory(
  db: PoolClient,
  user: string,
  capacity: number,
  bytes: number,
  replacing?: string,
) {
  const used = await historyUsage(db, user, replacing)
  if (used + bytes > capacity) {
    throw overQuota(
      '프로젝트와 실행 이력의 저장 한도를 초과했습니다. 진행 중인 실행이 끝나면 다시 시도하거나 불필요한 프로젝트를 정리해 주세요.',
    )
  }
}

export async function historyUsage(db: Pool | PoolClient, user: string, replacing?: string) {
  const query = await db.query(
    `SELECT
    (SELECT coalesce(sum(pg_column_size(state)+coalesce(pg_column_size(catalog),0)),0) FROM idk_projects
      WHERE user_id=$1 AND id IS DISTINCT FROM $2::uuid) +
    (SELECT coalesce(sum(pg_column_size(state)),0) FROM idk_checkpoints WHERE user_id=$1) +
    (SELECT coalesce(sum(pg_column_size(payload)+coalesce(pg_column_size(overview),0) +
        CASE WHEN status IN ('queued','running') THEN $3::integer
        ELSE coalesce(pg_column_size(result),0)+pg_column_size(logs)+coalesce(pg_column_size(error),0) END),0)
      FROM idk_runs WHERE user_id=$1) AS reserved`,
    [user, replacing ?? null, RUN_RESERVATION],
  )
  return Number(query.rows[0].reserved)
}
