import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  artifactSchema,
  idkVotesV1Schema,
  mcpScopeSchema,
  type ExternalBallotSummary,
  type McpScope,
  type McpTokenSummary,
  type Workspace,
} from '@idk/contracts'
import { transaction } from './database.ts'
import { ApiError, notFound, objectId } from './errors.ts'
import type { Services } from './ports.ts'

const createTokenSchema = z.strictObject({
  label: z.string().trim().min(1).max(80),
  scopes: z.array(mcpScopeSchema).min(1).max(3),
})

const importBallotSchema = z.strictObject({
  expectedBallotId: z.string().min(1).max(120),
  expectedDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  votes: idkVotesV1Schema,
})

const submitCandidateSchema = z.strictObject({
  angle: z.string().trim().min(1).max(200).optional(),
  artifact: artifactSchema,
})

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function constantTimeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex')
  const bufB = Buffer.from(b, 'hex')
  if (bufA.length !== bufB.length || bufA.length === 0) return false
  return timingSafeEqual(bufA, bufB)
}

type TokenRecord = {
  id: string
  user_id: string
  project_id: string
  scopes: McpScope[]
  digest: string
}

async function requireMcpToken(
  req: FastifyRequest,
  services: Services,
  requiredScope: McpScope,
): Promise<TokenRecord> {
  const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
  const match = /^Bearer\s+(idkm_[a-f0-9]{48})$/.exec(header.trim())
  if (!match?.[1]) {
    throw new ApiError(401, 'UNAUTHORIZED', '유효한 idk-mcp 토큰이 필요합니다.')
  }
  const digest = hashToken(match[1])
  const row = await services.sql.query<TokenRecord>(
    `SELECT id, user_id, project_id, scopes, digest
     FROM idk_mcp_tokens
     WHERE digest=$1 AND revoked_at IS NULL`,
    [digest],
  )
  const record = row.rows[0]
  if (!record || !constantTimeEqualHex(record.digest, digest)) {
    throw new ApiError(401, 'UNAUTHORIZED', '유효하지 않거나 폐기된 idk-mcp 토큰입니다.')
  }
  if (!record.scopes.includes(requiredScope)) {
    throw new ApiError(403, 'FORBIDDEN', `필요한 권한(${requiredScope})이 없습니다.`)
  }
  await services.sql.query('UPDATE idk_mcp_tokens SET last_used_at=now() WHERE id=$1', [record.id])
  return record
}

/**
 * Wave 4 Interoperability routes (Migration v16):
 * - External blind ballot import & listing (NEVER overwrites personal pairReview)
 * - Project-scoped idk-mcp tokens (SHA-256 digest only, single-display secret)
 * - Least-privilege /api/mcp/* endpoints (0 LLM cost, no cross-project/key/publish access)
 */
export function interopRoutes(app: FastifyInstance, services: Services) {
  // --- External Blind Ballots ---
  app.get('/api/projects/:id/ballots', async (req) => {
    const user = await services.requireUser(req)
    const projectId = objectId(req.params)
    const owned = await services.sql.query(
      "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [user.id, projectId],
    )
    if (!owned.rowCount) throw notFound()
    const rows = await services.sql.query<{
      id: string
      ballot_id: string
      ballot_digest: string
      voter_alias: string
      answers: unknown[]
      submitted_at: Date
    }>(
      `SELECT id, ballot_id, ballot_digest, voter_alias, answers, submitted_at
       FROM idk_external_ballots
       WHERE user_id=$1 AND project_id=$2
       ORDER BY submitted_at DESC
       LIMIT 200`,
      [user.id, projectId],
    )
    const ballots: ExternalBallotSummary[] = rows.rows.map((r) => ({
      id: r.id,
      ballotId: r.ballot_id,
      ballotDigest: r.ballot_digest,
      voterAlias: r.voter_alias,
      submittedAt: r.submitted_at.toISOString(),
      answerCount: Array.isArray(r.answers) ? r.answers.length : 0,
    }))
    return { ballots }
  })

  app.post('/api/projects/:id/ballots/import', async (req, reply) => {
    const user = await services.requireUser(req)
    const projectId = objectId(req.params)
    const parsed = importBallotSchema.safeParse(req.body)
    if (!parsed.success) {
      throw new ApiError(400, 'BAD_REQUEST', '투표 파일 형식을 확인하세요.')
    }
    const { expectedBallotId, expectedDigest, votes } = parsed.data
    if (votes.ballotId !== expectedBallotId || votes.ballotDigest !== expectedDigest) {
      throw new ApiError(422, 'BALLOT_DIGEST_MISMATCH', 'ballotId 또는 ballotDigest가 일치하지 않습니다.')
    }
    const owned = await services.sql.query(
      "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [user.id, projectId],
    )
    if (!owned.rowCount) throw notFound()
    const alias = (votes.voterAlias ?? 'anon').slice(0, 80)
    const id = randomUUID()
    const res = await services.sql.query<{
      id: string
      ballot_id: string
      ballot_digest: string
      voter_alias: string
      submitted_at: Date
    }>(
      `INSERT INTO idk_external_ballots(id, user_id, project_id, ballot_id, ballot_digest, voter_alias, answers, submitted_at)
       VALUES($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)
       ON CONFLICT (project_id, ballot_id, voter_alias)
       DO UPDATE SET answers=EXCLUDED.answers, submitted_at=EXCLUDED.submitted_at
       RETURNING id, ballot_id, ballot_digest, voter_alias, submitted_at`,
      [
        id,
        user.id,
        projectId,
        votes.ballotId,
        votes.ballotDigest,
        alias,
        JSON.stringify(votes.answers),
        votes.submittedAt,
      ],
    )
    const row = res.rows[0]!
    return reply.code(201).send({
      ballot: {
        id: row.id,
        ballotId: row.ballot_id,
        ballotDigest: row.ballot_digest,
        voterAlias: row.voter_alias,
        submittedAt: row.submitted_at.toISOString(),
        answerCount: votes.answers.length,
      } satisfies ExternalBallotSummary,
    })
  })

  // --- Project-scoped idk-mcp tokens ---
  app.get('/api/projects/:id/mcp-tokens', async (req) => {
    const user = await services.requireUser(req)
    const projectId = objectId(req.params)
    const owned = await services.sql.query(
      "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [user.id, projectId],
    )
    if (!owned.rowCount) throw notFound()
    const rows = await services.sql.query<{
      id: string
      project_id: string
      label: string
      scopes: McpScope[]
      created_at: Date
      last_used_at: Date | null
      revoked_at: Date | null
    }>(
      `SELECT id, project_id, label, scopes, created_at, last_used_at, revoked_at
       FROM idk_mcp_tokens
       WHERE user_id=$1 AND project_id=$2
       ORDER BY created_at DESC`,
      [user.id, projectId],
    )
    const tokens: McpTokenSummary[] = rows.rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      label: r.label,
      scopes: r.scopes,
      createdAt: r.created_at.toISOString(),
      ...(r.last_used_at ? { lastUsedAt: r.last_used_at.toISOString() } : {}),
      ...(r.revoked_at ? { revokedAt: r.revoked_at.toISOString() } : {}),
    }))
    return { tokens }
  })

  app.post('/api/projects/:id/mcp-tokens', async (req, reply) => {
    const user = await services.requireUser(req)
    const projectId = objectId(req.params)
    const parsed = createTokenSchema.safeParse(req.body)
    if (!parsed.success) throw new ApiError(400, 'BAD_REQUEST', '토큰 이름과 권한 범위를 확인하세요.')
    const owned = await services.sql.query(
      "SELECT 1 FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [user.id, projectId],
    )
    if (!owned.rowCount) throw notFound()
    const id = randomUUID()
    const rawToken = `idkm_${randomBytes(24).toString('hex')}`
    const digest = hashToken(rawToken)
    const scopes = [...new Set(parsed.data.scopes)]
    const inserted = await services.sql.query<{ created_at: Date }>(
      `INSERT INTO idk_mcp_tokens(id, user_id, project_id, label, digest, scopes)
       VALUES($1, $2, $3, $4, $5, $6::text[])
       RETURNING created_at`,
      [id, user.id, projectId, parsed.data.label, digest, scopes],
    )
    return reply.code(201).send({
      token: rawToken,
      summary: {
        id,
        projectId,
        label: parsed.data.label,
        scopes,
        createdAt: inserted.rows[0]!.created_at.toISOString(),
      } satisfies McpTokenSummary,
    })
  })

  app.delete('/api/projects/:id/mcp-tokens/:tokenId', async (req) => {
    const user = await services.requireUser(req)
    const projectId = objectId(req.params)
    const tokenId = (req.params as { tokenId: string }).tokenId
    const res = await services.sql.query(
      `UPDATE idk_mcp_tokens
       SET revoked_at=now()
       WHERE id=$1 AND user_id=$2 AND project_id=$3 AND revoked_at IS NULL`,
      [tokenId, user.id, projectId],
    )
    if (!res.rowCount) throw notFound()
    return { ok: true }
  })

  // --- Scoped idk-mcp Endpoints (Bearer idkm_...) ---
  app.get('/api/mcp/round-summary', async (req) => {
    const tok = await requireMcpToken(req, services, 'read_round_summary')
    const proj = await services.sql.query<{ state: Workspace; title: string }>(
      "SELECT state, title FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [tok.user_id, tok.project_id],
    )
    const row = proj.rows[0]
    if (!row) throw notFound()
    const state = row.state
    const active = state.rounds.find((r) => r.id === state.active) ?? state.rounds.at(-1)
    const excluded = state.rounds.flatMap((r) =>
      r.candidates
        .filter((c) => c.rejected)
        .map((c) => ({ id: c.id, angle: c.angle, ...(c.notes ? { notes: c.notes } : {}) })),
    )
    return {
      projectId: tok.project_id,
      title: row.title,
      activeRoundId: active?.id ?? null,
      goal: active?.goal ?? '',
      decisions: state.decisions,
      pins: state.pins.map((p) => ({ label: p.label, value: p.value })),
      excluded,
    }
  })

  app.post('/api/mcp/submit-candidate', async (req, reply) => {
    const tok = await requireMcpToken(req, services, 'submit_candidate')
    const parsed = submitCandidateSchema.safeParse(req.body)
    if (!parsed.success) throw new ApiError(400, 'BAD_REQUEST', '후보 산출물 형식을 확인하세요.')
    const candidateId = randomUUID()
    const added = await transaction(services.sql, async (db) => {
      const proj = await db.query<{ state: Workspace; revision: number }>(
        "SELECT state, revision FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash' FOR UPDATE",
        [tok.user_id, tok.project_id],
      )
      const row = proj.rows[0]
      if (!row) throw notFound()
      const state = structuredClone(row.state)
      let round = state.rounds.find((r) => r.id === state.active) ?? state.rounds.at(-1)
      if (!round) {
        round = {
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          goal: '외부 에이전트 제출 후보 비교',
          change: '',
          format: parsed.data.artifact.app ? 'app' : 'document',
          strategy: 'varied',
          action: 'new',
          parents: [],
          blind: true,
          candidates: [],
          pins: [],
          excluded: [],
          decisions: [],
          context: [],
          uploads: [],
          urls: [],
          search: false,
        }
        state.rounds.push(round)
        state.active = round.id
      }
      if (round.candidates.length >= 16) {
        throw new ApiError(409, 'ROUND_FULL', '이 회차에는 최대 16개 후보만 추가할 수 있습니다.')
      }
      round.candidates.push({
        id: candidateId,
        angle: parsed.data.angle ?? parsed.data.artifact.title.slice(0, 120),
        content: parsed.data.artifact,
      })
      await db.query(
        'UPDATE idk_projects SET state=$3::jsonb, revision=revision+1, updated_at=now() WHERE user_id=$1 AND id=$2',
        [tok.user_id, tok.project_id, JSON.stringify(state)],
      )
      return { roundId: round.id, candidateId }
    })
    return reply.code(201).send(added)
  })

  app.get('/api/mcp/await-pick', async (req) => {
    const tok = await requireMcpToken(req, services, 'await_pick')
    const proj = await services.sql.query<{ state: Workspace }>(
      "SELECT state FROM idk_projects WHERE user_id=$1 AND id=$2 AND bucket<>'trash'",
      [tok.user_id, tok.project_id],
    )
    const state = proj.rows[0]?.state
    if (!state) throw notFound()
    const active = state.rounds.find((r) => r.id === state.active) ?? state.rounds.at(-1)
    const selectedIds = active?.candidates.filter((c) => c.selected).map((c) => c.id) ?? []
    return {
      projectId: tok.project_id,
      activeRoundId: active?.id ?? null,
      picked: selectedIds.length > 0 || state.selection.length > 0,
      selection: state.selection,
      selectedIds,
      decisions: state.decisions,
    }
  })
}
