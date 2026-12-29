import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import type { ServerConfig } from './config.ts'
import { transaction } from './database.ts'
import { ApiError, errorDetails, isUuid, notFound, objectId, overQuota, tooLarge } from './errors.ts'
import type { LogSink, Services, UploadInfo } from './ports.ts'

export const MAX_FILE_BYTES = 6 * 1024 * 1024
const checksum = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
const uploadCursorSchema = z
  .object({
    t: z.string().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/),
    id: z.uuid(),
  })
  .strict()
const listUploadsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().min(1).max(256).optional(),
})

function encodeUploadCursor(t: string, id: string): string {
  return Buffer.from(JSON.stringify({ t, id })).toString('base64url')
}

function decodeUploadCursor(raw: string) {
  try {
    return uploadCursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')))
  } catch {
    throw new ApiError(400, 'INVALID_CURSOR', '잘못된 페이지 커서입니다.')
  }
}

export type BlobStore = {
  backend: string
  put(key: string, data: Buffer): Promise<void>
  get(key: string, size: number): Promise<Buffer>
  delete(key: string, signal?: AbortSignal): Promise<void>
  close?(): void
}

function filesystem(dir: string): BlobStore {
  return {
    backend: 'local',
    async put(key, data) {
      const file = join(dir, key)
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(file, data, { flag: 'wx', mode: 0o600 })
    },
    async get(key, size) {
      const handle = await open(
        join(dir, key),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      )
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size !== size) throw new Error('Invalid file')
        return await handle.readFile()
      } finally {
        await handle.close()
      }
    },
    async delete(key) {
      await rm(join(dir, key), { force: true })
    },
  }
}

export function s3Backend(
  config: NonNullable<ServerConfig['s3']>,
  credentials?: { accessKeyId: string; secretAccessKey: string },
): BlobStore {
  const { bucket, region, endpoint } = config
  const client = new S3Client({
    region,
    endpoint,
    credentials,
    forcePathStyle: Boolean(endpoint),
    maxAttempts: 2,
  })
  const options = () => ({ abortSignal: AbortSignal.timeout(30_000) })
  return {
    backend: `s3:${checksum(JSON.stringify([bucket, region, endpoint]))}`,
    async put(key, data) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: data,
          ContentType: 'application/octet-stream',
        }),
        options(),
      )
    },
    async get(key, size) {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), options())
      if (!(result.Body instanceof Readable)) throw new Error('No S3 body')
      if (result.ContentLength !== undefined && size !== result.ContentLength) {
        result.Body.destroy()
        throw new Error('Invalid S3 body')
      }
      const blocks: Buffer[] = []
      let total = 0
      for await (const block of result.Body) {
        total += block.length
        if (total > size) throw new Error('S3 object larger than expected')
        blocks.push(block)
      }
      return Buffer.concat(blocks)
    },
    async delete(key, signal) {
      const abortSignal = signal
        ? AbortSignal.any([AbortSignal.timeout(30_000), signal])
        : AbortSignal.timeout(30_000)
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), { abortSignal })
    },
    close() {
      client.destroy()
    },
  }
}

function fileName(input: string) {
  const safe = basename(input.replaceAll('\\', '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
  if (!safe || safe === '.' || safe === '..' || Buffer.byteLength(safe) > 255) {
    throw new ApiError(400, 'INVALID_FILE_NAME', '첨부 파일 이름을 확인해 주세요.')
  }
  return safe
}
function objectKey(userId: string, id: string) {
  // Filenames never participate in a storage path.
  if (!isUuid(userId) || !isUuid(id)) throw notFound()
  return `idk/uploads/${userId}/${id}`
}
function unavailable() {
  return new ApiError(503, 'BLOB_UNAVAILABLE', '첨부 파일을 확인할 수 없습니다. 저장소 설정을 확인하세요.')
}

const fallbackLog: Pick<LogSink, 'error'> = {
  error(obj, msg) {
    console.error(msg, JSON.stringify(obj))
  },
}

export class Uploads {
  private db: Pool
  private store: BlobStore
  private capacity: number
  private log: Pick<LogSink, 'error'>
  constructor(db: Pool, cfg: ServerConfig, store?: BlobStore, logger?: Pick<LogSink, 'error'>) {
    this.db = db
    this.store = store ?? (cfg.s3 ? s3Backend(cfg.s3) : filesystem(join(cfg.dataDir, 'blobs')))
    this.capacity = cfg.quotas.attachmentBytes
    this.log = logger ?? fallbackLog
  }

  async get(userId: string, id: string) {
    const key = objectKey(userId, id)
    const result = await this.db.query(
      `SELECT backend,name,mime_type,size,sha256 FROM idk_uploads
        WHERE user_id=$1 AND id=$2 AND status='ready'`,
      [userId, id],
    )
    const row = result.rows[0]
    if (!row) throw notFound()
    if (row.backend !== this.store.backend) throw unavailable()
    try {
      const bytes = await this.store.get(key, row.size)
      if (bytes.length !== row.size || checksum(bytes) !== row.sha256) throw unavailable()
      return { name: row.name as string, mimeType: row.mime_type as string, bytes }
    } catch {
      throw unavailable()
    }
  }

  async save(userId: string, filename: string, mime: string, bytes: Buffer): Promise<UploadInfo> {
    if (!bytes.length) throw new ApiError(400, 'EMPTY_UPLOAD', '빈 파일은 첨부할 수 없습니다.')
    if (bytes.byteLength > MAX_FILE_BYTES) throw tooLarge()
    const id = randomUUID()
    const key = objectKey(userId, id)
    const name = fileName(filename)
    const mimeType = /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(mime)
      ? mime.toLowerCase()
      : 'application/octet-stream'
    const size = bytes.byteLength
    // First reserve quota. Only publish metadata after the object is durable.
    await transaction(this.db, async (db) => {
      await db.query('SELECT id FROM idk_users WHERE id=$1 FOR UPDATE', [userId])
      const q = await db.query(
        'SELECT count(*) AS n,coalesce(sum(size),0) AS used FROM idk_uploads WHERE user_id=$1',
        [userId],
      )
      if (Number(q.rows[0].used) + size > this.capacity || Number(q.rows[0].n) >= 5000) {
        throw overQuota('첨부 파일 저장 한도를 초과했습니다.')
      }
      await db.query(
        `INSERT INTO idk_uploads(id,user_id,backend,name,mime_type,size,sha256,status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'pending')`,
        [id, userId, this.store.backend, name, mimeType, size, checksum(bytes)],
      )
    })
    try {
      await this.store.put(key, bytes)
    } catch {
      await this.db.query("UPDATE idk_uploads SET status='deleting' WHERE id=$1 AND status='pending'", [id])
      await this.purge(userId, id).catch(() => {})
      throw unavailable()
    }
    // On a DB failure the write may have committed. The reaper only touches uncommitted rows.
    const updated = await this.db.query(
      "UPDATE idk_uploads SET status='ready' WHERE id=$1 AND status='pending'",
      [id],
    )
    if (!updated.rowCount) throw unavailable()
    return { id, name, mimeType, size }
  }

  private async purge(userId: string, id: string, signal?: AbortSignal) {
    try {
      await this.store.delete(objectKey(userId, id), signal)
    } catch {
      throw unavailable()
    }
    await this.db.query("DELETE FROM idk_uploads WHERE user_id=$1 AND id=$2 AND status='deleting'", [
      userId,
      id,
    ])
  }

  async sweep(signal?: AbortSignal) {
    if (signal?.aborted) return
    const stale = await this.db.query(
      `UPDATE idk_uploads SET status='deleting' WHERE id IN (
         SELECT id FROM idk_uploads WHERE backend=$1 AND
           (status='deleting' OR (status='pending' AND created_at<now()-interval '1 hour'))
         ORDER BY created_at ASC LIMIT 100 FOR UPDATE SKIP LOCKED)
       RETURNING id,user_id`,
      [this.store.backend],
    )
    for (const row of stale.rows) {
      if (signal?.aborted) break
      try {
        await this.purge(row.user_id, row.id, signal)
      } catch (err) {
        if (signal?.aborted) break
        this.log.error({ err: errorDetails(err), uploadId: row.id }, 'idk: upload purge failed during sweep')
      }
    }
  }

  close() {
    this.store.close?.()
  }

  routes(app: FastifyInstance, svc: Services) {
    app.post('/api/uploads', async (req, reply) => {
      const user = await svc.requireUser(req)
      let data: { filename: string; mimeType: string; bytes: Buffer } | undefined
      const invalid = () => new ApiError(400, 'NO_FILE', 'file 필드에 파일 하나가 필요합니다.')
      for await (const part of req.parts()) {
        if (data || part.type !== 'file' || part.fieldname !== 'file') throw invalid()
        const bytes = await part.toBuffer()
        if (part.file.truncated) throw tooLarge()
        data = { filename: part.filename, mimeType: part.mimetype, bytes }
      }
      if (!data) throw invalid()
      const saved = await this.save(user.id, data.filename, data.mimeType, data.bytes)
      reply.code(201)
      return saved
    })
    app.get('/api/uploads', async (req) => {
      const user = await svc.requireUser(req)
      const { limit, cursor } = listUploadsQuery.parse(req.query)
      if (limit === undefined && cursor === undefined) {
        const q = await this.db.query(
          `SELECT id,name,mime_type AS "mimeType",size FROM idk_uploads
           WHERE user_id=$1 AND status='ready' ORDER BY created_at DESC,id DESC`,
          [user.id],
        )
        return { uploads: q.rows }
      }
      const decoded = cursor ? decodeUploadCursor(cursor) : undefined
      const pageSize = limit ?? 50
      const q = await this.db.query(
        `SELECT id,name,mime_type AS "mimeType",size,created_at::text AS "_cursorAt" FROM idk_uploads
         WHERE user_id=$1 AND status='ready'
         AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
         ORDER BY created_at DESC,id DESC LIMIT $4`,
        [user.id, decoded ? decoded.t : null, decoded ? decoded.id : null, pageSize + 1],
      )
      const hasMore = q.rows.length > pageSize
      const page = q.rows.slice(0, pageSize)
      const last = page.at(-1)
      const uploads = page.map(({ _cursorAt, ...row }) => row)
      const nextCursor = hasMore && last ? encodeUploadCursor(last._cursorAt, last.id) : undefined
      return { uploads, ...(nextCursor ? { nextCursor } : {}) }
    })
    app.get('/api/uploads/:id', async (req, reply) => {
      const user = await svc.requireUser(req)
      const id = objectId(req.params)
      const etag = `"up-${id}"`
      if (req.headers['if-none-match'] === etag) {
        // Always verify ownership before returning 304 so cross-tenant probing gets 404.
        const owned = await this.db.query(
          "SELECT 1 FROM idk_uploads WHERE user_id=$1 AND id=$2 AND status='ready'",
          [user.id, id],
        )
        if (!owned.rowCount) throw notFound()
        return reply
          .header('ETag', etag)
          .header('Cache-Control', 'private, max-age=31536000, immutable')
          .code(304)
          .send()
      }
      const { name, mimeType, bytes } = await this.get(user.id, id)
      const image = /^image\/(?:png|jpeg|gif|webp|avif)$/.test(mimeType)
      const label = encodeURIComponent(name).replace(
        /['()*]/g,
        (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
      )
      return reply
        .header('ETag', etag)
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .type(image ? mimeType : 'application/octet-stream')
        .header('Content-Disposition', `${image ? 'inline' : 'attachment'}; filename*=UTF-8''${label}`)
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .send(bytes)
    })
    app.delete('/api/uploads/:id', async (req, reply) => {
      const user = await svc.requireUser(req)
      const id = objectId(req.params)
      const result = await this.db.query(
        `UPDATE idk_uploads SET status='deleting'
         WHERE user_id=$1 AND id=$2 AND backend=$3 AND status IN ('ready','deleting')`,
        [user.id, id, this.store.backend],
      )
      if (!result.rowCount) throw notFound()
      await this.purge(user.id, id)
      return reply.code(204).send()
    })
  }
}
