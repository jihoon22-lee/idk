import { randomUUID } from 'node:crypto'
import {
  AGUI_INLINE_NOTIFY_MAX_BYTES,
  redactSensitive,
  type AgUiEvent,
  type StreamDelta,
} from '@idk/contracts'
import { Client, type Pool } from 'pg'
import { errorDetails } from './errors.ts'
import type { LogSink } from './ports.ts'

export const RUN_EVENTS_CHANNEL = 'idk_run_events'

const MAX_CHUNKS_PER_RUN = 512
const MAX_BYTES_PER_RUN = 256 * 1024
const CLEANUP_DELAY_MS = 60_000
const ORPHAN_TTL_MS = 10 * 60_000
const MAX_DELTA_CHARS = 16_384
// Stay safely under PostgreSQL's 8,000-byte pg_notify payload ceiling even for multi-byte UTF-8.
const NOTIFY_SLICE_BYTES = AGUI_INLINE_NOTIFY_MAX_BYTES
const RECONNECT_INITIAL_MS = 1_000
const RECONNECT_MAX_MS = 30_000

export type StreamChunk = {
  seq: number
  text?: string
  reasoning?: string
  agui?: AgUiEvent
}

export type StreamEvent = { kind: 'delta'; chunk: StreamChunk } | { kind: 'update' } | { kind: 'done' }

export type StreamListener = (event: StreamEvent) => void
export type ProjectRunListener = (runId: string, event: StreamEvent) => void

export interface StreamBusOptions {
  databaseUrl?: string
  pool?: Pool
  onWake?: () => void
  onCancel?: (runId: string) => void
  onRunnerRevoke?: (userId: string) => void
  onSessionRevoke?: (tokenHash: string) => void
  logger?: Pick<LogSink, 'warn' | 'error'>
}

type RunBuffer = {
  nextSeq: number
  chunks: StreamChunk[]
  head: number
  bytes: number
  finished: boolean
  projectId?: string
  cleanupTimer?: NodeJS.Timeout
  orphanTimer?: NodeJS.Timeout
}

function chunkBytes(chunk: StreamChunk): number {
  return (
    Buffer.byteLength(chunk.text ?? '') +
    Buffer.byteLength(chunk.reasoning ?? '') +
    (chunk.agui ? Buffer.byteLength(JSON.stringify(chunk.agui)) : 0)
  )
}

function splitUtf8Slices(str: string, maxBytes: number): string[] {
  if (Buffer.byteLength(str) <= maxBytes) return [str]
  const out: string[] = []
  let start = 0
  while (start < str.length) {
    let end = Math.min(str.length, start + Math.max(1, Math.floor(maxBytes / 3)))
    while (end < str.length && Buffer.byteLength(str.slice(start, end + 1)) <= maxBytes) {
      end++
    }
    if (end === start) end = Math.min(str.length, start + 1)
    // Avoid splitting a surrogate pair in half.
    const lastCode = str.charCodeAt(end - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff && end < str.length) end++
    out.push(str.slice(start, end))
    start = end
  }
  return out
}

export class StreamBus {
  readonly instanceId = randomUUID()
  private readonly databaseUrl?: string
  private readonly pool?: Pool
  private readonly log?: Pick<LogSink, 'warn' | 'error'>
  private onWake?: () => void
  private onCancel?: (runId: string) => void
  private onRunnerRevoke?: (userId: string) => void
  private onSessionRevoke?: (tokenHash: string) => void

  private buffers = new Map<string, RunBuffer>()
  private runProjects = new Map<string, string>()
  private subscribers = new Map<string, Set<StreamListener>>()
  private projectSubscribers = new Map<string, Set<ProjectRunListener>>()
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
    this.onRunnerRevoke = options.onRunnerRevoke
    this.onSessionRevoke = options.onSessionRevoke
    this.log = options.logger
  }

  setHandlers(handlers: {
    onWake?: () => void
    onCancel?: (runId: string) => void
    onRunnerRevoke?: (userId: string) => void
    onSessionRevoke?: (tokenHash: string) => void
  }) {
    if (handlers.onWake !== undefined) this.onWake = handlers.onWake
    if (handlers.onCancel !== undefined) this.onCancel = handlers.onCancel
    if (handlers.onRunnerRevoke !== undefined) this.onRunnerRevoke = handlers.onRunnerRevoke
    if (handlers.onSessionRevoke !== undefined) this.onSessionRevoke = handlers.onSessionRevoke
  }

  isListening(): boolean {
    return !this.closed && Boolean(this.client)
  }

  stats() {
    let runSubscribers = 0
    for (const set of this.subscribers.values()) runSubscribers += set.size
    let projectSubscribers = 0
    for (const set of this.projectSubscribers.values()) projectSubscribers += set.size
    return {
      listening: this.isListening(),
      activeBuffers: this.buffers.size,
      runSubscribers,
      projectSubscribers,
      pendingNotifies: this.pendingNotifies.size,
    }
  }

  associateProject(runId: string, projectId: string) {
    this.runProjects.set(runId, projectId)
    const buf = this.buffers.get(runId)
    if (buf) buf.projectId = projectId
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
      const ev = parsed as {
        t?: unknown
        id?: unknown
        pid?: unknown
        src?: unknown
        tx?: unknown
        rs?: unknown
        ag?: unknown
      }
      if (ev.src === this.instanceId) return
      if (ev.t === 'wake') {
        this.onWake?.()
        if (typeof ev.id === 'string' && typeof ev.pid === 'string') {
          this.associateProject(ev.id, ev.pid)
          this.emit(ev.id, { kind: 'update' })
        }
      } else if (ev.t === 'cancel' && typeof ev.id === 'string') {
        this.onCancel?.(ev.id)
        this.emit(ev.id, { kind: 'update' })
      } else if (ev.t === 'update' && typeof ev.id === 'string') {
        if (typeof ev.pid === 'string') this.associateProject(ev.id, ev.pid)
        this.emit(ev.id, { kind: 'update' })
      } else if (ev.t === 'done' && typeof ev.id === 'string') {
        if (typeof ev.pid === 'string') this.associateProject(ev.id, ev.pid)
        this.finishLocal(ev.id)
      } else if (ev.t === 'delta' && typeof ev.id === 'string') {
        if (typeof ev.pid === 'string') this.associateProject(ev.id, ev.pid)
        const delta: StreamDelta = {
          ...(typeof ev.tx === 'string' ? { text: ev.tx } : {}),
          ...(typeof ev.rs === 'string' ? { reasoning: ev.rs } : {}),
          ...(ev.ag && typeof ev.ag === 'object' ? { agui: ev.ag as AgUiEvent } : {}),
        }
        this.pushDeltaLocal(ev.id, delta)
      } else if (ev.t === 'agui_ref' && typeof ev.id === 'string') {
        if (typeof ev.pid === 'string') this.associateProject(ev.id, ev.pid)
        if (ev.ag && typeof ev.ag === 'object') {
          this.pushDeltaLocal(ev.id, { agui: ev.ag as AgUiEvent })
        }
      } else if (ev.t === 'runner_revoke' && typeof ev.id === 'string') {
        this.onRunnerRevoke?.(ev.id)
      } else if (ev.t === 'session_revoke' && typeof ev.id === 'string') {
        this.onSessionRevoke?.(ev.id)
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
    if (listeners && listeners.size > 0) {
      for (const listener of Array.from(listeners)) {
        try {
          listener(event)
        } catch {
          // Isolate subscriber errors so one broken listener never disrupts other clients.
        }
      }
    }
    const projectId = this.buffers.get(runId)?.projectId ?? this.runProjects.get(runId)
    if (projectId) {
      const pListeners = this.projectSubscribers.get(projectId)
      if (pListeners && pListeners.size > 0) {
        for (const listener of Array.from(pListeners)) {
          try {
            listener(runId, event)
          } catch {
            // Isolate subscriber errors.
          }
        }
      }
    }
  }

  private broadcast(payload: Record<string, unknown>) {
    this.broadcastBatch([payload])
  }

  private broadcastBatch(payloads: Record<string, unknown>[]) {
    if (this.closed || !this.pool || !payloads.length) return
    const encoded: string[] = []
    for (const payload of payloads) {
      const raw = JSON.stringify({ ...payload, src: this.instanceId })
      if (Buffer.byteLength(raw) <= 7_900) encoded.push(raw)
    }
    if (!encoded.length) return
    const p = (
      encoded.length === 1
        ? this.pool.query('SELECT pg_notify($1, $2)', [RUN_EVENTS_CHANNEL, encoded[0]])
        : this.pool.query(
            'SELECT pg_notify($1, v) FROM unnest($2::text[]) WITH ORDINALITY AS t(v, ord) ORDER BY ord',
            [RUN_EVENTS_CHANNEL, encoded],
          )
    )
      .catch(() => {})
      .finally(() => {
        this.pendingNotifies.delete(p)
      })
    this.pendingNotifies.add(p)
  }

  private scheduleOrphanExpiry(runId: string, buf: RunBuffer) {
    if (buf.orphanTimer) clearTimeout(buf.orphanTimer)
    buf.orphanTimer = setTimeout(() => {
      this.deleteBuffer(runId)
    }, ORPHAN_TTL_MS)
    buf.orphanTimer.unref()
  }

  private deleteBuffer(runId: string) {
    const buf = this.buffers.get(runId)
    if (buf) {
      if (buf.cleanupTimer) clearTimeout(buf.cleanupTimer)
      if (buf.orphanTimer) clearTimeout(buf.orphanTimer)
      this.buffers.delete(runId)
    }
    this.runProjects.delete(runId)
  }

  private pushDeltaLocal(runId: string, delta: StreamDelta, projectId?: string): StreamChunk | undefined {
    if (this.closed) return undefined
    const text =
      typeof delta.text === 'string' && delta.text.length > 0
        ? delta.text.slice(0, MAX_DELTA_CHARS)
        : undefined
    const reasoning =
      typeof delta.reasoning === 'string' && delta.reasoning.length > 0
        ? delta.reasoning.slice(0, MAX_DELTA_CHARS)
        : undefined
    const agui = delta.agui && typeof delta.agui === 'object' ? delta.agui : undefined
    if (text === undefined && reasoning === undefined && agui === undefined) return undefined

    let buf = this.buffers.get(runId)
    if (!buf) {
      buf = {
        nextSeq: 0,
        chunks: [],
        head: 0,
        bytes: 0,
        finished: false,
        projectId: projectId ?? this.runProjects.get(runId),
      }
      this.buffers.set(runId, buf)
    } else {
      if (projectId && !buf.projectId) buf.projectId = projectId
      if (buf.cleanupTimer) {
        clearTimeout(buf.cleanupTimer)
        buf.cleanupTimer = undefined
      }
    }
    this.scheduleOrphanExpiry(runId, buf)

    const chunk: StreamChunk = {
      seq: ++buf.nextSeq,
      ...(text !== undefined ? { text } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(agui !== undefined ? { agui } : {}),
    }
    const size = chunkBytes(chunk)
    buf.chunks.push(chunk)
    buf.bytes += size

    // O(1) amortized head-pointer eviction instead of O(N) Array.shift().
    while (
      buf.chunks.length - buf.head > MAX_CHUNKS_PER_RUN ||
      (buf.chunks.length - buf.head > 1 && buf.bytes > MAX_BYTES_PER_RUN)
    ) {
      const evicted = buf.chunks[buf.head++]!
      buf.bytes -= chunkBytes(evicted)
    }
    if (buf.head >= 256 && buf.head * 2 >= buf.chunks.length) {
      buf.chunks = buf.chunks.slice(buf.head)
      buf.head = 0
    }

    this.emit(runId, { kind: 'delta', chunk })
    return chunk
  }

  pushDelta(runId: string, delta: StreamDelta, projectId?: string): StreamChunk | undefined {
    const chunk = this.pushDeltaLocal(runId, delta, projectId)
    if (!chunk || !this.pool) return chunk
    const pid = projectId ?? this.buffers.get(runId)?.projectId ?? this.runProjects.get(runId)
    // Propagate delta across server instances in safe <= 5.4 KiB UTF-8 chunks in strict FIFO order.
    const frames: Record<string, unknown>[] = []
    if (chunk.text) {
      for (const slice of splitUtf8Slices(chunk.text, NOTIFY_SLICE_BYTES)) {
        frames.push({ t: 'delta', id: runId, ...(pid ? { pid } : {}), tx: slice })
      }
    }
    if (chunk.reasoning) {
      for (const slice of splitUtf8Slices(chunk.reasoning, NOTIFY_SLICE_BYTES)) {
        frames.push({ t: 'delta', id: runId, ...(pid ? { pid } : {}), rs: slice })
      }
    }
    if (chunk.agui) {
      const encoded = JSON.stringify(chunk.agui)
      if (Buffer.byteLength(encoded) <= NOTIFY_SLICE_BYTES) {
        frames.push({ t: 'delta', id: runId, ...(pid ? { pid } : {}), ag: chunk.agui })
      }
    }
    this.broadcastBatch(frames)
    return chunk
  }

  /** Persist an oversized AG-UI event (e.g., STATE_SNAPSHOT / ELICITATION_REQUESTED) into
   * idk_run_events and notify subscribers with a lightweight pointer under the 5,400-byte ceiling. */
  async pushAgUiEvent(
    userId: string,
    runId: string,
    event: AgUiEvent,
    projectId?: string,
  ): Promise<StreamChunk | undefined> {
    const safeEvent: AgUiEvent =
      event.type === 'TOOL_CALL_RESULT'
        ? {
            ...event,
            summary: redactSensitive(event.summary, { maxInputLength: 4_000, stripControls: true }),
          }
        : event
    const encoded = JSON.stringify(safeEvent)
    if (Buffer.byteLength(encoded) <= NOTIFY_SLICE_BYTES) {
      return this.pushDelta(runId, { agui: safeEvent }, projectId)
    }
    const seq = (this.buffers.get(runId)?.nextSeq ?? 0) + 1
    if (this.pool) {
      await this.pool.query(
        `INSERT INTO idk_run_events(run_id, seq, user_id, event_type, payload)
         VALUES($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (run_id, seq) DO UPDATE SET payload = excluded.payload`,
        [runId, seq, userId, safeEvent.type, encoded],
      )
    }
    const pointerEvent: AgUiEvent =
      safeEvent.type === 'ELICITATION_REQUESTED'
        ? { type: 'ELICITATION_REQUESTED', runId, elicitationId: safeEvent.elicitationId, eventSeq: seq }
        : { type: 'STATE_SNAPSHOT', runId, eventSeq: seq, ref: true }
    const chunk = this.pushDeltaLocal(runId, { agui: pointerEvent }, projectId)
    if (chunk && this.pool) {
      const pid = projectId ?? this.buffers.get(runId)?.projectId ?? this.runProjects.get(runId)
      this.broadcast({ t: 'agui_ref', id: runId, ...(pid ? { pid } : {}), ag: pointerEvent })
    }
    return chunk
  }

  replay(runId: string, afterSeq = 0): StreamChunk[] {
    const buf = this.buffers.get(runId)
    if (!buf || buf.head >= buf.chunks.length) return []
    const minSeq = Number.isFinite(afterSeq) && afterSeq > 0 ? afterSeq : 0
    const out: StreamChunk[] = []
    for (let i = buf.head; i < buf.chunks.length; i++) {
      const chunk = buf.chunks[i]!
      if (chunk.seq > minSeq) out.push(chunk)
    }
    return out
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

  subscribeProject(projectId: string, listener: ProjectRunListener): () => void {
    let set = this.projectSubscribers.get(projectId)
    if (!set) {
      set = new Set()
      this.projectSubscribers.set(projectId, set)
    }
    set.add(listener)
    return () => {
      const current = this.projectSubscribers.get(projectId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.projectSubscribers.delete(projectId)
    }
  }

  notifyUpdate(runId: string, projectId?: string) {
    if (this.closed) return
    if (projectId) this.associateProject(runId, projectId)
    const pid = projectId ?? this.runProjects.get(runId)
    this.emit(runId, { kind: 'update' })
    this.broadcast({ t: 'update', id: runId, ...(pid ? { pid } : {}) })
  }

  private finishLocal(runId: string) {
    if (this.closed) return
    let buf = this.buffers.get(runId)
    if (!buf) {
      buf = {
        nextSeq: 0,
        chunks: [],
        head: 0,
        bytes: 0,
        finished: true,
        projectId: this.runProjects.get(runId),
      }
      this.buffers.set(runId, buf)
    } else {
      buf.finished = true
    }
    if (buf.orphanTimer) {
      clearTimeout(buf.orphanTimer)
      buf.orphanTimer = undefined
    }
    if (buf.cleanupTimer) clearTimeout(buf.cleanupTimer)
    buf.cleanupTimer = setTimeout(() => {
      this.deleteBuffer(runId)
    }, CLEANUP_DELAY_MS)
    buf.cleanupTimer.unref()
    this.emit(runId, { kind: 'done' })
  }

  finish(runId: string, projectId?: string) {
    if (this.closed) return
    if (projectId) this.associateProject(runId, projectId)
    const pid = projectId ?? this.runProjects.get(runId)
    this.finishLocal(runId)
    this.broadcast({ t: 'done', id: runId, ...(pid ? { pid } : {}) })
  }

  publishWake(runId?: string, projectId?: string) {
    if (this.closed) return
    if (runId && projectId) {
      this.associateProject(runId, projectId)
      this.emit(runId, { kind: 'update' })
    }
    this.broadcast({ t: 'wake', ...(runId ? { id: runId } : {}), ...(projectId ? { pid: projectId } : {}) })
  }

  publishCancel(runId: string) {
    if (this.closed) return
    this.emit(runId, { kind: 'update' })
    this.broadcast({ t: 'cancel', id: runId })
  }

  publishRunnerRevoke(userId: string) {
    if (this.closed) return
    this.broadcast({ t: 'runner_revoke', id: userId })
  }

  publishSessionRevoke(tokenHash: string) {
    if (this.closed) return
    this.broadcast({ t: 'session_revoke', id: tokenHash })
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    for (const buf of this.buffers.values()) {
      if (buf.cleanupTimer) clearTimeout(buf.cleanupTimer)
      if (buf.orphanTimer) clearTimeout(buf.orphanTimer)
    }
    this.buffers.clear()
    this.runProjects.clear()
    this.subscribers.clear()
    this.projectSubscribers.clear()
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
