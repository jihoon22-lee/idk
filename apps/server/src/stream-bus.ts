import { randomUUID } from 'node:crypto'
import type { StreamDelta } from '@idk/contracts'
import { Client, type Pool } from 'pg'
import { errorDetails } from './errors.ts'
import type { LogSink } from './ports.ts'

export const RUN_EVENTS_CHANNEL = 'idk_run_events'

const MAX_CHUNKS_PER_RUN = 512
const MAX_BYTES_PER_RUN = 256 * 1024
const CLEANUP_DELAY_MS = 60_000
const MAX_DELTA_CHARS = 16_384
const RECONNECT_INITIAL_MS = 1_000
const RECONNECT_MAX_MS = 30_000

export type StreamChunk = {
  seq: number
  text?: string
  reasoning?: string
}

export type StreamEvent = { kind: 'delta'; chunk: StreamChunk } | { kind: 'update' } | { kind: 'done' }

export type StreamListener = (event: StreamEvent) => void

export interface StreamBusOptions {
  databaseUrl?: string
  pool?: Pool
  onWake?: () => void
  onCancel?: (runId: string) => void
  logger?: Pick<LogSink, 'warn' | 'error'>
}

type RunBuffer = {
  nextSeq: number
  chunks: StreamChunk[]
  bytes: number
  finished: boolean
  cleanupTimer?: NodeJS.Timeout
}

function chunkBytes(chunk: StreamChunk): number {
  return Buffer.byteLength(chunk.text ?? '') + Buffer.byteLength(chunk.reasoning ?? '')
}

export class StreamBus {
  private readonly instanceId = randomUUID()
  private readonly databaseUrl?: string
  private readonly pool?: Pool
  private readonly log?: Pick<LogSink, 'warn' | 'error'>
  private onWake?: () => void
  private onCancel?: (runId: string) => void

  private buffers = new Map<string, RunBuffer>()
  private subscribers = new Map<string, Set<StreamListener>>()
  private pendingNotifies = new Set<Promise<unknown>>()

  private client?: Client
  private connecting?: Promise<void>
  private reconnectTimer?: NodeJS.Timeout
  private reconnectDelay = RECONNECT_INITIAL_MS
  private closed = false

  constructor(options: StreamBusOptions = {}) {
    this.databaseUrl = options.databaseUrl
    this.pool = options.pool
    this.onWake = options.onWake
    this.onCancel = options.onCancel
    this.log = options.logger
  }

  setHandlers(handlers: { onWake?: () => void; onCancel?: (runId: string) => void }) {
    this.onWake = handlers.onWake
    this.onCancel = handlers.onCancel
  }

  start(): Promise<void> {
    if (this.closed || !this.databaseUrl || this.client) return Promise.resolve()
    if (this.connecting) return this.connecting
    this.connecting = this.connectListen().finally(() => {
      this.connecting = undefined
    })
    return this.connecting
  }

  private async connectListen() {
    if (this.closed || !this.databaseUrl) return
    const client = new Client({
      connectionString: this.databaseUrl,
      connectionTimeoutMillis: 5_000,
      application_name: 'idk-events',
    })
    const handleDisconnect = (err?: unknown) => {
      if (this.client === client) {
        this.client = undefined
        if (err && !this.closed) {
          this.log?.warn({ err: errorDetails(err) }, 'idk: stream bus LISTEN connection lost')
        }
        void client.end().catch(() => {})
        this.scheduleReconnect()
      }
    }
    client.on('error', (err) => handleDisconnect(err))
    client.on('end', () => handleDisconnect())
    client.on('notification', (msg) => {
      if (msg.channel !== RUN_EVENTS_CHANNEL || !msg.payload) return
      let parsed: unknown
      try {
        parsed = JSON.parse(msg.payload)
      } catch {
        return
      }
      if (!parsed || typeof parsed !== 'object') return
      const ev = parsed as { t?: unknown; id?: unknown; src?: unknown }
      if (ev.src === this.instanceId) return
      if (ev.t === 'wake') {
        this.onWake?.()
      } else if (ev.t === 'cancel' && typeof ev.id === 'string') {
        this.onCancel?.(ev.id)
        this.emit(ev.id, { kind: 'update' })
      } else if (ev.t === 'update' && typeof ev.id === 'string') {
        this.emit(ev.id, { kind: 'update' })
      }
    })
    try {
      await client.connect()
      if (this.closed) {
        await client.end().catch(() => {})
        return
      }
      await client.query(`LISTEN ${RUN_EVENTS_CHANNEL}`)
      if (this.closed) {
        await client.end().catch(() => {})
        return
      }
      this.client = client
      this.reconnectDelay = RECONNECT_INITIAL_MS
    } catch (err) {
      await client.end().catch(() => {})
      if (!this.closed) {
        this.log?.warn({ err: errorDetails(err) }, 'idk: stream bus LISTEN unavailable, falling back')
        this.scheduleReconnect()
      }
    }
  }

  private scheduleReconnect() {
    if (this.closed || this.reconnectTimer || !this.databaseUrl) return
    const delay = this.reconnectDelay
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.start()
    }, delay)
    this.reconnectTimer.unref()
  }

  private emit(runId: string, event: StreamEvent) {
    const listeners = this.subscribers.get(runId)
    if (!listeners || listeners.size === 0) return
    for (const listener of Array.from(listeners)) {
      try {
        listener(event)
      } catch {
        // Isolate subscriber errors so one broken listener never disrupts other clients.
      }
    }
  }

  private broadcast(payload: { t: 'wake' | 'cancel' | 'update'; id?: string }) {
    if (this.closed || !this.pool) return
    const raw = JSON.stringify({ ...payload, src: this.instanceId })
    const p = this.pool
      .query('SELECT pg_notify($1, $2)', [RUN_EVENTS_CHANNEL, raw])
      .catch(() => {})
      .finally(() => {
        this.pendingNotifies.delete(p)
      })
    this.pendingNotifies.add(p)
  }

  pushDelta(runId: string, delta: StreamDelta): StreamChunk | undefined {
    if (this.closed) return undefined
    const text =
      typeof delta.text === 'string' && delta.text.length > 0
        ? delta.text.slice(0, MAX_DELTA_CHARS)
        : undefined
    const reasoning =
      typeof delta.reasoning === 'string' && delta.reasoning.length > 0
        ? delta.reasoning.slice(0, MAX_DELTA_CHARS)
        : undefined
    if (text === undefined && reasoning === undefined) return undefined

    let buf = this.buffers.get(runId)
    if (!buf) {
      buf = { nextSeq: 0, chunks: [], bytes: 0, finished: false }
      this.buffers.set(runId, buf)
    } else if (buf.cleanupTimer) {
      clearTimeout(buf.cleanupTimer)
      buf.cleanupTimer = undefined
    }

    const chunk: StreamChunk = {
      seq: ++buf.nextSeq,
      ...(text !== undefined ? { text } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
    }
    const size = chunkBytes(chunk)
    buf.chunks.push(chunk)
    buf.bytes += size

    while (
      buf.chunks.length > MAX_CHUNKS_PER_RUN ||
      (buf.chunks.length > 1 && buf.bytes > MAX_BYTES_PER_RUN)
    ) {
      const evicted = buf.chunks.shift()!
      buf.bytes -= chunkBytes(evicted)
    }

    this.emit(runId, { kind: 'delta', chunk })
    return chunk
  }

  replay(runId: string, afterSeq = 0): StreamChunk[] {
    const buf = this.buffers.get(runId)
    if (!buf || buf.chunks.length === 0) return []
    const minSeq = Number.isFinite(afterSeq) && afterSeq > 0 ? afterSeq : 0
    return buf.chunks.filter((chunk) => chunk.seq > minSeq)
  }

  isFinished(runId: string): boolean {
    return this.buffers.get(runId)?.finished === true
  }

  subscribe(runId: string, listener: StreamListener): () => void {
    let set = this.subscribers.get(runId)
    if (!set) {
      set = new Set()
      this.subscribers.set(runId, set)
    }
    set.add(listener)
    return () => {
      const current = this.subscribers.get(runId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.subscribers.delete(runId)
    }
  }

  notifyUpdate(runId: string) {
    if (this.closed) return
    this.emit(runId, { kind: 'update' })
    this.broadcast({ t: 'update', id: runId })
  }

  finish(runId: string) {
    if (this.closed) return
    let buf = this.buffers.get(runId)
    if (!buf) {
      buf = { nextSeq: 0, chunks: [], bytes: 0, finished: true }
      this.buffers.set(runId, buf)
    } else {
      buf.finished = true
    }
    if (buf.cleanupTimer) clearTimeout(buf.cleanupTimer)
    buf.cleanupTimer = setTimeout(() => {
      this.buffers.delete(runId)
    }, CLEANUP_DELAY_MS)
    buf.cleanupTimer.unref()
    this.emit(runId, { kind: 'done' })
  }

  publishWake(runId?: string) {
    if (this.closed) return
    this.broadcast({ t: 'wake', ...(runId ? { id: runId } : {}) })
  }

  publishCancel(runId: string) {
    if (this.closed) return
    this.emit(runId, { kind: 'update' })
    this.broadcast({ t: 'cancel', id: runId })
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    for (const buf of this.buffers.values()) {
      if (buf.cleanupTimer) clearTimeout(buf.cleanupTimer)
    }
    this.buffers.clear()
    this.subscribers.clear()
    if (this.connecting) {
      await this.connecting.catch(() => {})
    }
    if (this.client) {
      const client = this.client
      this.client = undefined
      await client.end().catch(() => {})
    }
    if (this.pendingNotifies.size > 0) {
      await Promise.allSettled(this.pendingNotifies)
    }
  }
}
