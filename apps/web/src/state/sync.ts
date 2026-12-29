import type { Project, ProjectInfo, Workspace } from '@idk/contracts/lite'

/** Pure project synchronization helpers separated from React state hooks for unit testing. */

export function isGuestProjectId(id?: string): boolean {
  return Boolean(id && id.startsWith('guest/'))
}

export function reconcileProjectRevision(
  current: Project | undefined,
  incoming: Pick<Project, 'id' | 'revision' | 'updatedAt'> & Partial<Pick<Project, 'title' | 'state'>>,
): Project | undefined {
  if (!current || current.id !== incoming.id) return current
  if (incoming.revision < current.revision) return current
  return {
    ...current,
    revision: incoming.revision,
    updatedAt: incoming.updatedAt,
    title: incoming.title ?? current.title,
    state: incoming.state ?? current.state,
  }
}

export function upsertProjectSummary(list: ProjectInfo[], item: ProjectInfo): ProjectInfo[] {
  const without = list.filter((p) => p.id !== item.id)
  return [item, ...without].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function activeRoundOf(state: Workspace | undefined) {
  if (!state?.rounds.length) return undefined
  return state.rounds.find((r) => r.id === state.active) ?? state.rounds.at(-1)
}
