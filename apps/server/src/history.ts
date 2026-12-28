import type { Pool, PoolClient } from 'pg'
import { overQuota } from './errors.ts'

export const MAX_RESULT_BYTES = 12 * 1024 ** 2
// Reserve room for a result, bounded logs and an error for each unfinished request.
export const RUN_RESERVATION = MAX_RESULT_BYTES + 384 * 1024

type Admission = { kind: 'project' | 'checkpoint' | 'run'; id: string; bytes: number }

/** Call after writing, inside the transaction holding the user row lock. Count the new
 * row and its generated search data. The uncompressed JSON size is a lower bound at
 * admission even when PostgreSQL compressed the stored value. Failure rolls back the write. */
export async function checkHistory(db: PoolClient, user: string, capacity: number, incoming: Admission) {
  const used = await historyUsage(db, user, incoming)
  if (used > capacity) {
    throw overQuota(
      '프로젝트와 실행 이력의 저장 한도를 초과했습니다. 진행 중인 실행이 끝나면 다시 시도하거나 불필요한 프로젝트를 정리해 주세요.',
    )
  }
}

export async function historyUsage(db: Pool | PoolClient, user: string, incoming?: Admission) {
  const query = await db.query(
    `SELECT
    (SELECT coalesce(sum(greatest(pg_column_size(state),CASE WHEN id=$2::uuid THEN $5::integer END)
        +coalesce(pg_column_size(catalog),0)+coalesce(pg_column_size(overview),0)),0)
      FROM idk_projects WHERE user_id=$1) +
    (SELECT coalesce(sum(greatest(pg_column_size(state),CASE WHEN id=$3::uuid THEN $5::integer END)),0)
      FROM idk_checkpoints WHERE user_id=$1) +
    (SELECT coalesce(sum(greatest(pg_column_size(payload),CASE WHEN id=$4::uuid THEN $5::integer END)
        +coalesce(pg_column_size(overview),0) +
        CASE WHEN status IN ('queued','running') THEN $6::integer
        ELSE coalesce(pg_column_size(result),0)+pg_column_size(logs)+coalesce(pg_column_size(error),0) END),0)
      FROM idk_runs WHERE user_id=$1) AS reserved`,
    [
      user,
      incoming?.kind === 'project' ? incoming.id : null,
      incoming?.kind === 'checkpoint' ? incoming.id : null,
      incoming?.kind === 'run' ? incoming.id : null,
      incoming?.bytes ?? 0,
      RUN_RESERVATION,
    ],
  )
  return Number(query.rows[0].reserved)
}
