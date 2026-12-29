import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Ban,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CodeXml,
  Columns2,
  FolderGit2,
  Layers,
  Link2,
  Maximize2,
  Merge,
  MessageCircle,
  Monitor,
  Pencil,
  Smartphone,
  Square,
  Tablet,
  Unlink2,
  X,
} from 'lucide-react'
import {
  actions,
  jobSchema,
  type Artifact,
  type Candidate,
  type Constraint,
  type ElementPin,
  type Format,
  type Job,
  type Payload,
  type Round,
} from '@idk/contracts'
import {
  activeRound,
  availableSelections,
  confirmCandidate,
  contentOf,
  dispatch,
  editVersion,
  mark,
  patchWorkspace,
  pendingImpact,
  pin,
  reject,
  runFor,
  setFocus,
  uid,
  now,
  visibleTickets,
} from '@idk/engine'
import { newReview, recordReview } from '@idk/engine/match'
import { useApp } from './state.tsx'
import {
  blankArtifact,
  Busy,
  classNames,
  clean,
  Empty,
  Menu,
  Modal,
  routeName,
  useNarrow,
} from './common.tsx'
import Composer, { type Request } from './Composer.tsx'
import { PreviewFrame } from './Preview.tsx'
import { EditDocument } from './Document.tsx'
import { Evaluation, Impact, Remember } from './Feedback.tsx'
import type { SourceProps } from './buildProps.ts'
import Notes, { letter } from './Notes.tsx'
import Recovery from './Recovery.tsx'
import { RunPanel } from './RunPanel.tsx'
import { CandidateCard } from './workspace/CandidateCard.tsx'
import { FinalizeCandidateModal, type CandidatePair } from './workspace/FinalizeCandidateModal.tsx'
import { HistoryDrawer } from './workspace/HistoryDrawer.tsx'
import { DiscoveryActions, WorkspaceToolbar, type View } from './workspace/WorkspaceToolbar.tsx'
import { Drawer } from './ui/Drawer.tsx'
import { btn, ui } from './ui/primitives.tsx'
import { CardSkeleton } from './ui/Skeleton.tsx'
import './workspace.css'

const MultimodalMixer = lazy(() => import('./mixers/MultimodalMixer.tsx'))
const ImageWipeCompare = lazy(() =>
  import('./formats/ImageView.tsx').then((m) => ({ default: m.ImageWipeCompare })),
)
const Comparison = lazy(() => import('./Comparison.tsx'))
const ScreenEditor = lazy(() => import('./ScreenEditor.tsx'))
const PairPicker = lazy(() => import('./PairPicker.tsx'))
const Graph = lazy(() => import('./Graph.tsx'))
const BuildView = lazy(() => import('./build/BuildView.tsx'))
const SourcePicker = lazy(() => import('./build/SourcePicker.tsx'))

type Choose = (request: Request) => void
type MixCandidate = { id: string; label: string; roundLabel?: string; artifact: Artifact }
type AllMixCandidate = {
  id: string
  label: string
  roundLabel: string
  format: Format
  artifact: Artifact
}
type WipeSide = { label: string; title: string; src: string }

import { isSafeRasterDataImage as isSafeDataImage } from './lib/sanitize.ts'

function mixKindOf(
  a: Artifact,
  format: Format,
): 'document' | 'code' | 'table' | 'prototype' | 'slide' | 'diagram' | null {
  if (a.proposal) return null
  if (a.slides?.length) return 'slide'
  if (format === 'diagram' || a.diagram?.code.trim()) return 'diagram'
  if (format === 'prototype' && a.files['index.html']) return 'prototype'
  if (format === 'code' && Object.keys(a.files).length) return 'code'
  if (a.table) return 'table'
  if (Object.keys(a.files).length) {
    if (a.files['index.html'] && Object.keys(a.files).length === 1) return 'prototype'
    return 'code'
  }
  if (!a.media?.length && !a.diagram?.code.trim() && (a.markdown.trim() || a.summary.trim())) {
    return 'document'
  }
  return null
}

export default function WorkspacePage() {
  const app = useApp()
  const project = app.project!
  const state = project.state
  const round = activeRound(state)
  const list = round?.candidates ?? []
  const guest = project.id.startsWith('guest/')
  const view = app.workspaceView
  const switchView = app.setWorkspaceView
  const [focus, focusId] = useState('')
  const [single, full] = useState(false)
  const [stageSync, setStageSync] = useState(true)
  const [sharedWidth, setSharedWidth] = useState(0)
  const [sharedStage, setSharedStage] = useState('default')
  const [slideSync, setSlideSync] = useState(true)
  const [sharedSlide, setSharedSlide] = useState(0)
  const [wipeCompare, setWipeCompare] = useState<{ left: WipeSide; right: WipeSide }>()
  const [aside, right] = useState(!round || window.innerWidth >= 1536)
  const [history, left] = useState(false)
  const [log, bottom] = useState(false)
  const [request, ask] = useState<Request>()
  const [source, showSource] = useState(false)
  const [revealed, reveal] = useState(false)
  const [editing, edit] = useState<CandidatePair>()
  const [mixer, mix] = useState<{ candidates: MixCandidate[]; roundId: string; request: Request }>()
  const [compare, compareWith] = useState<Candidate>()
  const [portion, selectPortion] = useState<CandidatePair & { target: ElementPin }>()
  const [retry, again] = useState<{ job: Job; c: Candidate }>()
  const [launching, setLaunch] = useState(false)
  const [confirm, accept] = useState<CandidatePair>()
  const [evaluating, evaluate] = useState<Candidate>()
  const [effectTrace, trace] = useState<Candidate>()
  const [remember, rememberAs] = useState<string>()
  const [tab, setTab] = useState<'insight' | 'thread'>('insight')
  const stage = useRef<HTMLDivElement>(null)
  const mobile = useNarrow('(max-width: 780px)')
  const narrowNotes = useNarrow('(max-width: 1100px)')
  const selected = useMemo(() => availableSelections(state, app.jobs), [state, app.jobs])
  const pinned = useMemo(
    () => new Set([...state.pins.map((p) => p.candidateId).filter(Boolean), ...selected.map((p) => p.id)]),
    [state.pins, selected],
  )
  const current = list.find((c) => c.id === focus) ?? list.find((c) => c.selected) ?? list[0]
  const result = current && contentOf(current, app.jobs)
  const blind = !!round?.blind && !revealed
  const display = single || list.length === 1
  const canPair = useMemo(
    () => list.filter((c) => !c.rejected && contentOf(c, app.jobs)).length >= 2,
    [list, app.jobs],
  )
  const activeCandidates = useMemo(
    () => list.filter((c) => !c.rejected && !!contentOf(c, app.jobs)),
    [list, app.jobs],
  )
  const selectedInRound = useMemo(
    () => activeCandidates.filter((c) => state.selection.includes(c.id)),
    [activeCandidates, state.selection],
  )
  const htmlCandidateCount = useMemo(
    () =>
      round && ['prototype', 'code'].includes(round.format)
        ? activeCandidates.filter((c) => !!contentOf(c, app.jobs)?.files['index.html']).length
        : 0,
    [round, activeCandidates, app.jobs],
  )
  const slideCandidates = useMemo(
    () =>
      activeCandidates.flatMap((c) => {
        const a = contentOf(c, app.jobs)
        return a?.slides?.length ? [{ c, a }] : []
      }),
    [activeCandidates, app.jobs],
  )
  const maxSlideCount = useMemo(
    () => slideCandidates.reduce((max, item) => Math.max(max, item.a.slides?.length ?? 0), 0),
    [slideCandidates],
  )
  const effectiveSlide = maxSlideCount > 0 ? Math.min(sharedSlide, maxSlideCount - 1) : 0
  const imageCompareChoices = useMemo(
    () =>
      list.flatMap((c, i) => {
        if (c.rejected) return []
        const a = contentOf(c, app.jobs)
        const firstSafe = a?.media?.find((m) => isSafeDataImage(m.src))
        if (!a || !firstSafe) return []
        return [{ id: c.id, label: letter(i), title: a.title, src: firstSafe.src }]
      }),
    [list, app.jobs],
  )
  const allMixCandidates = useMemo<AllMixCandidate[]>(
    () =>
      state.rounds.flatMap((r, rIdx) =>
        r.candidates.flatMap((c, cIdx) => {
          if (c.rejected) return []
          const a = contentOf(c, app.jobs)
          if (!a || !mixKindOf(a, r.format)) return []
          return [
            {
              id: c.id,
              label: letter(cIdx),
              roundLabel: `${rIdx + 1}차`,
              format: r.format,
              artifact: a,
            },
          ]
        }),
      ),
    [state.rounds, app.jobs],
  )
  const mixableInRound = useMemo<MixCandidate[]>(() => {
    if (!round) return []
    const rIdx = state.rounds.indexOf(round)
    const roundLabel = `${rIdx + 1}차`
    return list.flatMap((c, i) => {
      if (c.rejected) return []
      const a = contentOf(c, app.jobs)
      if (!a || !mixKindOf(a, round.format)) return []
      return [{ id: c.id, label: letter(i), roundLabel, artifact: a }]
    })
  }, [round, state.rounds, list, app.jobs])
  const allRejected = list.length > 0 && list.every((c) => c.rejected)

  // Refs synced on render so memoized child callbacks stay stable across state changes.
  const stateRef = useRef(state)
  stateRef.current = state
  const jobsRef = useRef(app.jobs)
  jobsRef.current = app.jobs
  const roundRef = useRef(round)
  roundRef.current = round
  const listRef = useRef(list)
  listRef.current = list
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const pinnedRef = useRef(pinned)
  pinnedRef.current = pinned
  const mobileRef = useRef(mobile)
  mobileRef.current = mobile

  const show = useCallback(
    (v: View) => {
      switchView(v)
      if (v === 'pairs') bottom(false)
      if (mobileRef.current || v === 'pairs') {
        right(false)
        left(false)
      }
    },
    [switchView],
  )

  useEffect(() => {
    app.toggle(false)
    return () => {
      if (!matchMedia('(max-width:850px)').matches) app.toggle(true)
    }
  }, [app.toggle])

  const activeRoundId = round?.id
  useEffect(() => {
    void activeRoundId
    reveal(false)
    setSharedStage('default')
    setSharedSlide(0)
    if (stage.current) stage.current.scrollLeft = 0
  }, [activeRoundId])

  useEffect(() => {
    function close(e: KeyboardEvent) {
      if (e.key !== 'Escape' || document.querySelector('.modal,[role=menu]')) return
      if (log) bottom(false)
      else if (history) left(false)
      else if (aside) right(false)
      else if (view === 'pairs') show('compare')
      else if (single) full(false)
    }
    addEventListener('keydown', close)
    return () => removeEventListener('keydown', close)
  }, [log, history, aside, single, view, show])

  const jump = useRef(0)
  const [waitingFor, setWaiting] = useState('')
  const handle = useCallback(
    (roundId: string, id?: string) => {
      const sequence = ++jump.current
      app.safe(async () => {
        const s = stateRef.current
        if (roundId !== s.active) {
          setWaiting(roundId)
          try {
            const target = setFocus(s, roundId)
            await app.hydrate(visibleTickets(target))
            if (sequence !== jump.current || app.current.current?.id !== project.id) return
            await app.update((prev) => setFocus(prev, roundId), undefined, { skipUndo: true })
          } finally {
            if (sequence === jump.current) setWaiting('')
          }
        } else setWaiting('')
        if (sequence !== jump.current) return
        focusId(id ?? '')
        full(!!id)
        show('compare')
        left(false)
      })
    },
    [app.safe, app.hydrate, app.update, app.current, project.id, show],
  )

  useEffect(() => {
    if (app.target?.id !== project.id || !app.target?.roundId) return
    const target = app.target
    app.focusResult(undefined)
    if (state.rounds.some((r) => r.id === target.roundId))
      handle(target.roundId!, target.candidateId ?? undefined)
    else app.notify('이 결과는 현재 작업 공간에 없습니다. 저장 지점을 확인하세요.')
  }, [app.target, project.id, state.rounds, handle, app.focusResult, app.notify])

  function move(i: number) {
    const c = list[i]
    if (!c) return
    focusId(c.id)
    const card = stage.current?.children[i]
    if (card && !display)
      card.scrollIntoView({
        inline: 'center',
        block: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
  }

  const openInsight = useCallback(() => {
    setTab('insight')
    right(true)
    left(false)
    if (app.compact) bottom(false)
  }, [app.compact])

  const start = useCallback(() => {
    focusId('')
    full(false)
    show('compare')
    if (!mobileRef.current && window.innerWidth >= 1536) right(true)
  }, [show])

  const signedIn = app.signed && !guest
  const openLogin = useCallback(() => {
    showSource(false)
    if (guest) app.safe(app.saveSample)
    else app.show('login')
  }, [guest, app.safe, app.saveSample, app.show])

  const sourceProps: SourceProps = {
    state,
    jobs: app.jobs,
    options: app.options,
    signedIn,
    openLogin,
    openSettings: () => app.show('settings'),
    onToast: app.notify,
    patch: app.update,
    submit: async (p: Payload) => {
      const job =
        p.kind === 'build' || p.kind === 'apply'
          ? await app.submitExecution(project.id, current?.id ?? '', p)
          : await app.submit(p, project.id)
      if (p.kind === 'build') bottom(false)
      return job
    },
  }

  const build = useCallback(
    (c: Candidate) => {
      focusId(c.id)
      show('build')
    },
    [show],
  )

  const choose = useCallback(
    (c: Candidate) => {
      app.safe(() =>
        app.update((s) => ({
          ...s,
          selection: s.selection.includes(c.id)
            ? s.selection.filter((i) => i !== c.id)
            : [...s.selection.slice(-5), c.id],
        })),
      )
      focusId(c.id)
    },
    [app.safe, app.update],
  )

  const keep = useCallback(
    (c: Candidate, p: Omit<Constraint, 'id'>) => {
      const s = stateRef.current
      const matches = s.pins.find((k) => k.value === p.value && k.element?.selector === p.element?.selector)
      if (!matches && s.pins.length >= 50) {
        app.notify('고정은 최대 50개까지 가능합니다.')
        return
      }
      app.safe(async () => {
        await app.update((prev) => pin(prev, { ...p, candidateId: c.id }))
        app.notify(
          matches ? '고정을 해제했습니다.' : clean(p.label, 33) + ' 고정됨 · 다음 탐색에도 유지합니다.',
        )
      })
    },
    [app.notify, app.safe, app.update],
  )

  const rejectOne = useCallback(
    (c: Candidate) => {
      app.safe(async () => {
        await app.update(
          (s) =>
            c.rejected
              ? patchWorkspace(mark(s, c.id, { rejected: false, reason: undefined }), {
                  excluded: s.excluded.filter((v) => v !== c.reason),
                })
              : reject(s, c.id, jobsRef.current),
          undefined,
          { undoLabel: c.rejected ? '제외를 취소했습니다.' : '후보를 제외했습니다.' },
        )
      })
    },
    [app.safe, app.update],
  )

  const selectAllInRound = useCallback(() => {
    const ids = activeCandidates.slice(0, 6).map((c) => c.id)
    if (!ids.length) return
    app.safe(() =>
      app.update(
        (s) => ({
          ...s,
          selection: Array.from(new Set([...s.selection.filter((id) => !ids.includes(id)), ...ids])).slice(
            -6,
          ),
        }),
        undefined,
        { undoLabel: `후보 ${ids.length}개를 모두 선택했습니다.`, silentUndo: true },
      ),
    )
  }, [activeCandidates, app.safe, app.update])

  const clearSelectionInRound = useCallback(() => {
    const roundIds = new Set(listRef.current.map((c) => c.id))
    app.safe(() =>
      app.update(
        (s) => ({
          ...s,
          selection: s.selection.filter((id) => !roundIds.has(id)),
        }),
        undefined,
        { undoLabel: '선택을 해제했습니다.', silentUndo: true },
      ),
    )
  }, [app.safe, app.update])

  const rejectUnselectedInRound = useCallback(() => {
    const targets = activeCandidates.filter((c) => !stateRef.current.selection.includes(c.id))
    if (!targets.length) return
    app.safe(() =>
      app.update((s) => targets.reduce((acc, c) => reject(acc, c.id, jobsRef.current), s), undefined, {
        undoLabel: `미선택 후보 ${targets.length}개를 제외했습니다.`,
      }),
    )
  }, [activeCandidates, app.safe, app.update])

  const handleUndo = useCallback(() => {
    app.safe(app.undo)
  }, [app.safe, app.undo])

  const handleRedo = useCallback(() => {
    app.safe(app.redo)
  }, [app.safe, app.redo])

  const rejectWithReason = useCallback(
    (c: Candidate, why: string) => {
      app.safe(() =>
        app.update((s) =>
          mark(
            reject(
              patchWorkspace(s, { excluded: s.excluded.filter((v) => v !== c.reason) }),
              c.id,
              jobsRef.current,
              why.trim(),
            ),
            c.id,
            { notes: why.slice(0, 2000) },
          ),
        ),
      )
    },
    [app.safe, app.update],
  )

  const saveVersion = useCallback(
    async (c: Candidate, a: Artifact, code = false) => {
      await app.update((s) =>
        editVersion(s, c, a, code ? '코드 수정' : '직접 편집', code ? 'code' : undefined),
      )
      focusId('')
      full(false)
      app.notify('새 버전을 저장했습니다. 이전 결과는 탐색 지도에 남습니다.')
    },
    [app.update, app.notify],
  )

  const saveDocumentVersion = useCallback(
    (c: Candidate, a: Artifact) => {
      app.safe(() => saveVersion(c, a))
    },
    [app.safe, saveVersion],
  )

  const traceImpact = useCallback(
    (c: Candidate) => {
      app.safe(async () => {
        const s = stateRef.current
        const linked = new Set(pendingImpact(s, c.id))
        await app.hydrate(
          s.rounds
            .filter((r) => linked.has(r.id))
            .flatMap((r) => r.candidates.flatMap((v) => [v.ticket, v.buildTicket])),
        )
        trace(c)
      })
    },
    [app.safe, app.hydrate],
  )

  const toggleEnlarge = useCallback((candidateId: string) => {
    focusId(candidateId)
    full((prev) => !prev)
  }, [])

  const openRetry = useCallback((c: Candidate, job: Job) => {
    again({ c, job })
  }, [])

  async function rerun() {
    if (!retry || launching) return
    const { job, c } = retry
    const payload = jobSchema.parse({ ...job.payload, ticket: uid() })
    if (payload.kind !== 'generate') throw new Error('다시 실행할 수 없는 작업입니다.')
    setLaunch(true)
    try {
      await app.update((s) => ({
        ...mark(s, c.id, { ticket: payload.ticket }),
        unconfirmed: [...(s.unconfirmed ?? []), dispatch([payload])],
      }))
      again(undefined)
      await app.launch([payload], project.id)
    } finally {
      setLaunch(false)
    }
  }

  function addBlank(code: boolean) {
    const a = blankArtifact(code ? '새 구현' : '빈 문서')
    if (code && !state.settings.source)
      a.files = {
        'index.html':
          '<!doctype html>\n<html lang="ko">\n<head><meta charset="utf-8"><title>idk</title></head>\n<body><main><h1>안녕하세요</h1></main></body>\n</html>',
      }
    const next: Round = {
      id: uid(),
      createdAt: now(),
      action: 'new',
      format: code ? 'code' : 'document',
      goal: project.title,
      change: '',
      strategy: 'single',
      parents: [],
      pins: state.pins,
      decisions: state.decisions,
      excluded: state.excluded,
      context: state.context,
      uploads: [],
      urls: [],
      search: false,
      blind: false,
      candidates: [{ id: uid(), content: a, angle: '직접 작성' }],
    }
    app.safe(async () => {
      await app.update({ active: next.id, selection: [], rounds: [...state.rounds, next] })
      if (code) build(next.candidates[0])
      else edit({ c: next.candidates[0], a })
    })
  }

  const openSource = useCallback(() => {
    if (!signedIn) openLogin()
    else showSource(true)
  }, [signedIn, openLogin])

  const openManualMixer = useCallback(() => {
    const active = roundRef.current
    if (!active) return
    const selectedIds = new Set(selectedRef.current.map((s) => s.id))
    const chosenFromSelected = allMixCandidates.filter((item) => selectedIds.has(item.id))
    const chosenKinds = new Set(
      chosenFromSelected.map((item) => mixKindOf(item.artifact, item.format)).filter(Boolean),
    )
    const targetList: MixCandidate[] =
      chosenFromSelected.length >= 2 && chosenKinds.size === 1
        ? chosenFromSelected.map(({ id, label, roundLabel, artifact }) => ({
            id,
            label,
            roundLabel,
            artifact,
          }))
        : mixableInRound
    if (targetList.length < 2) return
    app.notify('')
    mix({
      candidates: targetList,
      roundId: active.id,
      request: { action: 'mix', parentIds: targetList.map((c) => c.id) },
    })
  }, [allMixCandidates, mixableInRound, app.notify])

  const openWipeCompare = useCallback(() => {
    if (imageCompareChoices.length < 2) return
    const selectedImages = imageCompareChoices.filter((item) => stateRef.current.selection.includes(item.id))
    const pair = selectedImages.length >= 2 ? selectedImages : imageCompareChoices
    setWipeCompare({
      left: { label: pair[0].label, title: pair[0].title, src: pair[0].src },
      right: { label: pair[1].label, title: pair[1].title, src: pair[1].src },
    })
  }, [imageCompareChoices])

  const generate: Choose = useCallback(
    (r) => {
      const active = roundRef.current
      if (r.action === 'mix' && active && !r.text) {
        const s = stateRef.current
        const ids = r.parentIds
          ? new Set(r.parentIds)
          : new Set([...pinnedRef.current].filter((id): id is string => !!id))
        const resolved = s.rounds.flatMap((roundItem, rIdx) =>
          roundItem.candidates.flatMap((candidate, cIdx) => {
            if (candidate.rejected || !ids.has(candidate.id)) return []
            const a = contentOf(candidate, jobsRef.current)
            if (!a) return []
            const kind = mixKindOf(a, roundItem.format)
            if (!kind) return []
            return [
              {
                id: candidate.id,
                label: letter(cIdx),
                roundLabel: `${rIdx + 1}차`,
                artifact: a,
                kind,
              },
            ]
          }),
        )
        const sameKind = new Set(resolved.map((item) => item.kind)).size === 1
        if (sameKind && resolved.length >= 2 && resolved.length === ids.size) {
          app.notify('')
          mix({
            candidates: resolved.map(({ id, label, roundLabel, artifact }) => ({
              id,
              label,
              roundLabel,
              artifact,
            })),
            roundId: active.id,
            request: r,
          })
          return
        }
      }
      ask({ ...r })
    },
    [app.notify],
  )

  const handleToggleHistory = useCallback(() => {
    left((open) => !open)
    if (mobileRef.current) right(false)
  }, [])

  const handleSelectView = useCallback(
    (v: View) => {
      if (view === 'compare' && v === 'compare') full(false)
      show(v)
    },
    [view, show],
  )

  const handleToggleAside = useCallback(() => {
    if (aside) right(false)
    else openInsight()
  }, [aside, openInsight])

  const handleConfirm = useCallback(
    (c: Candidate, a: Artifact, reason: string) => {
      app.safe(async () => {
        await app.update((s) => confirmCandidate(s, c, a, reason))
        focusId(c.id)
        full(true)
        accept(undefined)
        app.notify('확정한 결과를 이 프로젝트의 결정에 남겼습니다.')
      })
    },
    [app.safe, app.update, app.notify],
  )

  const handleCloseHistory = useCallback(() => left(false), [])
  const handleReveal = useCallback(() => reveal(true), [])

  return (
    <div className="studio flex flex-col flex-1 min-w-0 min-h-0">
      <WorkspaceToolbar
        view={view}
        history={history}
        aside={aside}
        mobile={mobile}
        blind={blind}
        hasRound={!!round}
        canPair={canPair}
        allRejected={allRejected}
        pinnedCount={pinned.size}
        pinCount={state.pins.length}
        canUndo={app.canUndo}
        canRedo={app.canRedo}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onToggleHistory={handleToggleHistory}
        onSelectView={handleSelectView}
        onReveal={handleReveal}
        onToggleAside={handleToggleAside}
        onGenerate={generate}
      />
      <div className="flex flex-1 relative min-w-0 min-h-0 overflow-hidden">
        {history && (
          <HistoryDrawer
            rounds={state.rounds}
            activeId={state.active}
            hasSource={!!state.settings.source}
            hasActiveRound={!!round}
            onClose={handleCloseHistory}
            onOpenSource={openSource}
            onSelectRound={handle}
          />
        )}
        <main
          className="flex flex-col flex-1 min-w-0 min-h-0 bg-backdrop overflow-hidden relative"
          aria-busy={!!waitingFor}
        >
          {waitingFor && (
            <span
              className="absolute z-10 top-3 left-1/2 -translate-x-1/2 px-3.5 py-2 rounded-full bg-dark-btn text-dark-btn-ink whitespace-nowrap text-[13px] shadow-pop"
              role="status"
            >
              선택한 탐색을 불러오는 중…
            </span>
          )}
          {view === 'pairs' && round ? (
            <Recovery key={'pairs:' + round.id} onRetry={() => switchView('compare')}>
              <Suspense fallback={<CardSkeleton count={2} />}>
                <PairPicker
                  key={round.id}
                  round={round}
                  close={() => show('compare')}
                  generate={generate}
                  decide={accept}
                />
              </Suspense>
            </Recovery>
          ) : view === 'map' ? (
            <Recovery key="map" onRetry={() => switchView('compare')}>
              <Suspense fallback={<CardSkeleton count={3} />}>
                <Graph
                  state={state}
                  jobs={app.jobs}
                  go={handle}
                  onPairSelected={(ids) => {
                    if (!round || ids.length < 2) return
                    app.safe(async () => {
                      const tickets: string[] = []
                      for (const id of ids) {
                        for (const r of state.rounds) {
                          const found = r.candidates.find((c) => c.id === id)
                          if (found?.ticket && !contentOf(found, app.jobs)) tickets.push(found.ticket)
                        }
                      }
                      if (tickets.length) await app.hydrate(tickets)
                      const nextRev = newReview(ids, { adaptive: ids.length >= 5 })
                      await app.update((s) => {
                        const targetRound = s.rounds.find((r) => r.id === round.id) ?? round
                        return recordReview(s, targetRound, nextRev)
                      })
                      show('pairs')
                      app.notify(`선택한 ${ids.length}개 후보로 둘씩 고르기를 시작합니다.`)
                    })
                  }}
                  onMixSelected={(ids) => {
                    if (!round || ids.length < 2) return
                    app.safe(async () => {
                      const tickets: string[] = []
                      for (const id of ids) {
                        for (const r of state.rounds) {
                          const found = r.candidates.find((c) => c.id === id)
                          if (found?.ticket && !contentOf(found, app.jobs)) tickets.push(found.ticket)
                        }
                      }
                      if (tickets.length) await app.hydrate(tickets)
                      await app.update({ selection: ids })
                      generate({ action: 'mix', parentIds: ids })
                    })
                  }}
                />
              </Suspense>
            </Recovery>
          ) : view === 'build' && result && current ? (
            <Recovery key={'build:' + current.id} onRetry={() => switchView('compare')}>
              <Suspense fallback={<CardSkeleton count={2} />}>
                <BuildView
                  {...sourceProps}
                  artifact={result}
                  candidate={current}
                  preview={(html) => <PreviewFrame html={html} />}
                  onSave={(a) => saveVersion(current, a, true)}
                  onRepair={(failure) =>
                    generate({ action: 'repair', format: 'code', text: failure, parentIds: [current.id] })
                  }
                />
              </Suspense>
            </Recovery>
          ) : !round || view === 'build' ? (
            <Empty
              icon={view === 'build' ? <CodeXml size={24} /> : <Layers size={24} />}
              title={view === 'build' ? '개발을 시작할 결과를 선택하세요.' : '어디서부터 시작해 볼까요?'}
              description={
                state.settings.source
                  ? '연결된 원본 · ' + state.settings.source.ref
                  : '한 줄의 생각이나 작업 중인 프로젝트에서 시작하세요.'
              }
            >
              <div className="flex items-center justify-center flex-wrap gap-2 mt-2">
                <button
                  type="button"
                  className={btn('primary', 'sm')}
                  onClick={() => {
                    right(true)
                    setTab('thread')
                  }}
                >
                  <MessageCircle size={15} />
                  요청 작성
                </button>
                <button type="button" className={btn('secondary', 'sm')} onClick={openSource}>
                  <FolderGit2 size={15} />
                  소스 연결
                </button>
                <button type="button" className={btn('secondary', 'sm')} onClick={() => addBlank(true)}>
                  <CodeXml size={15} />
                  코드 작성
                </button>
                <button type="button" className={btn('secondary', 'sm')} onClick={() => addBlank(false)}>
                  <Pencil size={15} />
                  문서 작성
                </button>
              </div>
            </Empty>
          ) : (
            <>
              <div className="round-heading flex items-center justify-between flex-none min-w-0 gap-3 max-[780px]:gap-2 px-5 pt-2.5 pb-1.5 max-[780px]:px-3 max-[780px]:py-1.5 min-h-[44px]">
                <div className="flex items-center gap-2 max-[780px]:gap-1.5 min-w-0">
                  {single && list.length > 1 && (
                    <button
                      type="button"
                      className={ui.iconBtnSm}
                      aria-label="모두 보기"
                      title="모두 보기"
                      onClick={() => full(false)}
                    >
                      <ChevronLeft size={18} />
                    </button>
                  )}
                  <Menu
                    trigger={
                      <button
                        type="button"
                        aria-label={state.rounds.indexOf(round) + 1 + '차 탐색 선택'}
                        className="round-number inline-flex items-center gap-1 shrink-0 rounded-xs px-1.5 py-1 text-[13px] max-[780px]:text-xs font-semibold text-muted hover:bg-surface-hover hover:text-ink transition-colors"
                      >
                        {state.rounds.indexOf(round) + 1}차<ChevronDown size={12} />
                      </button>
                    }
                    options={state.rounds
                      .map((r, i) => ({
                        label: i + 1 + '차 · ' + actions[r.action],
                        detail: clean(r.change || r.goal, 44),
                        selected: r.id === round.id,
                        run: () => handle(r.id),
                      }))
                      .reverse()}
                  />
                  <h2
                    className="truncate text-[15px] max-[780px]:text-[13px] font-semibold tracking-tight text-ink"
                    title={round.change || round.goal}
                  >
                    {round.change || round.goal || '고정한 요소로 만든 결과'}
                  </h2>
                </div>
                {list.length > 1 && (
                  <div className="flex items-center gap-1 shrink-0">
                    {list.map((c, i) => (
                      <button
                        type="button"
                        key={c.id}
                        className={classNames(
                          'relative grid place-items-center shrink-0 h-7 w-7 max-[780px]:h-6.5 max-[780px]:w-6.5 rounded-sm text-xs max-[780px]:text-[11px] font-semibold transition-colors',
                          c.id === current.id
                            ? 'bg-dark-btn text-dark-btn-ink dark:bg-solid dark:text-white'
                            : 'bg-inset text-muted hover:bg-surface-hover hover:text-ink',
                          c.rejected && 'line-through opacity-55',
                        )}
                        aria-label={letter(i) + ' 후보로 이동'}
                        title={letter(i) + ' 후보로 이동'}
                        onClick={() => move(i)}
                      >
                        {letter(i)}
                        {state.selection.includes(c.id) && (
                          <i
                            aria-hidden="true"
                            className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-solid ring-2 ring-backdrop"
                          />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {!display &&
                (activeCandidates.length >= 2 ||
                  htmlCandidateCount >= 2 ||
                  slideCandidates.length >= 2 ||
                  imageCompareChoices.length >= 2) && (
                  <div className="stage-controls flex flex-wrap items-center justify-between gap-2 px-5 pb-2 max-[780px]:px-3 min-w-0">
                    {activeCandidates.length >= 2 && (
                      <div
                        className="flex flex-wrap items-center gap-1 min-w-0"
                        role="group"
                        aria-label="일괄 후보 작업"
                      >
                        <button
                          type="button"
                          className={btn('ghost', 'sm', 'min-h-7 px-2 text-xs text-muted hover:text-ink')}
                          disabled={selectedInRound.length >= Math.min(activeCandidates.length, 6)}
                          onClick={selectAllInRound}
                        >
                          <CheckSquare size={13} />
                          전체 선택
                        </button>
                        <button
                          type="button"
                          className={btn('ghost', 'sm', 'min-h-7 px-2 text-xs text-muted hover:text-ink')}
                          disabled={selectedInRound.length === 0}
                          onClick={clearSelectionInRound}
                        >
                          <Square size={13} />
                          선택 해제
                        </button>
                        <button
                          type="button"
                          className={btn(
                            'ghost',
                            'sm',
                            'min-h-7 px-2 text-xs text-muted hover:text-error hover:bg-error-bg',
                          )}
                          disabled={
                            selectedInRound.length === 0 || selectedInRound.length >= activeCandidates.length
                          }
                          onClick={rejectUnselectedInRound}
                        >
                          <Ban size={13} />
                          미선택 제외
                        </button>
                        {mixableInRound.length >= 2 && (
                          <button
                            type="button"
                            className={btn(
                              'ghost',
                              'sm',
                              'min-h-7 px-2 text-xs text-link hover:bg-accent-soft',
                            )}
                            onClick={openManualMixer}
                          >
                            <Merge size={13} />
                            직접 조합
                          </button>
                        )}
                        {imageCompareChoices.length >= 2 && (
                          <button
                            type="button"
                            className={btn(
                              'secondary',
                              'sm',
                              'min-h-7 px-2.5 text-xs border-accent-edge/70 text-link hover:bg-accent-soft',
                            )}
                            onClick={openWipeCompare}
                          >
                            <Columns2 size={13} />
                            와이프 비교
                          </button>
                        )}
                      </div>
                    )}
                    {slideCandidates.length >= 2 && (
                      <div
                        className="flex flex-wrap items-center gap-1 rounded-sm border border-line bg-surface px-2 py-1 text-xs min-w-0"
                        role="group"
                        aria-label="슬라이드 동기화"
                      >
                        <button
                          type="button"
                          aria-pressed={slideSync}
                          title={slideSync ? '모든 카드 슬라이드 동기화 켜짐' : '카드별 슬라이드 개별 이동'}
                          className={classNames(
                            'inline-flex items-center gap-1 rounded-xs px-2 py-1 text-xs font-semibold transition-colors',
                            slideSync
                              ? 'bg-accent-soft text-link'
                              : 'text-muted hover:bg-surface-hover hover:text-ink',
                          )}
                          onClick={() => setSlideSync((on) => !on)}
                        >
                          {slideSync ? <Link2 size={13} /> : <Unlink2 size={13} />}
                          동기화
                        </button>
                        <button
                          type="button"
                          className={btn('ghost', 'sm', 'min-h-7 px-1.5 text-xs')}
                          aria-label="동기화 이전 슬라이드"
                          disabled={effectiveSlide <= 0}
                          onClick={() => {
                            setSharedSlide(Math.max(0, effectiveSlide - 1))
                            if (!slideSync) setSlideSync(true)
                          }}
                        >
                          <ChevronLeft size={13} />
                          이전
                        </button>
                        <span className="px-1.5 text-xs font-semibold text-body tabular-nums">
                          슬라이드 {effectiveSlide + 1} / {maxSlideCount}
                        </span>
                        <button
                          type="button"
                          className={btn('ghost', 'sm', 'min-h-7 px-1.5 text-xs')}
                          aria-label="동기화 다음 슬라이드"
                          disabled={effectiveSlide >= maxSlideCount - 1}
                          onClick={() => {
                            setSharedSlide(Math.min(maxSlideCount - 1, effectiveSlide + 1))
                            if (!slideSync) setSlideSync(true)
                          }}
                        >
                          다음
                          <ChevronRight size={13} />
                        </button>
                      </div>
                    )}
                    {htmlCandidateCount >= 2 && (
                      <div
                        className="flex flex-wrap items-center gap-1.5 rounded-sm border border-line bg-surface px-2 py-1 text-xs min-w-0"
                        role="group"
                        aria-label="비교 화면 동기화"
                      >
                        <button
                          type="button"
                          aria-pressed={stageSync}
                          title={stageSync ? '모든 카드 뷰포트·상태 동기화 켜짐' : '카드별 개별 제어'}
                          className={classNames(
                            'inline-flex items-center gap-1 rounded-xs px-2 py-1 text-xs font-semibold transition-colors',
                            stageSync
                              ? 'bg-accent-soft text-link'
                              : 'text-muted hover:bg-surface-hover hover:text-ink',
                          )}
                          onClick={() => setStageSync((on) => !on)}
                        >
                          {stageSync ? <Link2 size={13} /> : <Unlink2 size={13} />}
                          동기화
                        </button>
                        <div className="flex items-center gap-0.5">
                          {(
                            [
                              [0, Maximize2, '맞춤', '동기화 맞춤'],
                              [1440, Monitor, '1440', '동기화 1440'],
                              [768, Tablet, '768', '동기화 768'],
                              [390, Smartphone, '390', '동기화 390'],
                            ] as const
                          ).map(([w, Icon, text, label]) => (
                            <button
                              key={w}
                              type="button"
                              aria-label={label}
                              title={label}
                              aria-pressed={stageSync && sharedWidth === w}
                              className={classNames(
                                'inline-flex items-center gap-1 rounded-xs px-1.5 py-1 text-[11px] font-medium transition-colors',
                                stageSync && sharedWidth === w
                                  ? 'bg-accent-soft text-link font-semibold'
                                  : 'text-muted hover:bg-surface-hover hover:text-ink',
                              )}
                              onClick={() => {
                                setSharedWidth(w)
                                if (!stageSync) setStageSync(true)
                              }}
                            >
                              <Icon size={12} />
                              <span className="max-[480px]:hidden">{text}</span>
                            </button>
                          ))}
                        </div>
                        <select
                          className="rounded-xs border border-line bg-panel px-1.5 py-0.5 text-[11px] text-body cursor-pointer hover:border-edge-strong focus:border-accent"
                          aria-label="동기화 미리보기 상태"
                          value={sharedStage}
                          onChange={(e) => {
                            setSharedStage(e.target.value)
                            if (!stageSync) setStageSync(true)
                          }}
                        >
                          <option value="default">기본</option>
                          <option value="loading">로딩</option>
                          <option value="empty">빈 상태</option>
                          <option value="error">오류</option>
                          <option value="long">긴 글</option>
                        </select>
                      </div>
                    )}
                  </div>
                )}
              {round.review && (
                <div
                  className="mx-4.5 mb-2.5 max-[780px]:mx-3 flex items-center gap-2.5 shrink-0 rounded-md border border-caution/25 bg-caution-bg px-3 py-1.5 text-[13px] text-caution"
                  role="status"
                >
                  <AlertTriangle size={15} className="shrink-0" />
                  <span className="flex-1 min-w-0">{round.review} 구현과 검증 결과는 당시 기준입니다.</span>
                  <button
                    type="button"
                    className="text-xs font-semibold text-link hover:underline shrink-0"
                    onClick={() =>
                      generate({
                        action: 'refine',
                        format: round.format,
                        text: '변경된 조건을 반영하고 영향을 받는 내용과 검증 항목을 다시 작성해 줘.',
                      })
                    }
                  >
                    다시 검토
                  </button>
                  <button
                    type="button"
                    className={ui.iconBtnSm + ' text-caution hover:bg-caution/15'}
                    aria-label="변경 검토 마침"
                    title="변경 검토 마침"
                    onClick={() =>
                      app.safe(() =>
                        app.update((s) => ({
                          ...s,
                          rounds: s.rounds.map((r) => (r.id === round.id ? { ...r, review: undefined } : r)),
                        })),
                      )
                    }
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              <div
                ref={stage}
                className={classNames(
                  'flex flex-1 gap-3.5 max-[780px]:gap-3 overflow-x-auto overflow-y-hidden overscroll-x-contain min-h-0 snap-x snap-proximity max-[780px]:snap-mandatory px-4.5 pt-0.5 pb-4 max-[780px]:px-2.5 max-[780px]:pb-2 [scrollbar-width:thin] max-[780px]:[scrollbar-width:none]',
                  display && 'one',
                )}
                onScroll={(e) => {
                  if (!mobile || display) return
                  const node = e.currentTarget
                  const first = node.firstElementChild
                  if (first) {
                    const n = Math.round(node.scrollLeft / (first.clientWidth + 14))
                    if (list[n]) focusId(list[n].id)
                  }
                }}
              >
                {list.map((c, i) => {
                  if (display && c.id !== current.id) return null
                  const a = contentOf(c, app.jobs)
                  const job = runFor(app.jobs, c.ticket)
                  const checked = state.selection.includes(c.id)
                  const dependsCount = pendingImpact(state, c.id).length
                  const evaluationExists = !!state.evaluations?.some((e) => e.candidateId === c.id)
                  return (
                    <CandidateCard
                      key={c.id}
                      c={c}
                      index={i}
                      artifact={a}
                      job={job}
                      format={round.format}
                      state={state}
                      options={app.options}
                      blind={blind}
                      checked={checked}
                      display={display}
                      listLength={list.length}
                      dependsCount={dependsCount}
                      evaluationExists={evaluationExists}
                      syncWidth={stageSync && htmlCandidateCount >= 2 && !display ? sharedWidth : undefined}
                      onSyncWidth={
                        stageSync && htmlCandidateCount >= 2 && !display ? setSharedWidth : undefined
                      }
                      syncStage={stageSync && htmlCandidateCount >= 2 && !display ? sharedStage : undefined}
                      onSyncStage={
                        stageSync && htmlCandidateCount >= 2 && !display ? setSharedStage : undefined
                      }
                      syncSlide={
                        slideSync && slideCandidates.length >= 2 && !display ? effectiveSlide : undefined
                      }
                      onSyncSlide={
                        slideSync && slideCandidates.length >= 2 && !display ? setSharedSlide : undefined
                      }
                      onFocus={focusId}
                      onToggleEnlarge={toggleEnlarge}
                      onOpenInsight={openInsight}
                      onNotify={app.notify}
                      onAccept={accept}
                      onEvaluate={evaluate}
                      onTraceImpact={traceImpact}
                      onCompare={compareWith}
                      onGenerate={generate}
                      onBuild={build}
                      onEditDoc={edit}
                      onReject={rejectOne}
                      onRejectReason={rejectWithReason}
                      onRetry={openRetry}
                      onSelectPortion={selectPortion}
                      onKeep={keep}
                      onSaveVersion={saveDocumentVersion}
                      onChoose={choose}
                    />
                  )
                })}
              </div>
            </>
          )}
        </main>
        {(() => {
          const notesClass = classNames(
            'notes',
            aside &&
              'visible flex flex-col min-w-0 min-h-0 gap-3 w-[326px] flex-none bg-panel border-l border-line p-3.5 relative',
          )
          const notesInner = (
            <>
              <div className="flex items-center justify-between gap-2 shrink-0">
                <div className={ui.segTrack}>
                  <button
                    type="button"
                    className={ui.segItem}
                    aria-pressed={tab === 'insight'}
                    onClick={() => setTab('insight')}
                  >
                    선택과 조건
                  </button>
                  <button
                    type="button"
                    className={ui.segItem}
                    aria-pressed={tab === 'thread'}
                    onClick={() => setTab('thread')}
                  >
                    대화
                  </button>
                </div>
                <button
                  type="button"
                  className={ui.iconBtnSm}
                  aria-label="패널 접기"
                  title="패널 접기"
                  onClick={() => right(false)}
                >
                  <X size={16} />
                </button>
              </div>
              {aside && <Notes tab={tab} request={generate} go={handle} remember={rememberAs} />}
              <Composer
                nested
                focus={!current?.rejected && result ? current?.id : undefined}
                dialogue={tab === 'thread' && !!round}
                request={request}
                onStarted={start}
                onDiscuss={() => setTab('thread')}
                openSource={openSource}
              />
            </>
          )
          return narrowNotes ? (
            <Drawer
              open={aside}
              side="right"
              title="탐색 피드백"
              onClose={() => right(false)}
              className="notes visible gap-3 p-3.5"
            >
              {notesInner}
            </Drawer>
          ) : (
            <aside className={notesClass} aria-label="탐색 피드백" hidden={!aside}>
              {notesInner}
            </aside>
          )
        })()}
      </div>
      {mobile && view === 'compare' && (
        <DiscoveryActions
          hasRound={!!round}
          allRejected={allRejected}
          pinnedCount={pinned.size}
          onGenerate={generate}
        />
      )}
      <RunPanel
        open={log}
        toggle={() => bottom(!log)}
        blind={blind || view === 'pairs'}
        openSource={openSource}
        go={(r, id) => {
          bottom(false)
          handle(r, id)
        }}
      />
      {evaluating && <Evaluation c={evaluating} close={() => evaluate(undefined)} />}
      {effectTrace && <Impact c={effectTrace} close={() => trace(undefined)} go={handle} />}
      {remember !== undefined && <Remember initial={remember} close={() => rememberAs(undefined)} />}
      {compare && (
        <Recovery overlay key={'compare:' + compare.id} onClose={() => compareWith(undefined)}>
          <Suspense fallback={<Busy />}>
            <Comparison
              base={compare}
              close={() => compareWith(undefined)}
              mix={(parentIds) => generate({ action: 'mix', parentIds })}
            />
          </Suspense>
        </Recovery>
      )}
      {portion && (
        <Recovery
          overlay
          key={'portion:' + portion.c.id + ':' + portion.target.selector}
          onClose={() => selectPortion(undefined)}
        >
          <Suspense fallback={<Busy />}>
            <ScreenEditor
              {...portion}
              close={() => selectPortion(undefined)}
              ask={generate}
              save={async (a, other) => {
                await app.update((s) => {
                  const next = editVersion(
                    s,
                    portion.c,
                    a,
                    other ? '화면 요소 조합' : '화면 일부 수정',
                    'prototype',
                  )
                  const last = activeRound(next)!
                  if (other) {
                    last.parents.push(other)
                    last.action = 'mix'
                  }
                  return next
                })
                focusId('')
                full(false)
                app.notify('새 시안을 저장했습니다.')
              }}
            />
          </Suspense>
        </Recovery>
      )}
      {mixer && (
        <Recovery overlay key={'mixer:' + mixer.roundId} onClose={() => mix(undefined)}>
          <Suspense fallback={<Busy />}>
            <MultimodalMixer
              candidates={mixer.candidates}
              allCandidates={allMixCandidates}
              roundId={mixer.roundId}
              close={() => {
                const originRound = mixer.roundId
                mix(undefined)
                if (stateRef.current.active !== originRound) start()
              }}
              review={() => {
                const req = mixer.request
                mix(undefined)
                ask({ ...req })
              }}
            />
          </Suspense>
        </Recovery>
      )}
      {wipeCompare && (
        <Recovery overlay key="wipe-compare" onClose={() => setWipeCompare(undefined)}>
          <Suspense fallback={<Busy />}>
            <ImageWipeCompare
              left={wipeCompare.left}
              right={wipeCompare.right}
              choices={imageCompareChoices.map(({ label, title, src }) => ({ label, title, src }))}
              close={() => setWipeCompare(undefined)}
            />
          </Suspense>
        </Recovery>
      )}
      {editing && (
        <EditDocument
          artifact={editing.a}
          close={() => edit(undefined)}
          commit={(a) => saveVersion(editing.c, a)}
        />
      )}
      {source && (
        <Modal title="프로젝트 연결" wide open={!app.overlay} close={() => showSource(false)}>
          <Recovery key="source-picker">
            <Suspense fallback={<Busy />}>
              <SourcePicker
                {...sourceProps}
                onDone={() => {
                  showSource(false)
                  if (!round) right(true)
                }}
              />
            </Suspense>
          </Recovery>
        </Modal>
      )}
      {retry && (
        <Modal
          title="이 후보만 다시 생성"
          close={() => {
            if (!launching) again(undefined)
          }}
        >
          <div className="flex flex-col gap-4">
            <p className="text-sm text-ink">{retry.c.angle}</p>
            <p className={ui.notice}>
              {routeName(retry.c.route, app.options)}에 이전 요청과 첨부 자료를 다시 보내며 추가 비용이 발생할
              수 있습니다. 다른 후보는 유지됩니다.
            </p>
            <button
              type="button"
              className={btn('primary', 'md')}
              disabled={launching}
              onClick={() => app.safe(rerun)}
            >
              다시 생성
            </button>
          </div>
        </Modal>
      )}
      {confirm && (
        <FinalizeCandidateModal
          key={confirm.c.id}
          confirm={confirm}
          state={state}
          onClose={() => accept(undefined)}
          onConfirm={handleConfirm}
        />
      )}
    </div>
  )
}
