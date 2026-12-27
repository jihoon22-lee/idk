import {
  isActive,
  type Job,
  type Project,
  type Session,
  type ProjectInfo,
  type Payload,
  type Options,
  type Attachment,
} from '@idk/contracts'
import { versionedPayload } from '@idk/engine'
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
  const r = await fetch('/api/' + path, {
    method,
    headers: {
      'x-idk-request': '1',
      ...(identity ? { 'x-idk-account': identity } : {}),
      ...(form || !data ? {} : { 'content-type': 'application/json' }),
    },
    body: form ? data : data ? JSON.stringify(data) : undefined,
    signal,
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
export const list = () => api<{ projects: ProjectInfo[] }>('projects')
export const preferences = () => api<{ items: string[] }>('preferences')
export const options = () => api<Options>('options')
export const get = (id: string) => api<Project>('projects/' + encodeURIComponent(id))
export const create = (title: string, state: Project['state']) =>
  api<Project>('projects', 'POST', { title, state })
export const update = (p: Project) =>
  api<Project>('projects/' + encodeURIComponent(p.id), 'PUT', {
    title: p.title,
    state: p.state,
    revision: p.revision,
  })
export const remove = (id: string) => api<void>('projects/' + encodeURIComponent(id), 'DELETE')
export const upload = (file: File) => {
  const body = new FormData()
  body.append('file', file)
  return api<Attachment>('uploads', 'POST', body)
}
export async function jobs(project: string) {
  let cursor = ''
  const acc: Job[] = []
  do {
    const res = await api<{ runs: Job[]; nextCursor?: string }>(
      `projects/${encodeURIComponent(project)}/runs` +
        (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
    )
    acc.push(...res.runs)
    cursor = res.nextCursor ?? ''
  } while (cursor)
  return acc
}
export const submit = (id: string, payload: Payload) =>
  api<Job>(`projects/${encodeURIComponent(id)}/runs`, 'POST', versionedPayload(payload))
export const cancel = (id: string) => api<Job>(`runs/${encodeURIComponent(id)}/cancel`, 'POST')
export function watch(id: string, onRun: (run: Job) => void) {
  const path = '/api/runs/' + encodeURIComponent(id) + '/events'
  let closed = false
  const events = new EventSource(path)
  const close = () => {
    closed = true
    events.close()
  }
  events.onmessage = (e) => {
    const job = JSON.parse(e.data) as Job
    if (!isActive(job)) close()
    onRun(job)
  }
  events.onerror = () => {
    if (!closed && events.readyState === 2)
      void api<Job>('runs/' + encodeURIComponent(id))
        .then((run) => {
          if (!closed) onRun(run)
        })
        .catch(() => {})
  }
  return close
}
