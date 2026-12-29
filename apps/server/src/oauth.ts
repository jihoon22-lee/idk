import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { beginOpenRouter, exchangeOpenRouter } from '@idk/providers/oauth'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { sessionHash } from './auth.ts'
import { transaction } from './database.ts'
import { ApiError, unauthenticated } from './errors.ts'
import type { Services } from './ports.ts'

const stateHash = (value: string) => createHash('sha256').update(value).digest('hex')
const callback = z.object({
  code: z.string().min(1).max(4096),
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
})

/** The owner and purpose are authenticated with the encrypted key at rest. */
export class KeyStore {
  private db: Pool
  private secret: Buffer
  constructor(db: Pool, secret: Buffer) {
    this.db = db
    this.secret = secret
  }

  private seal(owner: string, text: string): Buffer {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.secret, nonce)
    cipher.setAAD(Buffer.from(owner))
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
  }

  private read(owner: string, bytes: Buffer): string {
    const decipher = createDecipheriv('aes-256-gcm', this.secret, bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(owner))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
  }

  async get(userId: string): Promise<string | undefined> {
    const query = await this.db.query('SELECT encrypted FROM idk_openrouter_keys WHERE user_id=$1', [userId])
    if (!query.rowCount) return undefined
    try {
      return this.read(`openrouter:${userId}`, query.rows[0].encrypted)
    } catch {
      throw new ApiError(503, 'CREDENTIAL_UNAVAILABLE', 'OpenRouter 연결을 다시 설정해 주세요.')
    }
  }

  routes(app: FastifyInstance, svc: Services, exchange: typeof exchangeOpenRouter = exchangeOpenRouter) {
    app.post('/api/oauth/openrouter', async (req) => {
      await svc.requireUser(req)
      const token = sessionHash(req)
      if (!token) throw unauthenticated()
      // Only an origin checked by the global request guard may become a callback.
      const origin = req.headers.origin ?? svc.origin
      let flow: ReturnType<typeof beginOpenRouter>
      try {
        flow = beginOpenRouter(`${origin}/api/oauth/openrouter/callback`)
      } catch {
        throw new ApiError(400, 'OAUTH_ORIGIN', 'OpenRouter 연결에는 HTTPS 또는 localhost 환경이 필요합니다.')
      }
      const hashed = stateHash(flow.state)
      await this.db.query(
        `
        INSERT INTO idk_openrouter_authorizations(token_hash,state_hash,verifier,expires_at)
        VALUES ($1,$2,$3,now()+interval '10 minutes')
        ON CONFLICT(token_hash) DO UPDATE SET state_hash=excluded.state_hash,
          verifier=excluded.verifier, used=false, expires_at=excluded.expires_at`,
        [
          token,
          hashed,
          this.seal(`openrouter-pkce:${token}:${hashed}`, JSON.stringify([flow.state, flow.verifier])),
        ],
      )
      return { url: flow.url }
    })
    app.get('/api/oauth/openrouter/callback', async (req, reply) => {
      const failure = () => reply.redirect('/?openrouter=failed', 303)
      const token = sessionHash(req)
      const input = callback.safeParse(req.query)
      if (!input.success || !token) return failure()
      const { code, state } = input.data
      const hashed = stateHash(state)
      // Consume the grant before contacting the provider. Never retry a spent code.
      const result = await this.db.query(
        `UPDATE idk_openrouter_authorizations a SET used=true FROM idk_sessions s
        WHERE a.token_hash=s.token_hash AND s.token_hash=$1 AND s.expires_at>now()
        AND a.state_hash=$2 AND a.expires_at>now() AND NOT a.used
        RETURNING a.verifier,s.user_id`,
        [token, hashed],
      )
      if (!result.rowCount) return failure()
      const userId = result.rows[0].user_id
      try {
        const [expectedState, verifier] = JSON.parse(
          this.read(`openrouter-pkce:${token}:${hashed}`, result.rows[0].verifier),
        )
        const key = await exchange({ code, state, verifier, expectedState }, AbortSignal.timeout(15_000))
        const saved = await transaction(this.db, async (db) => {
          await db.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [userId])
          const live = await db.query(
            `DELETE FROM idk_openrouter_authorizations a USING idk_sessions s
            WHERE a.token_hash=s.token_hash AND s.token_hash=$1 AND s.user_id=$2 AND s.expires_at>now()
            AND a.state_hash=$3 AND a.used AND a.expires_at>now()`,
            [token, userId, hashed],
          )
          if (!live.rowCount) return false
          await db.query(
            `INSERT INTO idk_openrouter_keys(user_id,encrypted) VALUES ($1,$2)
            ON CONFLICT(user_id) DO UPDATE SET encrypted=excluded.encrypted`,
            [userId, this.seal(`openrouter:${userId}`, key)],
          )
          return true
        })
        if (!saved) return failure()
      } catch {
        return failure()
      }
      return reply.redirect('/?openrouter=connected', 303)
    })
    app.delete('/api/oauth/openrouter', async (req, reply) => {
      const user = await svc.requireUser(req)
      await transaction(this.db, async (db) => {
        await db.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [user.id])
        await db.query(
          `DELETE FROM idk_openrouter_authorizations a USING idk_sessions s
          WHERE a.token_hash=s.token_hash AND s.user_id=$1`,
          [user.id],
        )
        await db.query('DELETE FROM idk_openrouter_keys WHERE user_id=$1', [user.id])
      })
      return reply.code(204).send()
    })
  }
}
