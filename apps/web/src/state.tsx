import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type {
  ProjectMatch,
  ExecutionRequest,
  Job,
  Project,
  ProjectInfo,
  Session,
  Workspace,
  Options,
  Payload,
} from '@idk/contracts/lite'
import { bindExecution, isActive, ticketOf } from '@idk/contracts/lite'
import {
  uid,
  empty,
  now,
  visibleTickets,
  patchWorkspace,
  defaultSettings,
  acknowledge,
} from '@idk/engine/lite'
import * as api from './api.ts'
import { snapshotBytes } from './snapshot-size.ts'
import { noOptions, nav, failText, selectDefault, useNarrow } from './common.tsx'
import { samples, type Sample } from './sample-catalog.ts'
import { RunStreamStore, StreamProvider, useStreamForRun } from './state/streams.tsx'
import type {
  Front,
  Overlay,
  StreamBuffer,
  ToastItem,
  ToastOptions,
  UpdateOptions,
  WorkspaceView,
} from './state/types.ts'
import { UndoStore } from './undo.ts'
import { askConfirm } from './ConfirmDialog.tsx'

export { StreamProvider, useStreamForRun }
export type { Front, Overlay, StreamBuffer, ToastItem, ToastOptions, UpdateOptions, WorkspaceView }

const anonymous: Session = { mode: 'self', user: null, canRegister: true, openrouter: false }

function checkSize(next: Project) {
  if (snapshotBytes(next) > 6 * 1024 * 1024 - 1024)
    throw new Error('작업 공간 용량을 초과합니다. 결과를 내보내거나 새 탐색을 시작하세요.')
}

export function useWorkbench() {
  const [streams] = useState(() => new RunStreamStore())
  const [undoStore] = useState(() => new UndoStore())
  const [historyTick, setHistoryTick] = useState(0)
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('compare')
  const [session, sessionSet] = useState(anonymous)
  const [options, setOptions] = useState<Options>(noOptions)
  const [preferences, setPreferences] = useState<string[]>([])
  const [projects, setProjects] = useState<ProjectInfo[]>([])
  const [projectsNextCursor, setProjectsNextCursor] = useState<string | undefined>(undefined)
  const [locals, setLocals] = useState<Project[]>([])
  const localRef = useRef(new Map<string, Project>())
  const [project, setProject] = useState<Project>()
  const [jobs, setJobs] = useState<Job[]>([])
  const [overlay, show] = useState<Overlay>()
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const toast = toasts.at(-1)?.message ?? ''
  const [page, setPage] = useState<Front>('home')
  const [online, setOnline] = useState(navigator.onLine)
  const [loaded, load] = useState(false)
  const [loading, busy] = useState(false)
  const [settings, setSettings] = useState(defaultSettings)
  const [unsaved, setUnsaved] = useState('')
  const [saving, setSaving] = useState(0)
  const [creating, creatingSet] = useState(false)
  const creatingEpoch = useRef(-1)
  const [draft, setDraft] = useState('')
  const [target, focusResult] = useState<ProjectMatch>()
  const [requested, setRequested] = useState<string>()
  const [homePulse, pulse] = useState(0)
  const compact = useNarrow()
  const [sidebar, toggle] = useState(() => !window.matchMedia('(max-width:850px)').matches)
  const saveOnLogin = useRef<Project | undefined>(undefined)
  const undoRef = useRef<() => Promise<void>>(async () => {})
  const redoRef = useRef<() => Promise<void>>(async () => {})
  const knownConnections = useRef<Options>(noOptions)
  const current = useRef<Project | undefined>(undefined)
  const token = useRef(0)
  const opening = useRef<AbortController | undefined>(undefined)
  const detailsInFlight = useRef(new Map<string, Promise<void>>())
  const [identity, setIdentity] = useState(0)
  const [sending, record] = useState<string[]>([])
  const activeJobs = useRef<Job[]>([])
  const base = useRef<Project | undefined>(undefined)
  const version = useRef(0)
  const outstanding = useRef<{ change: ReturnType<typeof api.mutation>; snapshot: Project } | undefined>(
    undefined,
  )
  const [conflict, setConflict] = useState(false)
  const [recovering, recoveringSet] = useState(false)
  const broken = useRef('')
  const interrupted = useRef(false)
  const retryEpoch = useRef(-1)
  const save = useRef(Promise.resolve())
  const binding = useRef<Promise<void> | undefined>(undefined)
  const projectWatcher = useRef<{
    projectId: string
    close: () => void
    healthy: () => boolean
  } | null>(null)
  const watchedIds = useRef(new Set<string>())
  const signed = !!session.user

  // Refs synced on render so stable callbacks always read fresh state without churn.
  const jobsRef = useRef(jobs)
  jobsRef.current = jobs
  const sessionRef = useRef(session)
  sessionRef.current = session
  const signedRef = useRef(signed)
  signedRef.current = signed
  const optionsRef = useRef(options)
  optionsRef.current = options
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const compactRef = useRef(compact)
  compactRef.current = compact
  const sendingRef = useRef(sending)
  sendingRef.current = sending
  const conflictRef = useRef(conflict)
  conflictRef.current = conflict
  const recoveringRef = useRef(recovering)
  recoveringRef.current = recovering

  const dismissToast = useCallback((id: string) => {
    setToasts((list) => list.filter((item) => item.id !== id))
  }, [])

  const notify = useCallback((s: string, opts?: ToastOptions) => {
    const message = s.trim()
    if (!message) {
      setToasts([])
      return
    }
    const tone = opts?.tone ?? 'info'
    const duration = opts?.duration ?? (opts?.action || tone === 'error' ? 6500 : 5200)
    const entry: ToastItem = {
      id: uid(),
      message,
      tone,
      action: opts?.action,
      duration,
      createdAt: Date.now(),
    }
    setToasts((list) => {
      const filtered = list.filter((item) => item.message !== message || item.tone !== tone)
      return [...filtered.slice(-3), entry]
    })
  }, [])

  const problem = useCallback(
    (e: unknown) => {
      if (e instanceof api.ClientError && e.status === 401) show('login')
      notify(failText(e), { tone: 'error' })
    },
    [notify],
  )

  const safe = useCallback(
    (f: () => Promise<unknown>) => {
      void f().catch(problem)
    },
    [problem],
  )

  const refreshProjects = useCallback(async () => {
    const res = await api.list()
    setProjects(res.projects)
    setProjectsNextCursor(res.nextCursor)
  }, [])

  const loadMoreProjects = useCallback(async () => {
    if (!projectsNextCursor) return
    const res = await api.list(projectsNextCursor)
    setProjects((prev) => {
      const seen = new Set(prev.map((p) => p.id))
      return [...prev, ...res.projects.filter((p) => !seen.has(p.id))]
    })
    setProjectsNextCursor(res.nextCursor)
  }, [projectsNextCursor])

  const connections = useCallback(async (refresh = false) => {
    const result = await api.options(refresh)
    knownConnections.current = result
    setOptions(result)
    setSettings((s) => selectDefault(s, result))
    return result
  }, [])

  const userData = useCallback(
    async (s: Session) => {
      if (s.user) {
        const [, prefs] = await Promise.all([refreshProjects(), api.preferences(), connections()])
        setPreferences(prefs.items)
      } else {
        knownConnections.current = noOptions
        setProjects([])
        setOptions(noOptions)
        setSettings(defaultSettings())
        setPreferences([])
      }
    },
    [refreshProjects, connections],
  )

  const loadProject = useCallback(
    (p: Project | undefined, runs: Job[] = []) => {
      saveOnLogin.current = undefined
      detailsInFlight.current.clear()
      projectWatcher.current?.close()
      projectWatcher.current = null
      watchedIds.current.clear()
      streams.clearAll()
      record([])
      setJobs(runs)
      activeJobs.current = runs
      current.current = p
      base.current = p
      version.current++
      outstanding.current = undefined
      setConflict(false)
      recoveringSet(false)
      broken.current = ''
      interrupted.current = false
      setUnsaved('')
      setProject(p)
      setWorkspaceView('compare')
      setSaving(0)
      creatingSet(false)
      creatingEpoch.current = -1
      save.current = Promise.resolve()
      binding.current = undefined
    },
    [streams],
  )

  const rememberLocal = useCallback((p: Project) => {
    if (!localRef.current.has(p.id) && localRef.current.size >= 8)
      throw new Error('임시 비교가 8개 열려 있습니다. 하나를 저장하거나 닫고 다시 시도하세요.')
    localRef.current.delete(p.id)
    localRef.current.set(p.id, p)
    setLocals([...localRef.current.values()].reverse())
  }, [])

  const discardLocal = useCallback(
    (id: string) => {
      if (!localRef.current.delete(id)) return
      undoStore.clear(id)
      setHistoryTick((n) => n + 1)
      setLocals([...localRef.current.values()].reverse())
      if (current.current?.id === id) nav('home')
    },
    [undoStore],
  )

  const openLocal = useCallback(
    (title: string, state: Workspace) => {
      if (broken.current || saving) throw new Error('현재 작업을 먼저 저장하세요.')
      const id = 'guest/local-' + uid()
      const item = {
        id,
        title,
        state: { ...state, settings: selectDefault(state.settings, knownConnections.current) },
        revision: 0,
        updatedAt: now(),
      }
      checkSize(item)
      rememberLocal(item)
      show(undefined)
      nav(id)
    },
    [rememberLocal, saving],
  )

  const refresh = useCallback(
    async (s: Session) => {
      opening.current?.abort()
      const fetchController = (opening.current = new AbortController())
      const pos = ++token.current
      const route = location.hash.slice(1)
      if (route.startsWith('guest/local-') || localRef.current.has(route)) {
        const local = localRef.current.get(route)
        if (local) {
          if (current.current?.id !== route) loadProject(local)
          setPage('workspace')
        } else {
          loadProject(undefined)
          setPage('home')
          history.replaceState(null, '', '#home')
          notify('이 탭의 임시 비교를 찾을 수 없습니다. 내보낸 파일이 있다면 idk 파일 열기에서 불러오세요.')
        }
        busy(false)
        return
      }
      if (!route.startsWith('p/')) {
        const sample = samples.find((item) => route === 'guest/' + item.id)
        if (sample) {
          if (current.current?.id !== route) {
            busy(true)
            try {
              const { example } = await import('./samples.ts')
              const state = await example(sample)
              if (pos !== token.current) return
              state.settings = selectDefault(state.settings, knownConnections.current)
              loadProject({ id: route, title: sample.title, state, revision: 0, updatedAt: now() })
            } catch (e) {
              problem(e)
              nav('home')
              return
            }
          }
          setPage('workspace')
        } else {
          loadProject(undefined)
          if (route === 'examples' || route === 'projects') setPage(route)
          else setPage('home')
        }
        busy(false)
        return
      }
      if (!s.user) {
        setPage('home')
        show('login')
        return
      }
      const id = route.slice(2)
      if (current.current?.id === id) {
        setPage('workspace')
        busy(false)
        return
      }
      busy(true)
      try {
        const [next, rows] = await Promise.all([api.get(id), api.jobs(id, 'index', fetchController.signal)])
        if (pos !== token.current) return
        if (next.state.version !== 1 || !Array.isArray(next.state.rounds))
          throw new Error('이 프로젝트 형식은 현재 버전에서 열 수 없습니다.')
        const records = await api.details(rows, visibleTickets(next.state), fetchController.signal)
        if (pos !== token.current) return
        loadProject(next, api.mergeJobs(rows, records))
        setPage('workspace')
      } catch (e) {
        if (pos === token.current) {
          problem(e)
          nav('home')
        }
      } finally {
        if (pos === token.current) busy(false)
      }
    },
    [loadProject, notify, problem],
  )

  const bootstrap = useCallback(async () => {
    let s = anonymous
    try {
      s = await api.session()
      api.bindAccount(s.user?.id)
      sessionSet(s)
      setOnline(true)
      await userData(s)
      const connected = new URLSearchParams(location.search).get('openrouter')
      if (connected) {
        notify(connected === 'connected' ? 'OpenRouter에 연결했습니다.' : '연결을 완료하지 못했습니다.')
        history.replaceState(null, '', location.pathname + location.hash)
        if ('BroadcastChannel' in window) {
          const updates = new BroadcastChannel('idk-account')
          updates.postMessage('connections')
          updates.close()
        }
      }
    } catch {
      setOnline(false)
    } finally {
      load(true)
      await refresh(s)
    }
  }, [notify, refresh, userData])

  useEffect(() => {
    void bootstrap()
    return () => {
      opening.current?.abort()
      projectWatcher.current?.close()
      projectWatcher.current = null
      watchedIds.current.clear()
      streams.clearAll()
    }
  }, [bootstrap, streams])

  useEffect(() => {
    function handler() {
      saveOnLogin.current = undefined
      if (broken.current && current.current) {
        history.replaceState(null, '', '#p/' + current.current.id)
        notify(broken.current)
        return
      }
      show(undefined)
      if (compact) toggle(false)
      void save.current
        .catch(() => {})
        .then(() => {
          if (!broken.current) void refresh(session)
          else if (current.current) history.replaceState(null, '', '#p/' + current.current.id)
        })
    }
    if (!loaded) return
    addEventListener('hashchange', handler)
    return () => removeEventListener('hashchange', handler)
  }, [loaded, session, compact, notify, refresh])

  useEffect(() => toggle(!compact), [compact])

  useEffect(() => {
    if (!creating && !saving && !unsaved && !locals.length) return
    const beforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [creating, saving, unsaved, locals.length])

  const receive = useCallback(
    (job: api.RunUpdate) => {
      if (job.projectId !== current.current?.id) return
      if (!isActive(job)) {
        streams.clear(job.id)
        watchedIds.current.delete(job.id)
      }
      setJobs((list) => api.mergeUpdate(list, job))
    },
    [streams],
  )

  const hydrate = useCallback(async (tickets: Iterable<string | undefined>) => {
    const projectId = current.current?.id
    if (!projectId) return
    const map = detailsInFlight.current
    const needed = new Set(tickets)
    const missing = jobsRef.current.filter((j) => j.deferred && needed.has(ticketOf(j)))
    const pending = missing.filter((j) => !map.has(j.id))
    if (pending.length) {
      const promise = api
        .details(pending, new Set(pending.map(ticketOf)))
        .then((full) => {
          if (projectId === current.current?.id) setJobs((rows) => api.mergeJobs(rows, full))
        })
        .finally(() => {
          for (const j of pending) if (map.get(j.id) === promise) map.delete(j.id)
        })
      for (const j of pending) map.set(j.id, promise)
    }
    await Promise.all(missing.map((j) => map.get(j.id)))
    if (projectId !== current.current?.id) throw new Error('프로젝트가 바뀌어 불러오기를 멈췄습니다.')
  }, [])

  useEffect(() => {
    const running = jobs.filter(isActive)
    activeJobs.current = running
    const activeIds = new Set(running.map((r) => r.id))
    for (const prevId of watchedIds.current) {
      if (!activeIds.has(prevId)) {
        streams.clear(prevId)
        watchedIds.current.delete(prevId)
      }
    }
    const projectId = running[0]?.projectId
    if (!signed || !projectId || running.length === 0) {
      if (projectWatcher.current) {
        projectWatcher.current.close()
        projectWatcher.current = null
      }
      return
    }
    for (const id of activeIds) watchedIds.current.add(id)
    if (projectWatcher.current?.projectId !== projectId) {
      projectWatcher.current?.close()
      const handle = api.watchProject(
        projectId,
        receive,
        (delta) => {
          if (current.current?.id === projectId) streams.append(delta)
        },
        [...activeIds],
      )
      projectWatcher.current = { projectId, ...handle }
    }
  }, [jobs, receive, signed, streams])

  const hasActiveJobs = signed && jobs.some(isActive)
  useEffect(() => {
    if (!hasActiveJobs) return
    let pending = false
    const timer = setInterval(async () => {
      if (pending) return
      pending = true
      try {
        const w = projectWatcher.current
        const healthy = !!(w && w.projectId === current.current?.id && w.healthy())
        const nowMs = Date.now()
        const active = activeJobs.current.filter((j) => {
          if (!isActive(j)) return false
          if (!healthy) return true
          // Even when the multiplexed SSE stream is healthy (e.g. another sibling run is streaming),
          // poll any individual run that has not updated for >6s so a missed pre-connect completion recovers quickly.
          return nowMs - Date.parse(j.updatedAt) > 6_000
        })
        for (let i = 0; i < active.length; i += 2) {
          if (current.current?.id !== active[i].projectId) break
          await Promise.all(
            active.slice(i, i + 2).map((r) =>
              api
                .progress(r.id)
                .then(receive)
                .catch(() => {}),
            ),
          )
        }
      } finally {
        pending = false
      }
    }, 5_000)
    return () => clearInterval(timer)
  }, [hasActiveJobs, receive])

  const rememberProject = useCallback((info: ProjectInfo) => {
    setProjects((list) =>
      [info, ...list.filter((m) => m.id !== info.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    )
  }, [])

  const register = useCallback(
    (p: Project) => {
      const { state: _, ...info } = p
      rememberProject(info)
    },
    [rememberProject],
  )

  const markFailed = useCallback((e: unknown) => {
    const reason = failText(e)
    broken.current = reason
    if (e instanceof api.ClientError && e.status === 409) setConflict(true)
    interrupted.current =
      !(e instanceof api.ClientError) &&
      (e instanceof TypeError ||
        !navigator.onLine ||
        (e instanceof DOMException && e.name === 'TimeoutError'))
    if (interrupted.current) setOnline(false)
    setUnsaved(reason)
  }, [])

  const deliver = useCallback(
    async (next: Project, epoch: number) => {
      if (epoch !== version.current || !base.current || next.id !== base.current.id)
        throw new Error('저장할 프로젝트가 바뀌었습니다.')
      // If only the response was lost, replay exactly that receipt before sending newer edits.
      for (let step = 0; step < 2; step++) {
        const saved: Project = base.current!
        if (!outstanding.current && saved.state === next.state && saved.title === next.title) return
        const attempt: { change: ReturnType<typeof api.mutation>; snapshot: Project } =
          outstanding.current ?? {
            snapshot: next,
            change: api.mutation(saved, next),
          }
        outstanding.current = attempt
        const info = await api.update(attempt.snapshot.id, attempt.change)
        if (epoch !== version.current || current.current?.id !== info.id)
          throw new Error('저장할 프로젝트가 바뀌었습니다.')
        const snapshot: Project = { ...attempt.snapshot, ...info }
        base.current = snapshot
        const latest = current.current
        current.current =
          latest.state === attempt.snapshot.state && latest.title === attempt.snapshot.title
            ? snapshot
            : { ...latest, revision: info.revision }
        setProject(current.current)
        outstanding.current = undefined
        rememberProject(info)
        setOnline(true)
        if (attempt.snapshot === next || (next.state === snapshot.state && next.title === snapshot.title))
          return
      }
    },
    [rememberProject],
  )

  const update = useCallback(
    async (
      change: Partial<Workspace> | ((s: Workspace) => Workspace),
      title?: string,
      opts?: UpdateOptions,
    ) => {
      const original = version.current
      if (creatingEpoch.current === original)
        throw new Error('사본을 저장하고 있습니다. 잠시 후 다시 시도하세요.')
      while (binding.current) await binding.current
      if (original !== version.current) throw new Error('프로젝트가 변경됐습니다.')
      const p = current.current
      if (!p) throw new Error('프로젝트를 열어주세요.')
      if (broken.current) throw new Error(broken.current)
      const prevState = p.state
      const prevTitle = p.title
      const state = typeof change === 'function' ? change(prevState) : patchWorkspace(prevState, change)
      const nextTitle = title ?? prevTitle
      const next = { ...p, title: nextTitle, state, updatedAt: now() }
      checkSize(next)
      const isJobDispatch = (state.unconfirmed?.length ?? 0) > (prevState.unconfirmed?.length ?? 0)
      const changed = state !== prevState || nextTitle !== prevTitle
      const autoRecord =
        state.rounds !== prevState.rounds ||
        state.pins !== prevState.pins ||
        state.decisions !== prevState.decisions ||
        state.excluded !== prevState.excluded ||
        state.selection !== prevState.selection ||
        state.context !== prevState.context ||
        state.evaluations !== prevState.evaluations
      if (changed && !opts?.skipUndo && (opts?.undoLabel || (!isJobDispatch && autoRecord))) {
        undoStore.push(p.id, { state: prevState, title: prevTitle, label: opts?.undoLabel })
        setHistoryTick((n) => n + 1)
        if (opts?.undoLabel && !opts?.silentUndo) {
          notify(opts.undoLabel, {
            tone: opts.tone ?? 'info',
            action: { label: '실행 취소', run: () => safe(() => undoRef.current()) },
          })
        }
      }
      if (p.id.startsWith('guest/')) rememberLocal(next)
      setProject(next)
      current.current = next
      if (p.id.startsWith('guest/')) return
      const epoch = version.current
      setSaving((i) => i + 1)
      const pending = save.current
        .then(async () => {
          if (broken.current) throw new Error(broken.current)
          try {
            await deliver(next, epoch)
          } catch (e) {
            if (version.current === epoch) markFailed(e)
            throw e
          }
        })
        .finally(() => {
          if (version.current === epoch) setSaving((i) => Math.max(0, i - 1))
        })
      save.current = pending.catch(() => {})
      return pending
    },
    [deliver, markFailed, notify, rememberLocal, safe, undoStore],
  )

  const undo = useCallback(async () => {
    const p = current.current
    if (!p || binding.current || broken.current || creatingEpoch.current === version.current) return
    const snapshot = { state: p.state, title: p.title }
    const previous = undoStore.undo(p.id, snapshot)
    if (!previous) return
    setHistoryTick((n) => n + 1)
    if (!p.id.startsWith('guest/')) void hydrate(visibleTickets(previous.state)).catch(() => {})
    try {
      await update(() => previous.state, previous.title, { skipUndo: true })
    } catch (e) {
      undoStore.redo(p.id, { state: previous.state, title: previous.title })
      setHistoryTick((n) => n + 1)
      throw e
    }
    notify(previous.label ? '실행 취소 · ' + previous.label : '직전 작업을 되돌렸습니다.', {
      tone: 'info',
      action: { label: '다시 실행', run: () => safe(() => redoRef.current()) },
    })
  }, [hydrate, notify, safe, undoStore, update])

  const redo = useCallback(async () => {
    const p = current.current
    if (!p || binding.current || broken.current || creatingEpoch.current === version.current) return
    const snapshot = { state: p.state, title: p.title }
    const next = undoStore.redo(p.id, snapshot)
    if (!next) return
    setHistoryTick((n) => n + 1)
    if (!p.id.startsWith('guest/')) void hydrate(visibleTickets(next.state)).catch(() => {})
    try {
      await update(() => next.state, next.title, { skipUndo: true })
    } catch (e) {
      undoStore.undo(p.id, { state: next.state, title: next.title })
      setHistoryTick((n) => n + 1)
      throw e
    }
    notify(next.label ? '다시 실행 · ' + next.label : '작업을 다시 실행했습니다.', {
      tone: 'info',
      action: { label: '실행 취소', run: () => safe(() => undoRef.current()) },
    })
  }, [hydrate, notify, safe, undoStore, update])

  undoRef.current = undo
  redoRef.current = redo

  const canUndo = useMemo(() => undoStore.canUndo(project?.id), [undoStore, project?.id, historyTick])
  const canRedo = useMemo(() => undoStore.canRedo(project?.id), [undoStore, project?.id, historyTick])

  const retrySave = useCallback(async () => {
    const epoch = version.current
    if (recoveringRef.current || conflictRef.current || retryEpoch.current === epoch) return
    retryEpoch.current = epoch
    recoveringSet(true)
    try {
      await save.current
      const local = current.current
      if (!local || version.current !== epoch) return
      await deliver(local, epoch)
      interrupted.current = false
      broken.current = ''
      setUnsaved('')
      setConflict(false)
      notify('이 탭의 변경을 저장했습니다.')
    } catch (e) {
      if (version.current === epoch) markFailed(e)
      throw e
    } finally {
      if (retryEpoch.current === epoch) retryEpoch.current = -1
      if (version.current === epoch) recoveringSet(false)
    }
  }, [deliver, markFailed, notify])

  const reloadWorkspace = useCallback(
    async (p: Project) => {
      const epoch = version.current
      const rows = await api.jobs(p.id, 'index')
      const full = await api.details(rows, visibleTickets(p.state))
      if (epoch !== version.current || current.current?.id !== p.id) return
      loadProject(p, api.mergeJobs(rows, full))
      undoStore.clear(p.id)
      setHistoryTick((n) => n + 1)
      register(p)
      show(undefined)
      setIdentity((v) => v + 1)
      setOnline(true)
    },
    [loadProject, register, undoStore],
  )

  const retainLocal = useCallback(async () => {
    if (recoveringRef.current || !current.current) return
    const epoch = version.current
    recoveringSet(true)
    const local = current.current
    try {
      await save.current
      if (version.current !== epoch) return
      await api.savePoint(local, '충돌 사본 · ' + new Date().toLocaleString('ko-KR'), true)
      if (version.current !== epoch) return
      await reloadWorkspace(await api.get(local.id))
      notify('내 변경을 저장 지점에 보관하고 최신 버전을 열었습니다.')
    } finally {
      if (version.current === epoch) recoveringSet(false)
    }
  }, [notify, reloadWorkspace])

  const restorePoint = useCallback(
    async (id: string) => {
      const epoch = version.current
      await save.current
      const source = current.current
      if (!source || epoch !== version.current || broken.current)
        throw new Error('현재 변경을 먼저 저장하세요.')
      const nextProject = await api.restorePoint(source, id)
      if (epoch !== version.current) return
      try {
        await reloadWorkspace(nextProject)
      } catch (e) {
        markFailed(new api.ClientError('복원한 프로젝트를 다시 열어주세요.', 409))
        throw e
      }
      notify('저장 지점을 복원했습니다. 복원 전 상태도 남아 있습니다.')
    },
    [markFailed, notify, reloadWorkspace],
  )

  const persist = useCallback(
    async (title: string, state: Workspace) => {
      if (broken.current) throw new Error(broken.current)
      const epoch = version.current
      await save.current
      if (epoch !== version.current || broken.current) throw new Error('현재 작업을 먼저 확인하세요.')
      if (creatingEpoch.current === epoch) throw new Error('이미 프로젝트를 저장하고 있습니다.')
      let p: Project
      creatingEpoch.current = epoch
      creatingSet(true)
      try {
        p = await api.create(title, state)
      } finally {
        if (creatingEpoch.current === epoch) {
          creatingEpoch.current = -1
          creatingSet(false)
        }
      }
      if (epoch !== version.current) throw new Error('새 프로젝트는 내 프로젝트에서 확인하세요.')
      const original = current.current
      loadProject(p)
      if (original && localRef.current.has(original.id)) discardLocal(original.id)
      register(p)
      nav('p/' + p.id)
      setPage('workspace')
      return p
    },
    [discardLocal, loadProject, register],
  )

  const clearAccount = useCallback(() => {
    token.current++
    opening.current?.abort()
    localRef.current.clear()
    undoStore.clear()
    setHistoryTick((n) => n + 1)
    setLocals([])
    loadProject(undefined)
    setDraft('')
    setRequested(undefined)
    focusResult(undefined)
    setProjects([])
    setPreferences([])
    knownConnections.current = noOptions
    saveOnLogin.current = undefined
    setOptions(noOptions)
    setSettings(defaultSettings())
    setIdentity((i) => i + 1)
    setPage('home')
    setToasts([])
    show(undefined)
    busy(false)
    history.replaceState(null, '', '#home')
  }, [loadProject, undoStore])

  useEffect(() => {
    const disconnect = () => setOnline(false)
    const reconnect = () => {
      if (!navigator.onLine) return
      const epoch = version.current
      void api
        .session()
        .then((s) => {
          setOnline(true)
          if (s.user?.id !== session.user?.id) {
            clearAccount()
            void bootstrap()
          } else if (
            s.user &&
            epoch === version.current &&
            broken.current &&
            interrupted.current &&
            outstanding.current
          ) {
            // A save receipt only, never an inference, build, publish or source update.
            safe(retrySave)
          }
        })
        .catch(disconnect)
    }
    addEventListener('offline', disconnect)
    addEventListener('online', reconnect)
    return () => {
      removeEventListener('offline', disconnect)
      removeEventListener('online', reconnect)
    }
  }, [session, clearAccount, bootstrap, safe, retrySave])

  const connectAccount = useCallback(
    async (s: Session) => {
      // Save only the exact guest snapshot the user approved before opening login.
      const approved = saveOnLogin.current
      saveOnLogin.current = undefined
      if (sessionRef.current.user && sessionRef.current.user.id !== s.user?.id) clearAccount()
      api.bindAccount(s.user?.id)
      sessionSet(s)
      if ('BroadcastChannel' in window) {
        try {
          const ch = new BroadcastChannel('idk-account')
          ch.postMessage('session')
          ch.close()
        } catch {}
      }
      show(undefined)
      setOnline(true)
      await userData(s)
      if (!current.current?.id.startsWith('guest/')) await refresh(s)
      else if (s.user && approved && approved === current.current) {
        await persist(approved.title, {
          ...approved.state,
          settings: selectDefault(approved.state.settings, knownConnections.current),
        })
        notify('내 프로젝트에 사본을 저장했습니다.')
      }
    },
    [clearAccount, notify, persist, refresh, userData],
  )

  const signOut = useCallback(async () => {
    if (
      localRef.current.size &&
      !(await askConfirm({
        title: '로그아웃',
        message: '로그아웃하면 이 탭에서 저장하지 않은 임시 비교가 모두 사라집니다. 로그아웃할까요?',
        confirmLabel: '로그아웃',
        danger: true,
      }))
    )
      return
    await save.current
    if (broken.current) throw new Error('저장되지 않은 변경을 먼저 확인해 주세요.')
    await api.api('auth/logout', 'POST')
    api.bindAccount()
    clearAccount()
    if ('BroadcastChannel' in window) {
      try {
        const ch = new BroadcastChannel('idk-account')
        ch.postMessage('session')
        ch.close()
      } catch {}
    }
    const next = await api.session()
    sessionSet(next)
    await userData(next)
  }, [clearAccount, userData])

  useEffect(() => {
    if (!session.user) return
    const check = () => {
      api
        .session()
        .then((next) => {
          if (next.user?.id !== session.user?.id) {
            clearAccount()
            api.bindAccount(next.user?.id)
            sessionSet(next)
            safe(() => userData(next))
            notify('로그인 계정이 변경되어 이전 작업 공간을 닫았습니다.')
          } else if (next.openrouter !== session.openrouter) {
            sessionSet(next)
            safe(connections)
            notify(next.openrouter ? 'OpenRouter에 연결했습니다.' : 'OpenRouter 연결이 해제됐습니다.')
          }
        })
        .catch(() => {})
    }
    const updates = 'BroadcastChannel' in window ? new BroadcastChannel('idk-account') : null
    if (updates) updates.onmessage = check
    const returning = () => {
      if (!document.hidden) check()
    }
    document.addEventListener('visibilitychange', returning)
    return () => {
      updates?.close()
      document.removeEventListener('visibilitychange', returning)
    }
  }, [session, clearAccount, safe, userData, notify, connections])

  const saveSample = useCallback(async () => {
    const currentSample = current.current
    if (!currentSample?.id.startsWith('guest/')) return
    if (!signedRef.current) {
      saveOnLogin.current = currentSample
      show('login')
      return
    }
    await persist(currentSample.title, {
      ...currentSample.state,
      settings: selectDefault(currentSample.state.settings, optionsRef.current),
    })
    notify('내 프로젝트에 사본을 저장했습니다.')
  }, [notify, persist])

  const openMatch = useCallback(
    (item: ProjectMatch) => {
      if (!item || broken.current) {
        if (broken.current) notify(broken.current, { tone: 'error' })
        return
      }
      show(undefined)
      focusResult(item.roundId ? item : undefined)
      nav(item.id.startsWith('guest/') ? item.id : 'p/' + item.id)
    },
    [notify],
  )

  const openExample = useCallback(async (sample: Sample) => {
    nav('guest/' + sample.id)
  }, [])

  const cancelLogin = useCallback(() => {
    saveOnLogin.current = undefined
    show(undefined)
  }, [])

  const fileProject = useCallback(
    async (p: ProjectInfo, change: Parameters<typeof api.fileProject>[1]) => {
      if (current.current?.id === p.id) await save.current
      const latest = await api.fileProject(p.id, change)
      rememberProject(latest)
      if (current.current?.id === p.id) {
        if (latest.bucket === 'trash') {
          loadProject(undefined)
          nav('projects')
        } else {
          const patch = {
            starred: latest.starred,
            bucket: latest.bucket,
            revision: latest.revision,
            updatedAt: latest.updatedAt,
          }
          current.current = { ...current.current, ...patch }
          if (base.current?.id === p.id) {
            base.current = { ...base.current, ...patch }
          }
          setProject(current.current)
        }
      }
      return latest
    },
    [loadProject, rememberProject],
  )

  const removeProject = useCallback(
    async (id: string) => {
      await save.current
      const p = current.current
      if (!p || p.id !== id || broken.current) throw new Error('현재 변경을 먼저 확인하세요.')
      await fileProject(p, { bucket: 'trash', revision: p.revision })
      notify('휴지통으로 이동했습니다. 내 프로젝트에서 복원할 수 있습니다.')
      show(undefined)
    },
    [fileProject, notify],
  )

  const purgeProject = useCallback(
    async (p: ProjectInfo) => {
      if (p.bucket !== 'trash') throw new Error('휴지통에서만 영구 삭제할 수 있습니다.')
      await api.remove(p)
      setProjects((list) => list.filter((item) => item.id !== p.id))
      notify('프로젝트를 영구 삭제했습니다.')
    },
    [notify],
  )

  const submitExecution = useCallback(
    async (projectId: string, candidateId: string, request: ExecutionRequest) => {
      if (
        binding.current ||
        broken.current ||
        !projectId ||
        projectId.startsWith('guest/') ||
        current.current?.id !== projectId
      )
        throw new Error('프로젝트 상태와 진행 중인 저장을 확인하세요.')
      const epoch = version.current
      setSaving((n) => n + 1)
      const pending = save.current.then(async () => {
        const p = base.current
        if (
          !p ||
          p.id !== projectId ||
          epoch !== version.current ||
          broken.current ||
          p.state !== current.current?.state
        )
          throw new Error('현재 변경을 먼저 저장하세요.')
        const link = { candidateId, revision: p.revision }
        const payload = { ...request, binding: link }
        const state = bindExecution(p.state, payload)
        if (!state) throw new Error('실행할 후보를 다시 확인하세요.')
        // Only the server can commit this transition. A missing response triggers a read, never a new run.
        let job: Job
        try {
          job = await api.submit(projectId, payload)
        } catch (e) {
          if (e instanceof api.ClientError && e.status >= 400 && e.status < 500) {
            if (e.code === 'REVISION_CONFLICT' && version.current === epoch) markFailed(e)
            throw e
          }
          const index = await api.jobs(projectId, 'index')
          const full = await api.details(index, new Set([payload.ticket]))
          const registered = full.find((r) => ticketOf(r) === payload.ticket)
          if (!registered)
            throw new Error(
              '실행 등록을 확인하지 못했습니다. 실행 기록을 확인하세요. 자동으로 재전송하지 않습니다.',
            )
          job = registered
        }
        if (version.current !== epoch || current.current?.id !== projectId)
          throw new Error('작업 공간이 변경됐습니다.')
        const bound = job.payload.binding as ExecutionRequest['binding']
        if (
          job.projectId !== projectId ||
          ticketOf(job) !== payload.ticket ||
          job.payload.kind !== request.kind ||
          bound?.revision !== p.revision ||
          bound.candidateId !== candidateId
        ) {
          throw new Error(
            '요청과 등록한 실행의 버전을 확인할 수 없습니다. 새로고침 후 실행 기록을 확인하세요.',
          )
        }
        const committed = { ...current.current, state, revision: p.revision + 1, updatedAt: job.createdAt }
        base.current = committed
        current.current = committed
        undoStore.preserveExecutionBinding(
          projectId,
          candidateId,
          request.kind === 'apply' ? 'appliedTicket' : 'buildTicket',
          payload.ticket,
        )
        setProject(committed)
        register(committed)
        receive(job)
        return job
      })
      const barrier = pending
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          if (epoch === version.current) {
            binding.current = undefined
            setSaving((n) => Math.max(0, n - 1))
          }
        })
      binding.current = barrier
      save.current = barrier
      return pending
    },
    [markFailed, receive, register, undoStore],
  )

  const submit = useCallback(
    async (p: Payload, id?: string) => {
      const targetId = id ?? current.current?.id
      if (!targetId || targetId.startsWith('guest/')) throw new Error('내 프로젝트에 저장해 주세요.')
      const job = await api.submit(targetId, p)
      receive(job)
      return job
    },
    [receive],
  )

  const cancel = useCallback(
    async (job: Job) => {
      receive(await api.cancel(job.id))
    },
    [receive],
  )

  const launch = useCallback(
    async (payloads: Payload[], id: string) => {
      const tickets = payloads.map((p) => p.ticket)
      record((list) => [...new Set([...list, ...tickets])])
      try {
        const submitted = await Promise.allSettled(payloads.map((p) => submit(p, id)))
        if (current.current?.id !== id) return submitted
        const accepted = new Set(
          submitted.flatMap((r) => (r.status === 'fulfilled' ? [ticketOf(r.value)] : [])),
        )
        const failures: Record<string, string> = {}
        if (submitted.some((v) => v.status === 'rejected')) {
          // The server may already have accepted a request whose HTTP response was lost.
          try {
            const index = await api.jobs(id, 'index')
            const recent = await api.details(index, new Set(tickets))
            recent.forEach((j) => {
              receive(j)
              accepted.add(ticketOf(j))
            })
          } catch {}
          submitted.forEach((r, i) => {
            const k = payloads[i].ticket
            if (r.status === 'rejected' && !accepted.has(k)) failures[k] = failText(r.reason)
          })
        }
        if (current.current?.id === id) {
          await update((s) => acknowledge(s, [...accepted], failures), undefined, { skipUndo: true })
          if (Object.keys(failures).length)
            notify([...new Set(Object.values(failures))].join(' · '), { tone: 'error' })
        }
        return submitted
      } finally {
        record((list) => list.filter((k) => !tickets.includes(k)))
      }
    },
    [notify, receive, submit, update],
  )

  const recover = useCallback(
    async (ticket: string) => {
      const p = current.current
      if (!p || sendingRef.current.includes(ticket)) return
      const index = await api.jobs(p.id, 'index')
      const request = p.state.unconfirmed?.find((d) => d.targets.some((t) => t.ticket === ticket))
      const wanted = visibleTickets(p.state)
      for (const id of request?.parentIds ?? []) {
        const t = p.state.rounds.flatMap((r) => r.candidates).find((c) => c.id === id)?.ticket
        if (t) wanted.add(t)
      }
      wanted.add(ticket)
      const full = await api.details(index, wanted)
      if (current.current?.id !== p.id) return
      const list = api.mergeJobs(index, full)
      setJobs((rows) => api.mergeJobs(rows, list))
      if (list.some((j) => ticketOf(j) === ticket)) {
        await update((s) => acknowledge(s, [ticket]), undefined, { skipUndo: true })
        return
      }
      const { dispatchFor } = await import('@idk/engine')
      const original = dispatchFor(p.state, list, ticket)
      await launch([original], p.id)
    },
    [launch, update],
  )

  const home = useCallback((prompt = '') => {
    setDraft(prompt)
    pulse((n) => n + 1)
    nav('home')
    show(undefined)
    if (compactRef.current) toggle(false)
  }, [])

  const ask = useCallback(
    (query: string) => {
      setRequested(query)
      home(query)
    },
    [home],
  )

  const newBlank = useCallback(
    async (title = '새 프로젝트') => {
      if (!signedRef.current) return show('login')
      await persist(title, empty(selectDefault(settingsRef.current, optionsRef.current)))
    },
    [persist],
  )

  return useMemo(
    () => ({
      streams,
      signed,
      online,
      loaded,
      cancelLogin,
      identity,
      sending,
      recover,
      hydrate,
      session,
      options,
      projects,
      project,
      jobs,
      page,
      loading,
      toast,
      toasts,
      dismissToast,
      notify,
      problem,
      safe,
      canUndo,
      canRedo,
      undo,
      redo,
      workspaceView,
      setWorkspaceView,
      home,
      openExample,
      locals,
      openLocal,
      discardLocal,
      openMatch,
      target,
      focusResult,
      update,
      persist,
      submit,
      submitExecution,
      cancel,
      launch,
      saving,
      creating,
      unsaved,
      setProjects,
      show,
      overlay,
      sidebar,
      toggle,
      compact,
      connectAccount,
      signOut,
      connections,
      refreshProjects,
      hasMoreProjects: !!projectsNextCursor,
      loadMoreProjects,
      fileProject,
      purgeProject,
      removeProject,
      retrySave,
      retainLocal,
      restorePoint,
      conflict,
      recovering,
      newBlank,
      saveSample,
      preferences,
      setPreferences,
      settings,
      setSettings,
      draft,
      setDraft,
      requested,
      ask,
      homePulse,
      current,
    }),
    [
      streams,
      signed,
      online,
      loaded,
      cancelLogin,
      identity,
      sending,
      recover,
      hydrate,
      session,
      options,
      projects,
      project,
      jobs,
      page,
      loading,
      toast,
      toasts,
      dismissToast,
      notify,
      problem,
      safe,
      canUndo,
      canRedo,
      undo,
      redo,
      workspaceView,
      setWorkspaceView,
      home,
      openExample,
      locals,
      openLocal,
      discardLocal,
      openMatch,
      target,
      update,
      persist,
      submit,
      submitExecution,
      cancel,
      launch,
      saving,
      creating,
      unsaved,
      overlay,
      sidebar,
      compact,
      connectAccount,
      signOut,
      connections,
      refreshProjects,
      projectsNextCursor,
      loadMoreProjects,
      fileProject,
      purgeProject,
      removeProject,
      retrySave,
      retainLocal,
      restorePoint,
      conflict,
      recovering,
      newBlank,
      saveSample,
      preferences,
      settings,
      draft,
      requested,
      homePulse,
    ],
  )
}

export type Controller = ReturnType<typeof useWorkbench>
const Context = createContext<Controller | null>(null)
export const useApp = () => useContext(Context)!
export function AppContext({ value, children }: { value: Controller; children: ReactNode }) {
  return (
    <StreamProvider store={value.streams}>
      <Context.Provider value={value}>{children}</Context.Provider>
    </StreamProvider>
  )
}
export const AppProvider = AppContext
