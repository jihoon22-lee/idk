import type { Workspace } from '@idk/contracts'

export type HistoryEntry = {
  state: Workspace
  title: string
  label?: string
}

type SizedEntry = {
  entry: HistoryEntry
  bytes: number
}

type Stack = {
  past: SizedEntry[]
  future: SizedEntry[]
}

const MAX_ENTRIES = 40
const MAX_PROJECTS = 3
const MAX_TOTAL_BYTES = 40 * 1024 * 1024

function estimateBytes(entry: HistoryEntry): number {
  try {
    return JSON.stringify(entry.state).length * 2 + entry.title.length * 2
  } catch {
    return 1024
  }
}

export class UndoStore {
  private stacks = new Map<string, Stack>()
  private totalBytes = 0

  private touch(projectId: string, stack: Stack) {
    this.stacks.delete(projectId)
    this.stacks.set(projectId, stack)
  }

  private stackFor(projectId: string): Stack {
    let stack = this.stacks.get(projectId)
    if (stack) {
      this.touch(projectId, stack)
      return stack
    }
    stack = { past: [], future: [] }
    this.stacks.set(projectId, stack)
    while (this.stacks.size > MAX_PROJECTS) {
      const oldestKey = this.stacks.keys().next().value
      if (!oldestKey || oldestKey === projectId) break
      this.deleteStack(oldestKey)
    }
    return stack
  }

  private deleteStack(projectId: string) {
    const stack = this.stacks.get(projectId)
    if (!stack) return
    for (const item of stack.past) this.totalBytes -= item.bytes
    for (const item of stack.future) this.totalBytes -= item.bytes
    if (this.totalBytes < 0) this.totalBytes = 0
    this.stacks.delete(projectId)
  }

  private enforceBudget(protectedProjectId: string) {
    while (this.totalBytes > MAX_TOTAL_BYTES) {
      // Evict oldest non-active project first
      let evicted = false
      for (const key of this.stacks.keys()) {
        if (key !== protectedProjectId) {
          this.deleteStack(key)
          evicted = true
          break
        }
      }
      if (evicted) continue
      const active = this.stacks.get(protectedProjectId)
      if (!active) break
      if (active.future.length > 0) {
        const dropped = active.future.shift()!
        this.totalBytes -= dropped.bytes
        continue
      }
      if (active.past.length > 1) {
        const dropped = active.past.shift()!
        this.totalBytes -= dropped.bytes
        continue
      }
      break
    }
    if (this.totalBytes < 0) this.totalBytes = 0
  }

  push(projectId: string, entry: HistoryEntry) {
    const stack = this.stackFor(projectId)
    const bytes = estimateBytes(entry)
    stack.past.push({ entry, bytes })
    this.totalBytes += bytes
    while (stack.past.length > MAX_ENTRIES) {
      const dropped = stack.past.shift()!
      this.totalBytes -= dropped.bytes
    }
    for (const item of stack.future) this.totalBytes -= item.bytes
    stack.future = []
    this.enforceBudget(projectId)
  }

  undo(projectId: string, current: HistoryEntry): HistoryEntry | undefined {
    const stack = this.stacks.get(projectId)
    if (!stack || !stack.past.length) return undefined
    this.touch(projectId, stack)
    const previous = stack.past.pop()!
    this.totalBytes -= previous.bytes
    const nextFuture: HistoryEntry = { ...current, label: previous.entry.label }
    const futureBytes = estimateBytes(nextFuture)
    stack.future.push({ entry: nextFuture, bytes: futureBytes })
    this.totalBytes += futureBytes
    while (stack.future.length > MAX_ENTRIES) {
      const dropped = stack.future.shift()!
      this.totalBytes -= dropped.bytes
    }
    this.enforceBudget(projectId)
    return previous.entry
  }

  redo(projectId: string, current: HistoryEntry): HistoryEntry | undefined {
    const stack = this.stacks.get(projectId)
    if (!stack || !stack.future.length) return undefined
    this.touch(projectId, stack)
    const next = stack.future.pop()!
    this.totalBytes -= next.bytes
    const nextPast: HistoryEntry = { ...current, label: next.entry.label }
    const pastBytes = estimateBytes(nextPast)
    stack.past.push({ entry: nextPast, bytes: pastBytes })
    this.totalBytes += pastBytes
    while (stack.past.length > MAX_ENTRIES) {
      const dropped = stack.past.shift()!
      this.totalBytes -= dropped.bytes
    }
    this.enforceBudget(projectId)
    return next.entry
  }

  canUndo(projectId?: string): boolean {
    if (!projectId) return false
    return (this.stacks.get(projectId)?.past.length ?? 0) > 0
  }

  canRedo(projectId?: string): boolean {
    if (!projectId) return false
    return (this.stacks.get(projectId)?.future.length ?? 0) > 0
  }

  peekUndo(projectId?: string): HistoryEntry | undefined {
    if (!projectId) return undefined
    return this.stacks.get(projectId)?.past.at(-1)?.entry
  }

  peekRedo(projectId?: string): HistoryEntry | undefined {
    if (!projectId) return undefined
    return this.stacks.get(projectId)?.future.at(-1)?.entry
  }

  /** Preserve committed execution ticket bindings across cached history snapshots
   * so undoing after a build/apply never orphans an active or finished server run. */
  preserveExecutionBinding(
    projectId: string,
    candidateId: string,
    field: 'buildTicket' | 'appliedTicket',
    ticket: string,
  ) {
    const stack = this.stacks.get(projectId)
    if (!stack) return
    const patchState = (state: Workspace): Workspace => {
      let changed = false
      const rounds = state.rounds.map((r) => {
        if (!r.candidates.some((c) => c.id === candidateId)) return r
        changed = true
        return {
          ...r,
          candidates: r.candidates.map((c) => (c.id === candidateId ? { ...c, [field]: ticket } : c)),
        }
      })
      return changed ? { ...state, rounds } : state
    }
    stack.past = stack.past.map((item) => ({
      ...item,
      entry: { ...item.entry, state: patchState(item.entry.state) },
    }))
    stack.future = stack.future.map((item) => ({
      ...item,
      entry: { ...item.entry, state: patchState(item.entry.state) },
    }))
  }

  clear(projectId?: string) {
    if (projectId) this.deleteStack(projectId)
    else {
      this.stacks.clear()
      this.totalBytes = 0
    }
  }
}
