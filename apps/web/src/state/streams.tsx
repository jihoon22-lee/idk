import { createContext, useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { RunDelta } from '../api.ts'
import type { StreamBuffer } from './types.ts'

const MAX_BUFFER_CHARS = 16_000

function trimTail(value: string, limit: number): string {
  return value.length > limit ? value.slice(-limit) : value
}

/** Per-run streaming store backed by a Map<runId, StreamBuffer>.
 * Listeners subscribe to an individual runId so incoming SSE deltas only
 * re-render the specific CandidateCard / RunPlaceholder for that run. */
export class RunStreamStore {
  private readonly buffers = new Map<string, StreamBuffer>()
  private readonly listeners = new Map<string, Set<() => void>>()

  get(runId?: string): StreamBuffer | undefined {
    return runId ? this.buffers.get(runId) : undefined
  }

  subscribe(runId: string, listener: () => void): () => void {
    let set = this.listeners.get(runId)
    if (!set) {
      set = new Set()
      this.listeners.set(runId, set)
    }
    set.add(listener)
    return () => {
      const current = this.listeners.get(runId)
      if (!current) return
      current.delete(listener)
      if (!current.size) this.listeners.delete(runId)
    }
  }

  append(delta: RunDelta): void {
    const prev = this.buffers.get(delta.id)
    if (prev && delta.seq <= prev.seq) return
    const text = delta.text ? trimTail((prev?.text ?? '') + delta.text, MAX_BUFFER_CHARS) : (prev?.text ?? '')
    const reasoning = delta.reasoning
      ? trimTail((prev?.reasoning ?? '') + delta.reasoning, MAX_BUFFER_CHARS)
      : (prev?.reasoning ?? '')
    const next: StreamBuffer = {
      text,
      reasoning,
      startedAt: prev?.startedAt ?? Date.now(),
      seq: delta.seq,
    }
    this.buffers.set(delta.id, next)
    this.emit(delta.id)
  }

  clear(runId: string): void {
    if (!this.buffers.delete(runId)) return
    this.emit(runId)
  }

  clearAll(): void {
    if (!this.buffers.size) return
    const ids = [...this.buffers.keys()]
    this.buffers.clear()
    for (const id of ids) this.emit(id)
  }

  private emit(runId: string): void {
    const set = this.listeners.get(runId)
    if (!set) return
    for (const listener of set) listener()
  }
}

export const StreamContext = createContext<RunStreamStore | null>(null)

export function StreamProvider({ store, children }: { store?: RunStreamStore; children: ReactNode }) {
  const [fallback] = useState(() => new RunStreamStore())
  return <StreamContext.Provider value={store ?? fallback}>{children}</StreamContext.Provider>
}

export function useStreamStore(): RunStreamStore | null {
  return useContext(StreamContext)
}

export function useStreamForRun(runId?: string): StreamBuffer | undefined {
  const store = useContext(StreamContext)
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!store || !runId) return () => {}
      return store.subscribe(runId, onStoreChange)
    },
    [store, runId],
  )
  const getSnapshot = useCallback(() => (store && runId ? store.get(runId) : undefined), [store, runId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
