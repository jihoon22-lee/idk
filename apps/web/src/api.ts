import {
  editsBetween,
  type Bucket,
  type Checkpoint,
  type ExplorationPreset,
  type ExplorationPresetConfig,
  isActive,
  ticketOf,
  type Job,
  type Project,
  type ProbeResult,
  type Session,
  type ProjectInfo,
  type ProjectMatch,
  type Payload,
  type Options,
  type Attachment,
  type StreamDelta,
  type Via,
} from '@idk/contracts/lite'
import { versionedPayload } from '@idk/engine/lite'
let identity: string | undefined
let generation = 0
export function bindAccount(id?: string) {
  if (identity !== id) {
    identity = id
    generation++
  }
}
export class ClientError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message)
  }
}
export async function api<T>(path: string, method = 'GET', data?: unknown, signal?: AbortSignal): Promise<T> {
  const form = data instanceof FormData
  const owner = generation
  const timeout = AbortSignal.timeout(path === 'uploads' ? 120000 : 45000)
  const r = await fetch('/api/' + path, {
    method,
    headers: {
      'x-idk-request': '1',
      ...(identity ? { 'x-idk-account': identity } : {}),
      ...(form || !data ? {} : { 'content-type': 'application/json' }),
    },
    body: form ? data : data ? JSON.stringify(data) : undefined,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!r.ok) {
    const problem = await r.json().catch(() => ({}))
    throw new ClientError(problem.error || '서버에 연결하지 못했습니다.', r.status, problem.code)
  }
  const result = (r.status === 204 ? undefined : await r.json()) as T
  if (owner !== generation) throw new ClientError('로그인 계정이 변경됐습니다.', 409)
  return result
}
export const session = () => api<Session>('session')
export const authenticate = (action: 'login' | 'register', email: string, password: string) =>
  api<Session>('auth/' + action, 'POST', { email, password })
export const list = (cursor?: string, limit = 100) => {
  const params = new URLSearchParams({ bucket: 'all', limit: String(limit) })
  if (cursor) params.set('cursor', cursor)
  return api<{ projects: ProjectInfo[]; nextCursor?: string }>('projects?' + params.toString())
}
export const findPage = (q: string, cursor?: string, signal?: AbortSignal) =>
  api<{ items: ProjectMatch[]; more: boolean; nextCursor?: string }>(
    'find',
    'POST',
    cursor ? { q, cursor } : { q },
    signal,
  )
export const uploadsPage = (cursor?: string, limit = 100) => {
  const params = new URLSearchParams({ limit: String(limit) })
  if (cursor) params.set('cursor', cursor)
  return api<{ uploads: Attachment[]; nextCursor?: string }>('uploads?' + params.toString())
}
export const preferences = () => api<{ items: string[] }>('preferences')
export const options = (refresh = false) => api<Options>(refresh ? 'options?refresh=1' : 'options')
export const probeProvider = (provider: string, via: Via) =>
  api<ProbeResult>('providers/probe', 'POST', { provider, via })
export const get = (id: string) => api<Project>('projects/' + encodeURIComponent(id))
export async function create(title: string, state: Project['state']): Promise<Project> {
  const creationReceipt = crypto.randomUUID()
  const owner = generation
  let result: ProjectInfo
  try {
    result = await api<ProjectInfo>('projects', 'POST', { title, state, creationReceipt })
  } catch (e) {
    if (owner !== generation || (e instanceof ClientError && e.status < 500)) throw e
    // Look up an accepted create without transferring a second copy or launching a job.
    try {
      result = await api<ProjectInfo>('projects/created/' + creationReceipt)
    } catch {
      throw new Error('생성 여부를 확인하지 못했습니다. 연결 후 내 프로젝트를 먼저 확인하세요.')
    }
  }
  if (result.revision !== 1 || owner !== generation)
    throw new Error('새 프로젝트의 변경 사항을 내 프로젝트에서 확인하세요.')
  return { ...result, state }
}
export function mutation(prior: Project, next: Project) {
  if (prior.id !== next.id) throw new Error('저장 대상이 변경됐습니다.')
  const edits = editsBetween(prior.state, next.state)
  return { receipt: crypto.randomUUID(), title: next.title, revision: prior.revision, edits }
}
const pathFor = (id: string) => 'projects/' + encodeURIComponent(id)
export const update = (id: string, body: ReturnType<typeof mutation>) =>
  api<ProjectInfo>(pathFor(id), 'PATCH', body)
export const fileProject = (
  id: string,
  change: { starred: boolean } | { bucket: Bucket; revision: number },
) => api<ProjectInfo>(pathFor(id) + '/filing', 'PATCH', change)
export const remove = (project: ProjectInfo) =>
  api<void>(pathFor(project.id), 'DELETE', { revision: project.revision })
const points = (id: string) => pathFor(id) + '/checkpoints'
export const checkpoints = (id: string) => api<{ items: Checkpoint[] }>(points(id))
export const savePoint = (p: Project, name: string, local = false) =>
  api<Checkpoint>(points(p.id), 'POST', {
    revision: p.revision,
    name,
    ...(local ? { local: { title: p.title, state: p.state } } : {}),
  })
export const restorePoint = (p: Project, point: string) =>
  api<Project>(points(p.id) + '/' + encodeURIComponent(point) + '/restore', 'POST', { revision: p.revision })
export const removePoint = (project: string, point: string) =>
  api<void>(points(project) + '/' + encodeURIComponent(point), 'DELETE')
export const upload = (file: File) => {
  const body = new FormData()
  body.append('file', file)
  return api<Attachment>('uploads', 'POST', body)
}
export async function jobs(project: string, view: 'all' | 'index' = 'all', signal?: AbortSignal) {
  let cursor = ''
  const acc: Job[] = []
  const seen = new Set<string>()
  const path = 'projects/' + encodeURIComponent(project) + '/runs'
  do {
    const params = new URLSearchParams({ view, limit: view === 'index' ? '100' : '50' })
    if (cursor) params.set('cursor', cursor)
    const res = await api<{ runs: Job[]; nextCursor?: string }>(path + '?' + params, 'GET', undefined, signal)
    for (const job of res.runs)
      if (!seen.has(job.id)) {
        seen.add(job.id)
        acc.push(job)
      }
    if (!res.nextCursor) break
    if (cursor === res.nextCursor || !seen.has(res.nextCursor))
      throw new Error('실행 이력을 이어서 읽지 못했습니다.')
    cursor = res.nextCursor
  } while (cursor)
  return acc
}

export async function details(rows: Job[], tickets: Set<string>, signal?: AbortSignal) {
  const requested = rows.filter((j) => j.deferred && tickets.has(ticketOf(j)))
  const result: Job[] = []
  // Keep HTTP/1.1 slots free for cancellation and SSE while reading large bodies.
  for (let start = 0; start < requested.length; start += 2) {
    const page = await Promise.all(
      requested.slice(start, start + 2).map(async (j) => {
        const full = await api<Job>('runs/' + encodeURIComponent(j.id), 'GET', undefined, signal)
        if (
          full.projectId !== j.projectId ||
          full.id !== j.id ||
          ticketOf(full) !== ticketOf(j) ||
          full.deferred
        )
          throw new Error('선택한 실행과 응답이 일치하지 않습니다.')
        return full
      }),
    )
    result.push(...page)
  }
  return result
}

// Responses for details, the index, cancellation and SSE arrive independently.
// A run's request is immutable and its lifecycle only moves forward.
function mergeRun(previous: Job, received: Job): Job {
  if (previous.projectId !== received.projectId) return previous
  if (!isActive(previous)) {
    // Only an expanded copy of the same terminal result can add anything.
    return previous.deferred && !received.deferred && previous.status === received.status
      ? received
      : previous
  }
  if (!isActive(received)) {
    // Keep the live stream open until it brings the full result for a loaded run.
    return !previous.deferred && received.deferred ? previous : received
  }

  const stale =
    (previous.status === 'running' && received.status === 'queued') ||
    (previous.status === received.status &&
      (received.updatedAt < previous.updatedAt ||
        (received.updatedAt === previous.updatedAt && received.logs.length < previous.logs.length)))
  const newest = stale ? previous : received
  const details = received.deferred && !previous.deferred ? previous : received
  const logs = newest.logs.length ? newest.logs : stale ? received.logs : previous.logs
  const cancelRequested = previous.cancelRequested || received.cancelRequested
  if (
    previous.updatedAt === newest.updatedAt &&
    previous.status === newest.status &&
    previous.cancelRequested === cancelRequested &&
    previous.deferred === details.deferred &&
    previous.logs.length === logs.length &&
    previous.logs.every((line, i) => line === logs[i])
  )
    return previous
  return { ...details, status: newest.status, updatedAt: newest.updatedAt, logs, cancelRequested }
}

export function mergeJobs(existing: Job[], next: Job[]) {
  if (!next.length) return existing
  const map = new Map(existing.map((j) => [j.id, j]))
  let changed = false
  for (const job of next) {
    const prev = map.get(job.id)
    const merged = prev ? mergeRun(prev, job) : job
    if (merged === prev) continue
    changed = true
    map.set(job.id, merged)
  }
  return changed
    ? Array.from(map.values()).sort(
        (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      )
    : existing
}

export const submit = (id: string, payload: Payload) =>
  api<Job>(`projects/${encodeURIComponent(id)}/runs`, 'POST', versionedPayload(payload))
export const cancel = (id: string) => api<Job>(`runs/${encodeURIComponent(id)}/cancel`, 'POST')
export type RunUpdate =
  | Job
  | (Pick<Job, 'id' | 'projectId' | 'status' | 'logs' | 'createdAt' | 'updatedAt' | 'cancelRequested'> & {
      progress: true
    })
export function mergeUpdate(rows: Job[], update: RunUpdate) {
  if (!('progress' in update)) return mergeJobs(rows, [update])
  const prior = rows.find((row) => row.id === update.id && row.projectId === update.projectId)
  if (!prior || !isActive(prior) || !isActive(update)) return rows
  return mergeJobs(rows, [
    {
      ...prior,
      status: update.status,
      updatedAt: update.updatedAt,
      logs: update.logs,
      cancelRequested: update.cancelRequested,
    },
  ])
}

export type RunDelta = StreamDelta & { id: string; seq: number }

function parseDelta(expectedId: string | undefined, data: string): RunDelta | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(data)
  } catch {
    return undefined
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const frame = raw as Record<string, unknown>
  if (typeof frame.id !== 'string' || !frame.id) return undefined
  if (expectedId !== undefined && frame.id !== expectedId) return undefined
  if (typeof frame.seq !== 'number' || !Number.isFinite(frame.seq) || frame.seq < 0) return undefined
  if (frame.text !== undefined && typeof frame.text !== 'string') return undefined
  if (frame.reasoning !== undefined && typeof frame.reasoning !== 'string') return undefined
  if (frame.text === undefined && frame.reasoning === undefined) return undefined
  const delta: RunDelta = { id: frame.id, seq: frame.seq }
  if (typeof frame.text === 'string') delta.text = frame.text
  if (typeof frame.reasoning === 'string') delta.reasoning = frame.reasoning
  return delta
}

export const progress = (id: string) => api<RunUpdate>('runs/' + encodeURIComponent(id) + '?view=progress')
export function watch(id: string, onRun: (run: RunUpdate) => void, onDelta?: (delta: RunDelta) => void) {
  const path = '/api/runs/' + encodeURIComponent(id) + '/events?view=progress'
  let closed = false
  let alive = 0
  const events = new EventSource(path)
  const close = () => {
    closed = true
    events.close()
  }
  events.addEventListener('alive', () => {
    if (!closed) alive = Date.now()
  })
  events.addEventListener('delta', (e) => {
    if (closed) return
    const data = (e as MessageEvent<unknown>).data
    if (typeof data !== 'string') return
    const delta = parseDelta(id, data)
    if (!delta) return
    alive = Date.now()
    onDelta?.(delta)
  })
  events.onmessage = (e) => {
    if (closed) return
    try {
      const job = JSON.parse(e.data) as RunUpdate
      if (job.id !== id || (!('progress' in job) && !job.payload) || !Array.isArray(job.logs)) return
      alive = Date.now()
      if (!isActive(job)) close()
      onRun(job)
    } catch {
      // Polling can recover an incomplete event without changing the execution.
      alive = 0
    }
  }
  events.onerror = () => {
    alive = 0
    if (!closed && events.readyState === 2)
      void progress(id)
        .then((run) => {
          if (!closed) onRun(run)
        })
        .catch(() => {})
  }
  return { close, healthy: () => !closed && Date.now() - alive < 25_000 }
}

/** Multiplexed per-project SSE stream covering all active runs over a single connection. */
export function watchProject(
  projectId: string,
  onRun: (run: RunUpdate) => void,
  onDelta?: (delta: RunDelta) => void,
  ids?: string[],
) {
  const params = new URLSearchParams({ view: 'progress' })
  if (ids?.length) params.set('ids', ids.slice(0, 32).join(','))
  const path = '/api/projects/' + encodeURIComponent(projectId) + '/events?' + params.toString()
  let closed = false
  let alive = 0
  const events = new EventSource(path)
  const close = () => {
    closed = true
    events.close()
  }
  events.addEventListener('alive', () => {
    if (!closed) alive = Date.now()
  })
  events.addEventListener('delta', (e) => {
    if (closed) return
    const data = (e as MessageEvent<unknown>).data
    if (typeof data !== 'string') return
    const delta = parseDelta(undefined, data)
    if (!delta) return
    alive = Date.now()
    onDelta?.(delta)
  })
  events.onmessage = (e) => {
    if (closed) return
    try {
      const job = JSON.parse(e.data) as RunUpdate
      if (
        !job ||
        typeof job.id !== 'string' ||
        job.projectId !== projectId ||
        (!('progress' in job) && !job.payload) ||
        !Array.isArray(job.logs)
      )
        return
      alive = Date.now()
      onRun(job)
    } catch {
      alive = 0
    }
  }
  events.onerror = () => {
    alive = 0
  }
  return { close, healthy: () => !closed && Date.now() - alive < 25_000 }
}

export const listPresets = (signal?: AbortSignal) =>
  api<{ presets: ExplorationPreset[] }>('presets', 'GET', undefined, signal)
export const createPreset = (name: string, config: ExplorationPresetConfig) =>
  api<ExplorationPreset>('presets', 'POST', { name, config })
export const deletePreset = (id: string) => api<void>('presets/' + encodeURIComponent(id), 'DELETE')
