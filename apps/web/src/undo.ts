import type { Workspace } from '@idk/contracts'

export type HistoryEntry = {
  state: Workspace
  title: string
  label?: string
}

type Stack = {
  past: HistoryEntry[]
  future: HistoryEntry[]
}

const MAX_ENTRIES = 40

export class UndoStore {
  private stacks = new Map<string, Stack>()

  private stackFor(projectId: string): Stack {
    let stack = this.stacks.get(projectId)
    if (!stack) {
      stack = { past: [], future: [] }
      this.stacks.set(projectId, stack)
    }
    return stack
  }

  push(projectId: string, entry: HistoryEntry) {
    const stack = this.stackFor(projectId)
    stack.past.push(entry)
    if (stack.past.length > MAX_ENTRIES) {
      stack.past.splice(0, stack.past.length - MAX_ENTRIES)
    }
    stack.future = []
  }

  undo(projectId: string, current: HistoryEntry): HistoryEntry | undefined {
    const stack = this.stacks.get(projectId)
    if (!stack || !stack.past.length) return undefined
    const previous = stack.past.pop()!
    stack.future.push({ ...current, label: previous.label })
    if (stack.future.length > MAX_ENTRIES) {
      stack.future.splice(0, stack.future.length - MAX_ENTRIES)
    }
    return previous
  }

  redo(projectId: string, current: HistoryEntry): HistoryEntry | undefined {
    const stack = this.stacks.get(projectId)
    if (!stack || !stack.future.length) return undefined
    const next = stack.future.pop()!
    stack.past.push({ ...current, label: next.label })
    if (stack.past.length > MAX_ENTRIES) {
      stack.past.splice(0, stack.past.length - MAX_ENTRIES)
    }
    return next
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
    return this.stacks.get(projectId)?.past.at(-1)
  }

  peekRedo(projectId?: string): HistoryEntry | undefined {
    if (!projectId) return undefined
    return this.stacks.get(projectId)?.future.at(-1)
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
    stack.past = stack.past.map((e) => ({ ...e, state: patchState(e.state) }))
    stack.future = stack.future.map((e) => ({ ...e, state: patchState(e.state) }))
  }

  clear(projectId?: string) {
    if (projectId) this.stacks.delete(projectId)
    else this.stacks.clear()
  }
}
