import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  bindExecution,
  isBillableJobKind,
  jobSchema,
  type ExecutionRequest,
  type Workspace,
  type Payload,
  type Usage,
} from '@idk/contracts'
import type { ServerConfig } from './config.ts'
import { MAX_FILE_BYTES } from './uploads.ts'
import { transaction } from './database.ts'
import { checkHistory, recordHistoryDelta } from './history.ts'
import { ApiError, conflict, tooLarge, isUuid, notFound, overQuota } from './errors.ts'
import type { Run, RunStatus } from './ports.ts'

export type Lease = {
  id: string
  userId: string
  projectId: string
  claim: string
  payload: Payload
}
export type Completion = {
  status: Exclude<RunStatus, 'queued' | 'running'>
  logs: string[]
  result?: unknown
  usage?: Usage
  error?: string
  notCharged?: boolean
}
const submit = z
  .object({
    payload: jobSchema,
    idempotencyKey: z.string().trim().min(1).max(160),
  })
  .strict()
const listQuery = z.object({
  view: z.enum(['all', 'index']).default('all'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

type RunRow = {
  id: string
  project_id: string
  status: Run['status']
  payload: Record<string, unknown>
  result: unknown
  error: string | null
  logs: string[]
  created_at: Date
  updated_at: Date
  cancel_requested: boolean
}

function asRun(row: RunRow): Run {
  return {
    id: row.id,
    projectId: row.project_id,
    status: row.status,
    payload: row.payload,
    ...(row.result !== null ? { result: row.result } : {}),
    ...(row.error ? { error: row.error } : {}),
    logs: row.logs,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    cancelRequested: row.cancel_requested,
  }
}

export const LEASE_MS = 30_000
const leaseInterval = `interval '${LEASE_MS} milliseconds'`

function validUsage(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
}
function measuredTokens(usage?: Usage) {
  const { input, output } = usage ?? {}
  if (validUsage(input) && validUsage(output) && Number.isSafeInteger(input + output)) return input + output
  return null
}
// The project row is locked by enqueue. Binding a build or an apply in this same
// transaction keeps an acknowledged run reachable even if the browser disappears.
async function bindCandidate(db: PoolClient, user: string, project: string, payload: ExecutionRequest) {
  if (payload.kind === 'apply' && !payload.binding) {
    throw new ApiError(400, 'MISSING_BINDING', '원본 반영은 검증된 후보에 연결해야 합니다.')
  }
  if (!payload.binding) return
  const { revision, candidateId } = payload.binding
  const row = await db.query(
    `SELECT state,
      (pg_column_size(state)+coalesce(pg_column_size(catalog),0)+coalesce(pg_column_size(overview),0))::bigint AS row_bytes
     FROM idk_projects WHERE user_id=$1 AND id=$2 AND revision=$3`,
    [user, project, revision],
  )
  const state: Workspace = row.rows[0]?.state
  const oldBytes = Number(row.rows[0]?.row_bytes ?? 0)
  const next = bindExecution(state, payload)
  if (!next) throw conflict()
  const c = state.rounds.find((r) => r.id === state.active)!.candidates.find((c) => c.id === candidateId)!
  if (payload.kind === 'apply' && !c.buildTicket) {
    throw new ApiError(409, 'STALE_BUILD', '빌드와 반영 상태를 먼저 확인하세요.')
  }
  if (c.buildTicket || c.appliedTicket) {
    const previous = await db.query(
      `SELECT status,payload->>'ticket' AS ticket,
      result#>>'{build,buildId}' AS build_id,result#>>'{build,canApply}' AS can_apply
      FROM idk_runs WHERE user_id=$1 AND project_id=$2 AND payload->>'ticket'=ANY($3::text[])`,
      [user, project, [c.buildTicket, c.appliedTicket].filter(Boolean)],
    )
    if (previous.rows.some((r) => r.status === 'queued' || r.status === 'running'))
      throw new ApiError(409, 'ACTIVE_RUNS', '이 후보에서 진행 중인 작업이 있습니다.')
    if (
      payload.kind === 'apply' &&
      (!previous.rows.some(
        (r) =>
          r.ticket === c.buildTicket &&
          r.status === 'succeeded' &&
          r.can_apply === 'true' &&
          r.build_id === payload.buildId,
      ) ||
        previous.rows.some(
          (r) => r.ticket === c.appliedTicket && ['succeeded', 'unknown'].includes(r.status),
        ))
    )
      throw new ApiError(409, 'STALE_BUILD', '빌드와 반영 상태를 먼저 확인하세요.')
  }
  if (payload.kind === 'apply') {
    const dupApply = await db.query(
      `SELECT 1 FROM idk_runs
       WHERE user_id=$1 AND project_id=$2
         AND payload->>'kind'='apply'
         AND payload->>'buildId'=$3
         AND status IN ('queued','running','succeeded','unknown')
       LIMIT 1`,
      [user, project, payload.buildId],
    )
    if (dupApply.rowCount) {
      throw new ApiError(
        409,
        'STALE_BUILD',
        '이미 반영되었거나 진행 중인 빌드입니다. 상태를 먼저 확인하세요.',
      )
    }
  }
  const encoded = JSON.stringify(next)
  if (Buffer.byteLength(encoded) > MAX_FILE_BYTES) throw tooLarge()
  const updated = await db.query(
    `UPDATE idk_projects SET state=$3,revision=revision+1,updated_at=clock_timestamp(),
    receipt=NULL,receipt_digest=NULL WHERE user_id=$1 AND id=$2
    RETURNING (pg_column_size(state)+coalesce(pg_column_size(catalog),0)+coalesce(pg_column_size(overview),0))::bigint AS row_bytes`,
    [user, project, encoded],
  )
  const newBytes = Number(updated.rows[0]?.row_bytes ?? 0)
  await recordHistoryDelta(db, user, { projects: newBytes - oldBytes })
}
const mismatch = () => new ApiError(409, 'IDEMPOTENCY_CONFLICT', '이미 다른 요청에 사용된 실행 키입니다.')
const invalidBudget = (msg: string) => new ApiError(422, 'INVALID_BUDGET', msg)

/** A project row lock held by the caller serializes all reservations inside that project. */
async function reserve(db: PoolClient, project: string, payload: Payload) {
  const { limits, budget, kind, explorationId } = payload
  const billable = isBillableJobKind(kind)
  let tokens: number | null = billable ? (limits.maxTokens ?? null) : 0
  let cost: number | null = billable ? (limits.maxCostUsd ?? null) : 0
  if (kind === 'race') {
    const allHaveTokens = payload.slots.every((s) => typeof s.maxTokens === 'number' && s.maxTokens > 0)
    const allHaveCost = payload.slots.every((s) => typeof s.maxCostUsd === 'number' && s.maxCostUsd > 0)
    tokens = allHaveTokens ? payload.slots.reduce((sum, s) => sum + (s.maxTokens ?? 0), 0) : null
    cost = allHaveCost ? payload.slots.reduce((sum, s) => sum + (s.maxCostUsd ?? 0), 0) : null
  }
  const seconds = limits.timeoutSec
  if (budget) {
    if (budget.scope === 'exploration' && budget.explorationId !== explorationId) {
      throw invalidBudget('탐색 한도의 대상이 일치하지 않습니다.')
    }
    if (budget.maxTokens !== undefined && !Number.isSafeInteger(budget.maxTokens)) {
      throw invalidBudget('토큰 한도는 정수여야 합니다.')
    }
    if (budget.maxTokens !== undefined && tokens === null) {
      throw invalidBudget('토큰 예산을 설정하려면 개별 실행의 토큰 한도가 필요합니다.')
    }
    if (budget.maxCostUsd !== undefined && cost === null) {
      throw invalidBudget('비용 예산을 설정하려면 개별 실행의 비용 한도가 필요합니다.')
    }
    // Reservations consume the full per-run cap until the provider confirms actual usage.
    // Do not turn a failed call with uncertain charges into free budget.
    const r = await db.query(
      `
      SELECT
        count(tokens_reserved)=count(*) AND coalesce(sum(tokens_reserved),0)+$3::numeric <= $4 AS tokens,
        count(cost_reserved)=count(*) AND coalesce(sum(cost_reserved),0)+$5::numeric <= $6 AS cost,
        coalesce(sum(seconds_reserved),0)+$7::numeric <= $8 AS seconds
      FROM idk_runs WHERE project_id=$1 AND ($2::text IS NULL OR exploration_id=$2)`,
      [
        project,
        budget.scope === 'exploration' ? explorationId : null,
        tokens,
        budget.maxTokens ?? null,
        cost,
        budget.maxCostUsd ?? null,
        seconds,
        budget.maxSeconds ?? null,
      ],
    )
    if (budget.maxTokens !== undefined && !r.rows[0].tokens) {
      throw overQuota('이전 토큰 사용량을 확인할 수 없거나 설정한 토큰 예산을 초과합니다.')
    }
    if (budget.maxCostUsd !== undefined && !r.rows[0].cost) {
      throw overQuota('이전 비용을 확인할 수 없거나 설정한 비용 예산을 초과합니다.')
    }
    if (budget.maxSeconds !== undefined && !r.rows[0].seconds) {
      throw overQuota('사용한 시간과 예약 시간을 합하면 실행 시간 한도를 초과합니다.')
    }
  }
  return { tokens, cost, seconds }
}

export class Jobs {
  private db: Pool
  private quotas: ServerConfig['quotas']
  constructor(db: Pool, quotas: ServerConfig['quotas']) {
    this.db = db
    this.quotas = quotas
  }

  async get(user: string, id: string): Promise<Run> {
    if (!isUuid(id)) throw notFound()
    const q = await this.db.query('SELECT * FROM idk_runs WHERE user_id=$1 AND id=$2', [user, id])
    if (!q.rowCount) throw notFound()
    return asRun(q.rows[0])
  }

  async list(user: string, project: string, params: unknown) {
    const { cursor, limit, view } = listQuery.parse(params)
    if (cursor !== undefined && !isUuid(cursor)) throw notFound()
    const p = await this.db.query(
      "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [user, project],
    )
    if (!p.rowCount) throw notFound()
    if (view === 'index') {
      // Old rows are projected on demand. New runs have a compact, precomputed description.
      const page = await this.db.query(
        `SELECT id,project_id,status,created_at,updated_at,cancel_requested,left(error,400) AS error,
          coalesce(overview,idk_run_overview(payload,result)) AS summary
        FROM idk_runs WHERE user_id=$1 AND project_id=$2
        AND ($3::uuid IS NULL OR (created_at,id) < (
          SELECT created_at,id FROM idk_runs WHERE user_id=$1 AND project_id=$2 AND id=$3))
        ORDER BY created_at DESC,id DESC LIMIT $4`,
        [user, project, cursor ?? null, limit + 1],
      )
      const runs = page.rows.slice(0, limit).map(({ summary, ...row }) => ({
        ...asRun({ ...row, payload: summary.payload, result: summary.result, logs: [] }),
        deferred: true,
        caption: summary.title,
        abstract: summary.summary,
      }))
      return { runs, nextCursor: page.rows.length > limit ? runs.at(-1)?.id : undefined }
    }
    const q = await this.db.query(
      `WITH candidates AS MATERIALIZED (
      SELECT id,created_at,
        coalesce(
          size_bytes,
          octet_length(payload::text)+coalesce(octet_length(result::text),0)+octet_length(logs::text)
        ) AS bytes
      FROM idk_runs WHERE user_id=$1 AND project_id=$2
      AND ($3::uuid IS NULL OR (created_at,id) < (
        SELECT created_at,id FROM idk_runs WHERE user_id=$1 AND project_id=$2 AND id=$3))
      ORDER BY created_at DESC,id DESC LIMIT $4
    ), page AS (
      SELECT id,coalesce(sum(bytes) OVER (ORDER BY created_at DESC,id DESC
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS previous_bytes,
        count(*) OVER () AS page_count
      FROM candidates
    ) SELECT r.*,page.page_count FROM page JOIN idk_runs r ON r.id=page.id
      WHERE page.previous_bytes<$5 ORDER BY r.created_at DESC,r.id DESC LIMIT $6`,
      [user, project, cursor ?? null, limit + 1, 12 * 1024 * 1024, limit],
    )
    const runs = q.rows.map(asRun)
    const nextCursor = q.rows.length < Number(q.rows[0]?.page_count ?? 0) ? runs.at(-1)?.id : undefined
    return { runs, nextCursor }
  }

  async enqueue(user: string, project: string, body: unknown): Promise<Run> {
    const { payload, idempotencyKey } = submit.parse(body)
    const serialized = JSON.stringify(payload)
    return transaction(this.db, async (db) => {
      // Lock in user, then project order. Independent HTTP retries never spend twice.
      await db.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [user])
      const p = await db.query(
        "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash' FOR UPDATE",
        [user, project],
      )
      if (!p.rowCount) throw notFound()
      const existing = await db.query(
        `SELECT *, payload=$4::jsonb AS same FROM idk_runs
       WHERE user_id=$1 AND project_id=$2 AND (idempotency_key=$3 OR payload->>'ticket'=$5)
       LIMIT 2`,
        [user, project, idempotencyKey, serialized, payload.ticket],
      )
      if (existing.rowCount) {
        if (existing.rowCount !== 1 || !existing.rows[0].same) throw mismatch()
        return asRun(existing.rows[0])
      }
      if (payload.kind === 'build' || payload.kind === 'apply')
        await bindCandidate(db, user, project, payload)
      if (payload.kind === 'publish') {
        const dupPublish = await db.query(
          `SELECT 1 FROM idk_runs
           WHERE user_id=$1 AND project_id=$2
             AND payload->>'kind'='publish'
             AND payload->>'buildId'=$3
             AND payload->>'channel'=$4
             AND status IN ('queued','running','succeeded','unknown')
           LIMIT 1`,
          [user, project, payload.buildId, payload.channel],
        )
        if (dupPublish.rowCount) {
          throw new ApiError(
            409,
            'DUPLICATE_PUBLISH',
            '이 빌드는 이미 해당 대상에 게시되었거나 진행 중입니다. 상태를 먼저 확인하세요.',
          )
        }
      }
      if (payload.limits.timeoutSec > this.quotas.maxRunSeconds) {
        throw overQuota(`실행 시간은 최대 ${this.quotas.maxRunSeconds}초입니다.`)
      }
      const active = await db.query(
        "SELECT count(*)::int AS n FROM idk_runs WHERE user_id=$1 AND status IN ('queued','running')",
        [user],
      )
      if (active.rows[0].n >= this.quotas.pending)
        throw overQuota('대기 중인 실행이 많습니다. 기존 실행이 끝난 뒤 다시 시도하세요.')
      const { tokens, cost, seconds } = await reserve(db, project, payload)
      const charged = await db.query(
        `INSERT INTO idk_daily_jobs AS d(user_id,day,count)
        VALUES($1,(now() AT TIME ZONE 'UTC')::date,1)
        ON CONFLICT(user_id,day) DO UPDATE SET count=d.count+1 WHERE d.count<$2`,
        [user, this.quotas.runsPerDay],
      )
      if (!charged.rowCount) throw overQuota('일일 실행 한도를 초과했습니다.')
      if (payload.kind === 'build' && payload.location === 'cloud' && payload.via === 'server') {
        if (!payload.cloudConsent)
          throw new ApiError(422, 'CLOUD_CONSENT', '클라우드 전송과 실행을 먼저 확인하세요.')
        const cloud = await db.query(
          `INSERT INTO idk_cloud_usage AS used(day,seconds_reserved)
          SELECT (now() AT TIME ZONE 'UTC')::date,$1::bigint WHERE $1::bigint<=$2::bigint
          ON CONFLICT(day) DO UPDATE SET seconds_reserved=used.seconds_reserved+excluded.seconds_reserved
          WHERE used.seconds_reserved+excluded.seconds_reserved<=$2::bigint`,
          [this.quotas.sandboxSeconds, this.quotas.cloudSecondsPerDay],
        )
        if (!cloud.rowCount)
          throw overQuota('서버의 일일 클라우드 실행 예산이 소진됐습니다. 개인 실행기를 선택할 수 있습니다.')
      }
      const q = await db.query(
        `INSERT INTO idk_runs(id,user_id,project_id,idempotency_key,payload,exploration_id,
        tokens_reserved,cost_reserved,seconds_reserved) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [
          randomUUID(),
          user,
          project,
          idempotencyKey,
          serialized,
          payload.explorationId,
          tokens,
          cost,
          seconds,
        ],
      )
      await checkHistory(db, user, this.quotas.historyBytes, {
        kind: 'run',
        id: q.rows[0].id,
        bytes: Buffer.byteLength(serialized),
      })
      return asRun(q.rows[0])
    })
  }

  async cancel(user: string, id: string) {
    const cancelled = await transaction(this.db, async (db) => {
      const q = await db.query(
        `UPDATE idk_runs SET
        status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END,
        cancel_requested=true,updated_at=clock_timestamp(),
        tokens_reserved=CASE WHEN status='queued' THEN 0 ELSE tokens_reserved END,
        cost_reserved=CASE WHEN status='queued' THEN 0 ELSE cost_reserved END,
        seconds_reserved=CASE WHEN status='queued' THEN 0 ELSE seconds_reserved END
        WHERE user_id=$1 AND id=$2 AND status IN ('queued','running')
        RETURNING *,
          (coalesce(pg_column_size(result),0)+pg_column_size(logs)+coalesce(pg_column_size(error),0))::bigint AS terminal_extra`,
        [user, id],
      )
      if (!q.rowCount) return undefined
      const row = q.rows[0]
      if (row.status === 'cancelled') {
        const payload = row.payload as Payload | undefined
        if (payload?.kind === 'build' && payload.location === 'cloud' && payload.via === 'server') {
          await db.query(
            `UPDATE idk_cloud_usage
             SET seconds_reserved = greatest(0, seconds_reserved - $2::bigint)
             WHERE day = ($1::timestamptz AT TIME ZONE 'UTC')::date`,
            [row.created_at, this.quotas.sandboxSeconds],
          )
        }
        await recordHistoryDelta(db, user, { runs: Number(row.terminal_extra ?? 0) })
      }
      return asRun(row)
    })
    return cancelled ?? this.get(user, id)
  }

  async claim(instanceId?: string): Promise<Lease | undefined> {
    return transaction(this.db, async (db) => {
      // Serialize the short capacity check, including across multiple server processes.
      const lock = await db.query("SELECT pg_try_advisory_xact_lock(hashtext('idk.claim')) AS held")
      if (!lock.rows[0].held) return undefined
      const reaped = await db.query(
        `UPDATE idk_runs SET status='unknown', updated_at=clock_timestamp(),
        error='실행기 연결이 중단되어 결과를 확인할 수 없습니다. 작업은 자동 재실행되지 않습니다.',
        claimed_by=NULL,lease_until=NULL WHERE status='running' AND lease_until<=clock_timestamp()
        RETURNING user_id,
          (coalesce(pg_column_size(result),0)+pg_column_size(logs)+coalesce(pg_column_size(error),0))::bigint AS terminal_extra`,
      )
      if (reaped.rowCount) {
        const byUser = new Map<string, number>()
        for (const row of reaped.rows) {
          byUser.set(row.user_id, (byUser.get(row.user_id) ?? 0) + Number(row.terminal_extra ?? 0))
        }
        for (const [uid, added] of Array.from(byUser.entries()).sort(([a], [b]) => a.localeCompare(b))) {
          await recordHistoryDelta(db, uid, { runs: added })
        }
      }
      const claim = randomUUID()
      const q = await db.query(
        `WITH candidate AS (
        SELECT id FROM idk_runs r WHERE r.status='queued'
        AND ($4::text IS NULL OR r.payload->>'via' <> 'runner'
          OR EXISTS (SELECT 1 FROM idk_runners rn WHERE rn.user_id = r.user_id AND rn.connected_instance = $4)
          OR NOT EXISTS (SELECT 1 FROM idk_runners rn WHERE rn.user_id = r.user_id AND rn.connected_instance IS NOT NULL))
        AND (SELECT count(*) FROM idk_runs WHERE status='running') < $2
        AND (SELECT count(*) FROM idk_runs WHERE status='running' AND user_id=r.user_id) < $3
        ORDER BY created_at ASC,id ASC LIMIT 1 FOR UPDATE SKIP LOCKED
      ) UPDATE idk_runs j SET status='running',claimed_by=$1,lease_until=clock_timestamp()+${leaseInterval},
        started_at=clock_timestamp(),updated_at=clock_timestamp() FROM candidate c WHERE j.id=c.id
        RETURNING j.id, j.project_id AS "projectId",j.user_id AS "userId",j.payload`,
        [claim, this.quotas.parallel, this.quotas.perUserParallel, instanceId ?? null],
      )
      return q.rowCount ? { ...q.rows[0], claim } : undefined
    })
  }

  async heartbeat(lease: Lease, logs?: string[]) {
    const q =
      logs === undefined
        ? await this.db.query(
            `UPDATE idk_runs SET lease_until=clock_timestamp()+${leaseInterval}
            WHERE id=$1 AND status='running' AND claimed_by=$2 AND lease_until>clock_timestamp()
            RETURNING cancel_requested`,
            [lease.id, lease.claim],
          )
        : await this.db.query(
            `UPDATE idk_runs SET lease_until=clock_timestamp()+${leaseInterval},
            logs=$3::text[],updated_at=clock_timestamp()
            WHERE id=$1 AND status='running' AND claimed_by=$2 AND lease_until>clock_timestamp()
            RETURNING cancel_requested`,
            [lease.id, lease.claim, logs],
          )
    return q.rowCount ? (q.rows[0].cancel_requested ? 'cancel' : 'continue') : 'lost'
  }

  async requeue(lease: Lease) {
    const q = await this.db.query(
      `UPDATE idk_runs
       SET status='queued', claimed_by=NULL, lease_until=NULL, started_at=NULL, updated_at=clock_timestamp()
       WHERE id=$1 AND status='running' AND claimed_by=$2`,
      [lease.id, lease.claim],
    )
    return Boolean(q.rowCount)
  }

  async finish(lease: Lease, completion: Completion) {
    const { status, logs, error, usage, result, notCharged } = completion
    // Only release reservations when failure/cancellation occurred strictly before contacting an external provider.
    const release = Boolean(notCharged && (status === 'failed' || status === 'cancelled'))
    const tokens = release ? 0 : measuredTokens(usage)
    const cost = release ? 0 : validUsage(usage?.costUsd) ? usage.costUsd : null
    return transaction(this.db, async (db) => {
      const prev = await db.query(
        `SELECT (pg_column_size(payload)+coalesce(pg_column_size(overview),0))::bigint AS old_bytes
        FROM idk_runs
        WHERE id=$1 AND status='running' AND claimed_by=$2 AND lease_until>clock_timestamp()
        FOR UPDATE`,
        [lease.id, lease.claim],
      )
      if (!prev.rowCount) return false
      const oldBytes = Number(prev.rows[0].old_bytes ?? 0)
      const q = await db.query(
        `UPDATE idk_runs SET status=$3,logs=$4,
        error=$5,result=$6,claimed_by=NULL,lease_until=NULL,updated_at=clock_timestamp(),
        tokens_reserved=coalesce($7,tokens_reserved),cost_reserved=coalesce($8,cost_reserved),
        seconds_reserved=ceil(greatest(0,extract(epoch FROM clock_timestamp()-started_at)))::integer
        WHERE id=$1 AND status='running' AND claimed_by=$2 AND lease_until>clock_timestamp()
        RETURNING (
          pg_column_size(payload)+coalesce(pg_column_size(overview),0)+
          coalesce(pg_column_size(result),0)+pg_column_size(logs)+coalesce(pg_column_size(error),0)
        )::bigint AS new_bytes`,
        [
          lease.id,
          lease.claim,
          status,
          logs,
          error ?? null,
          result === undefined ? null : JSON.stringify(result),
          tokens,
          cost,
        ],
      )
      if (!q.rowCount) return false
      const newBytes = Number(q.rows[0].new_bytes ?? 0)
      await recordHistoryDelta(db, lease.userId, { runs: newBytes - oldBytes })
      return true
    })
  }
}
