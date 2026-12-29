import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { ServerConfig } from './config.ts'
import { transaction } from './database.ts'
import { ApiError, overQuota, unauthenticated } from './errors.ts'
import type { Session, User } from './ports.ts'
import type { StreamBus } from './stream-bus.ts'

export const COOKIE_NAME = 'idk_session'
const SESSION_SECONDS = 14 * 24 * 60 * 60
const account = z
  .object({
    email: z.string().trim().max(254).toLowerCase().pipe(z.email()),
    password: z.string().min(10).max(512),
  })
  .strict()
const preferences = z
  .object({
    items: z.array(z.string().trim().min(1).max(500)).max(100),
  })
  .strict()
const digest = (v: string) => createHash('sha256').update(v).digest('hex')

export function sessionHash(req: FastifyRequest) {
  const token = req.cookies[COOKIE_NAME]
  return token && /^[\w-]{43}$/.test(token) ? digest(token) : undefined
}

function derivePassword(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    )
  })
}

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex')
  return `scrypt-v1:${salt}:${(await derivePassword(password, salt)).toString('hex')}`
}

export class Auth {
  private db: Pool
  private cfg: ServerConfig
  constructor(pool: Pool, config: ServerConfig) {
    this.db = pool
    this.cfg = config
  }

  private async canRegister() {
    if (this.cfg.mode === 'public') return true
    if (this.cfg.admin) return false
    return !(await this.db.query('SELECT 1 FROM idk_users LIMIT 1')).rowCount
  }

  private async register(input: z.infer<typeof account>) {
    const hashed = await hashPassword(input.password)
    return transaction(this.db, async (db) => {
      if (this.cfg.mode === 'self') {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('idk.self.ownership'))")
        if ((await db.query('SELECT 1 FROM idk_users LIMIT 1')).rowCount) {
          throw new ApiError(403, 'REGISTRATION_CLOSED', '이미 관리자가 설정된 서버입니다.')
        }
      }
      const id = randomUUID()
      const result = await db.query(
        'INSERT INTO idk_users(id,email,password_hash) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING',
        [id, input.email, hashed],
      )
      if (!result.rowCount) {
        throw new ApiError(409, 'EMAIL_TAKEN', '이미 사용 중인 이메일 주소입니다.')
      }
      await db.query('INSERT INTO idk_user_usage(user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [id])
      return { id, email: input.email }
    })
  }

  private async login(input: z.infer<typeof account>): Promise<User> {
    const result = await this.db.query('SELECT id,email,password_hash FROM idk_users WHERE email=$1', [
      input.email,
    ])
    const user = result.rows[0]
    const [version, salt, key] = String(user?.password_hash ?? '').split(':')
    // Keep the same password operation on an unknown email.
    const computed = await derivePassword(input.password, salt || '0'.repeat(32))
    if (
      !user ||
      version !== 'scrypt-v1' ||
      !/^[0-9a-f]{64}$/.test(key) ||
      !timingSafeEqual(computed, Buffer.from(key, 'hex'))
    ) {
      throw new ApiError(401, 'BAD_CREDENTIALS', '이메일과 비밀번호를 확인해 주세요.')
    }
    return { id: user.id, email: user.email }
  }

  private async throttle(key: string, limit: number) {
    const bucket = createHmac('sha256', this.cfg.secret).update(key).digest('hex')
    const result = await this.db.query(
      `
      INSERT INTO idk_auth_attempts AS recent(bucket,attempts,expires_at)
      VALUES ($1,1,now()+interval '10 minutes')
      ON CONFLICT(bucket) DO UPDATE SET
        attempts = CASE WHEN recent.expires_at <= now() THEN 1 ELSE recent.attempts+1 END,
        expires_at = CASE WHEN recent.expires_at <= now() THEN excluded.expires_at ELSE recent.expires_at END
      RETURNING attempts`,
      [bucket],
    )
    if (result.rows[0].attempts > limit) {
      throw overQuota('로그인 요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.')
    }
  }

  async current(req: FastifyRequest): Promise<User | null> {
    const token = sessionHash(req)
    if (!token) return null
    const result = await this.db.query<User>(
      `SELECT u.id,u.email FROM idk_users u JOIN idk_sessions s ON s.user_id=u.id
         WHERE s.token_hash=$1 AND s.expires_at > now()`,
      [token],
    )
    return result.rows[0] ?? null
  }

  async requireUser(req: FastifyRequest) {
    const user = await this.current(req)
    // An open browser tab may still display a previous session after another tab signed in.
    if (!user || (req.headers['x-idk-account'] && req.headers['x-idk-account'] !== user.id))
      throw unauthenticated()
    return user
  }

  private async session(user: User | null): Promise<Session> {
    const connected = user
      ? (await this.db.query('SELECT 1 FROM idk_openrouter_keys WHERE user_id=$1', [user.id])).rowCount
      : 0
    return {
      user,
      mode: this.cfg.mode,
      canRegister: await this.canRegister(),
      openrouter: Boolean(connected),
    }
  }

  private async resetThrottle(key: string) {
    const bucket = createHmac('sha256', this.cfg.secret).update(key).digest('hex')
    await this.db.query('DELETE FROM idk_auth_attempts WHERE bucket=$1', [bucket])
  }

  private async signIn(req: FastifyRequest, reply: FastifyReply, register: boolean) {
    await this.throttle(`ip:${req.ip}`, 120)
    const input = account.parse(req.body)
    await this.throttle(`ip_account:${req.ip}:${input.email}`, 15)
    await this.throttle(`account:${input.email}`, 60)
    if (register && !(await this.canRegister())) {
      throw new ApiError(403, 'REGISTRATION_CLOSED', '이 서버에서는 가입할 수 없습니다.')
    }
    const user = register ? await this.register(input) : await this.login(input)
    await this.resetThrottle(`ip_account:${req.ip}:${input.email}`).catch(() => {})
    const token = randomBytes(32).toString('base64url')
    await transaction(this.db, async (db) => {
      const old = sessionHash(req)
      if (old) await db.query('DELETE FROM idk_sessions WHERE token_hash=$1', [old])
      await db.query(
        "INSERT INTO idk_sessions(token_hash,user_id,expires_at) VALUES ($1,$2,now()+$3*interval '1 second')",
        [digest(token), user.id, SESSION_SECONDS],
      )
    })
    reply.setCookie(COOKIE_NAME, token, {
      path: '/',
      httpOnly: true,
      secure: this.cfg.origin.startsWith('https:'),
      sameSite: 'lax',
      maxAge: SESSION_SECONDS,
    })
    return this.session(user)
  }

  async routes(app: FastifyInstance, streamBus?: StreamBus) {
    if (this.cfg.mode === 'self') {
      const existing = await this.db.query('SELECT email FROM idk_users LIMIT 2')
      if (existing.rows.length > 1) {
        throw new Error('Self-hosting requires a single account database.')
      }
      if (this.cfg.admin) {
        const initial = account.safeParse(this.cfg.admin)
        if (!initial.success) throw new Error('Invalid IDK_ADMIN_EMAIL or IDK_ADMIN_PASSWORD')
        if (!existing.rowCount) await this.register(initial.data)
        else if (existing.rows[0].email !== initial.data.email)
          throw new Error('IDK_ADMIN_EMAIL does not match the existing owner.')
      }
    }
    app.get('/api/session', async (req) => this.session(await this.current(req)))
    app.post('/api/auth/register', async (req, reply) => this.signIn(req, reply, true))
    app.post('/api/auth/login', async (req, reply) => this.signIn(req, reply, false))
    app.post('/api/auth/logout', async (req, reply) => {
      const token = sessionHash(req)
      if (token) {
        await this.db.query('DELETE FROM idk_sessions WHERE token_hash=$1', [token])
        streamBus?.publishSessionRevoke(token)
      }
      reply.clearCookie(COOKIE_NAME, {
        path: '/',
        httpOnly: true,
        secure: this.cfg.origin.startsWith('https:'),
        sameSite: 'lax',
      })
      return reply.code(204).send()
    })
    app.get('/api/preferences', async (req) => {
      const { id } = await this.requireUser(req)
      const result = await this.db.query('SELECT preferences FROM idk_users WHERE id=$1', [id])
      return { items: result.rows[0].preferences }
    })
    app.put('/api/preferences', async (req) => {
      const { id } = await this.requireUser(req)
      const items = [...new Set(preferences.parse(req.body).items)]
      await this.db.query('UPDATE idk_users SET preferences=$1 WHERE id=$2', [JSON.stringify(items), id])
      return { items }
    })
  }
}
