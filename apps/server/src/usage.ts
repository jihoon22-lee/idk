import type { FastifyInstance } from 'fastify'
import type { Services } from './ports.ts'
import type { ServerConfig } from './config.ts'
import type { UsageReport } from '@idk/contracts'
import { historyUsage } from './history.ts'

type UsageBreakdownRow = {
  key: string
  label: string | null
  runs: number
  input: number
  output: number
  cachedInput: number
  costUsd: number
}

export function usageRoutes(app: FastifyInstance, services: Services, quotas: ServerConfig['quotas']) {
  app.get('/api/usage', async (req) => {
    const user = await services.requireUser(req)
    const sql = services.sql
    const rawPeriod = Number((req.query as { period?: unknown } | undefined)?.period)
    const periodDays = rawPeriod === 7 ? 7 : 30
    const {
      rows: [s],
    } = await sql.query(
      `WITH d AS (SELECT (now() AT TIME ZONE 'UTC')::date AS today)
      SELECT to_char(d.today,'YYYY-MM-DD') AS date,
        coalesce((SELECT count FROM idk_daily_jobs WHERE day=d.today AND user_id=$1),0) AS today,
        (SELECT count(*)::int FROM idk_runs WHERE user_id=$1 AND status IN ('queued','running')) AS active,
        (SELECT count(*)::int FROM idk_runs WHERE user_id=$1 AND status='running') AS running,
        (SELECT count(*)::int FROM idk_projects WHERE user_id=$1 AND bucket<>'trash') AS projects,
        (SELECT count(*)::int FROM idk_checkpoints WHERE user_id=$1) AS checkpoints,
        (SELECT coalesce(sum(size),0)::float8 FROM idk_uploads WHERE user_id=$1) AS uploads
      FROM d`,
      [user.id],
    )
    // One UTC day boundary for the entire response. Older rows may lack a pre-computed projection.
    const [history, summary, byModelQ, byProjectQ] = await Promise.all([
      historyUsage(sql, user.id, s.active),
      sql.query<UsageReport['recent'][number]>(
        `WITH details AS (
        SELECT (created_at AT TIME ZONE 'UTC')::date AS day,status,
          coalesce(overview,idk_run_overview(payload,result)) AS entry FROM idk_runs
        WHERE user_id=$1 AND created_at >= (($2::date-29)::timestamp AT TIME ZONE 'UTC')
          AND created_at < (($2::date+1)::timestamp AT TIME ZONE 'UTC')
      ), rows AS (
        SELECT day,status,(entry#>>'{payload,kind}'='generate') AS generated,
          (entry#>>'{result,usage,input}')::numeric AS input,
          (entry#>>'{result,usage,output}')::numeric AS output,
          (entry#>>'{result,usage,cachedInput}')::numeric AS cached_input,
          (entry#>>'{result,usage,costUsd}')::numeric AS cost
        FROM details
      )
      SELECT to_char(day,'YYYY-MM-DD') AS date,count(*)::int AS total,
        (count(*) FILTER (WHERE generated))::int AS generated,
        coalesce(sum(cost) FILTER (WHERE generated),0)::float8 AS "costUsd",
        (count(cost) FILTER (WHERE generated))::int AS "reportedCost",
        coalesce(sum(input) FILTER (WHERE generated),0)::float8 AS input,
        coalesce(sum(output) FILTER (WHERE generated),0)::float8 AS output,
        coalesce(sum(cached_input) FILTER (WHERE generated),0)::float8 AS "cachedInput",
        (count(*) FILTER (WHERE generated AND input IS NOT NULL AND output IS NOT NULL))::int AS "reportedTokens",
        (count(*) FILTER (WHERE status='succeeded'))::int AS succeeded,
        (count(*) FILTER (WHERE status='failed'))::int AS failed,
        (count(*) FILTER (WHERE status='cancelled'))::int AS cancelled,
        (count(*) FILTER (WHERE status='unknown'))::int AS unknown
        FROM rows GROUP BY day ORDER BY day`,
        [user.id, s.date],
      ),
      sql.query<UsageBreakdownRow>(
        `WITH details AS (
        SELECT coalesce(overview,idk_run_overview(payload,result)) AS entry FROM idk_runs
        WHERE user_id=$1
          AND created_at >= (($2::date - ($3::int - 1))::timestamp AT TIME ZONE 'UTC')
          AND created_at < (($2::date + 1)::timestamp AT TIME ZONE 'UTC')
      ), rows AS (
        SELECT
          coalesce(
            nullif(entry#>>'{payload,provider}',''),
            nullif(entry#>>'{payload,route,provider}',''),
            'unknown'
          ) AS provider,
          coalesce(
            nullif(entry#>>'{result,model}',''),
            nullif(entry#>>'{payload,model}',''),
            nullif(entry#>>'{payload,route,model}',''),
            '모델 미확인'
          ) AS model,
          coalesce((entry#>>'{result,usage,input}')::numeric, 0) AS input,
          coalesce((entry#>>'{result,usage,output}')::numeric, 0) AS output,
          coalesce((entry#>>'{result,usage,cachedInput}')::numeric, 0) AS cached_input,
          coalesce((entry#>>'{result,usage,costUsd}')::numeric, 0) AS cost
        FROM details
        WHERE entry#>>'{payload,kind}' = 'generate'
      )
      SELECT
        CASE WHEN provider = 'unknown' THEN model ELSE provider || '/' || model END AS key,
        model AS label,
        count(*)::int AS runs,
        sum(input)::float8 AS input,
        sum(output)::float8 AS output,
        sum(cached_input)::float8 AS "cachedInput",
        sum(cost)::float8 AS "costUsd"
      FROM rows
      GROUP BY provider, model
      ORDER BY "costUsd" DESC, (sum(input) + sum(output)) DESC, runs DESC
      LIMIT 40`,
        [user.id, s.date, periodDays],
      ),
      sql.query<UsageBreakdownRow>(
        `WITH details AS (
        SELECT r.project_id, p.title, coalesce(r.overview,idk_run_overview(r.payload,r.result)) AS entry
        FROM idk_runs r
        LEFT JOIN idk_projects p ON p.user_id=r.user_id AND p.id=r.project_id
        WHERE r.user_id=$1
          AND r.created_at >= (($2::date - ($3::int - 1))::timestamp AT TIME ZONE 'UTC')
          AND r.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'UTC')
      )
      SELECT
        project_id::text AS key,
        max(title) AS label,
        count(*)::int AS runs,
        coalesce(sum((entry#>>'{result,usage,input}')::numeric), 0)::float8 AS input,
        coalesce(sum((entry#>>'{result,usage,output}')::numeric), 0)::float8 AS output,
        coalesce(sum((entry#>>'{result,usage,cachedInput}')::numeric), 0)::float8 AS "cachedInput",
        coalesce(sum((entry#>>'{result,usage,costUsd}')::numeric), 0)::float8 AS "costUsd"
      FROM details
      WHERE entry#>>'{payload,kind}' = 'generate'
      GROUP BY project_id
      ORDER BY "costUsd" DESC, (coalesce(sum((entry#>>'{result,usage,input}')::numeric),0) + coalesce(sum((entry#>>'{result,usage,output}')::numeric),0)) DESC, runs DESC
      LIMIT 40`,
        [user.id, s.date, periodDays],
      ),
    ])
    const response: UsageReport = {
      date: s.date,
      active: s.active,
      running: s.running,
      today: s.today,
      history,
      uploads: s.uploads,
      projects: s.projects,
      checkpoints: s.checkpoints,
      limits: {
        history: quotas.historyBytes,
        uploads: quotas.attachmentBytes,
        parallel: Math.min(quotas.parallel, quotas.perUserParallel),
        daily: quotas.runsPerDay,
        pending: quotas.pending,
        seconds: Math.min(quotas.maxRunSeconds, 1800),
      },
      recent: summary.rows,
      byModel: byModelQ.rows.map((r) => ({ ...r, label: r.label ?? r.key })),
      byProject: byProjectQ.rows.map((r) => ({ ...r, label: r.label ?? undefined })),
    }
    return response
  })
}
