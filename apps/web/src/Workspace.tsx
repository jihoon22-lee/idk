import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  CodeXml,
  FolderGit2,
  Layers,
  MessageCircle,
  Pencil,
  X,
} from 'lucide-react'
import {
  actions,
  jobSchema,
  type Artifact,
  type Candidate,
  type Constraint,
  type ElementPin,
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
import { useApp } from './state.tsx'
import {
  blankArtifact,
  Busy,
  classNames,
  clean,
  Empty,
  IconButton,
  Menu,
  Modal,
  routeName,
  useNarrow,
} from './common.tsx'
import Composer, { type Request } from './Composer.tsx'
import { PreviewFrame } from './Preview.tsx'
import { EditDocument } from './Document.tsx'
import { Evaluation, Impact, Remember } from './Feedback.tsx'
import type { SourceDocument } from './DocumentMixer.tsx'
import type { SourceProps } from './buildProps.ts'
import Notes, { letter } from './Notes.tsx'
import Recovery from './Recovery.tsx'
import { RunPanel } from './RunPanel.tsx'
import { CandidateCard } from './workspace/CandidateCard.tsx'
import { ConfirmModal, type CandidatePair } from './workspace/ConfirmModal.tsx'
import { HistoryDrawer } from './workspace/HistoryDrawer.tsx'
import { DiscoveryActions, WorkspaceToolbar, type View } from './workspace/WorkspaceToolbar.tsx'
import './workspace.css'

const DocumentMixer = lazy(() => import('./DocumentMixer.tsx'))
const Comparison = lazy(() => import('./Comparison.tsx'))
const ScreenEditor = lazy(() => import('./ScreenEditor.tsx'))
const PairPicker = lazy(() => import('./PairPicker.tsx'))
const Graph = lazy(() => import('./Graph.tsx'))
const BuildView = lazy(() => import('./build/BuildView.tsx'))
const SourcePicker = lazy(() => import('./build/SourcePicker.tsx'))

type Choose = (request: Request) => void

export default function WorkspacePage() {
  const app = useApp()
  const project = app.project!
  const state = project.state
  const round = activeRound(state)
  const list = round?.candidates ?? []
  const guest = project.id.startsWith('guest/')
  const [view, switchView] = useState<View>('compare')
  const [focus, focusId] = useState('')
  const [single, full] = useState(false)
  const [aside, right] = useState(!round || window.innerWidth >= 1536)
  const [history, left] = useState(false)
  const [log, bottom] = useState(false)
  const [request, ask] = useState<Request>()
  const [source, showSource] = useState(false)
  const [revealed, reveal] = useState(false)
  const [editing, edit] = useState<CandidatePair>()
  const [mixer, mix] = useState<{ sources: SourceDocument[]; roundId: string; request: Request }>()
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

  const show = useCallback((v: View) => {
    switchView(v)
    if (v === 'pairs') bottom(false)
    if (mobileRef.current || v === 'pairs') {
      right(false)
      left(false)
    }
  }, [])

  useEffect(() => {
    app.toggle(false)
    return () => {
      if (!matchMedia('(max-width:850px)').matches) app.toggle(true)
    }
  }, [app.toggle])

  useEffect(() => {
    reveal(false)
    if (stage.current) stage.current.scrollLeft = 0
  }, [round?.id])

  useEffect(() => {
    function close(e: KeyboardEvent) {
      if (e.key !== 'Escape' || document.querySelector('[role=dialog],[role=menu]')) return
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
            await app.update((prev) => setFocus(prev, roundId))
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
        await app.update((s) =>
          c.rejected
            ? patchWorkspace(mark(s, c.id, { rejected: false, reason: undefined }), {
                excluded: s.excluded.filter((v) => v !== c.reason),
              })
            : reject(s, c.id, jobsRef.current),
        )
      })
    },
    [app.safe, app.update],
  )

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

  const generate: Choose = useCallback(
    (r) => {
      const active = roundRef.current
      if (r.action === 'mix' && active && !r.text) {
        const candidates = listRef.current
        const activeIds = new Set(candidates.filter((c) => !c.rejected).map((c) => c.id))
        const hasMultiRoundSelection = !r.parentIds && selectedRef.current.some((p) => !activeIds.has(p.id))
        const ids = r.parentIds
          ? new Set(r.parentIds)
          : hasMultiRoundSelection
            ? undefined
            : new Set([...pinnedRef.current].filter((id): id is string => !!id && activeIds.has(id)))
        const sources = ids
          ? candidates.flatMap((candidate, i) => {
              if (candidate.rejected || !ids.has(candidate.id)) return []
              const a = contentOf(candidate, jobsRef.current)
              if (
                !a ||
                a.table ||
                a.proposal ||
                Object.keys(a.files).length ||
                !(a.markdown.trim() || a.summary.trim())
              )
                return []
              return [{ id: candidate.id, letter: String.fromCharCode(65 + i), artifact: a }]
            })
          : []
        if (ids && sources.length >= 2 && sources.length === ids.size) {
          app.notify('')
          mix({ sources, roundId: active.id, request: r })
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
    <div className="studio">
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
        onToggleHistory={handleToggleHistory}
        onSelectView={handleSelectView}
        onReveal={handleReveal}
        onToggleAside={handleToggleAside}
        onGenerate={generate}
      />
      <div className="studio-main">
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
        <main className="studio-body" aria-busy={!!waitingFor}>
          {waitingFor && (
            <span className="loading-round" role="status">
              선택한 탐색을 불러오는 중…
            </span>
          )}
          {view === 'pairs' && round ? (
            <Recovery key={'pairs:' + round.id} onRetry={() => switchView('compare')}>
              <Suspense fallback={<Busy />}>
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
              <Suspense fallback={<Busy />}>
                <Graph state={state} jobs={app.jobs} go={handle} />
              </Suspense>
            </Recovery>
          ) : view === 'build' && result && current ? (
            <Recovery key={'build:' + current.id} onRetry={() => switchView('compare')}>
              <Suspense fallback={<Busy />}>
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
              icon={view === 'build' ? <CodeXml /> : <Layers />}
              title={view === 'build' ? '개발을 시작할 결과를 선택하세요.' : '어디서부터 시작해 볼까요?'}
              description={
                state.settings.source
                  ? '연결된 원본 · ' + state.settings.source.ref
                  : '한 줄의 생각이나 작업 중인 프로젝트에서 시작하세요.'
              }
            >
              <div className="row-center flex-wrap">
                <button
                  className="primary small"
                  onClick={() => {
                    right(true)
                    setTab('thread')
                  }}
                >
                  <MessageCircle size={15} />
                  요청 작성
                </button>
                <button className="secondary small" onClick={openSource}>
                  <FolderGit2 size={15} />
                  소스 연결
                </button>
                <button className="secondary small" onClick={() => addBlank(true)}>
                  <CodeXml size={15} />
                  코드 작성
                </button>
                <button className="secondary small" onClick={() => addBlank(false)}>
                  <Pencil size={15} />
                  문서 작성
                </button>
              </div>
            </Empty>
          ) : (
            <>
              <div className="round-heading">
                <div className="inline">
                  {single && list.length > 1 && (
                    <IconButton label="모두 보기" onClick={() => full(false)}>
                      <ChevronLeft />
                    </IconButton>
                  )}
                  <Menu
                    trigger={
                      <button
                        aria-label={state.rounds.indexOf(round) + 1 + '차 탐색 선택'}
                        className="round-number"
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
                  <h2 className="truncate" title={round.change || round.goal}>
                    {round.change || round.goal || '고정한 요소로 만든 결과'}
                  </h2>
                </div>
                {list.length > 1 && (
                  <div className="letters">
                    {list.map((c, i) => (
                      <button
                        key={c.id}
                        className={classNames(c.id === current.id && 'active', c.rejected && 'out')}
                        aria-label={letter(i) + ' 후보로 이동'}
                        onClick={() => move(i)}
                      >
                        {letter(i)}
                        {state.selection.includes(c.id) && <i />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {round.review && (
                <div className="impact-warning" role="status">
                  <AlertTriangle size={15} />
                  <span>{round.review} 구현과 검증 결과는 당시 기준입니다.</span>
                  <button
                    className="textlink"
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
                  <IconButton
                    label="변경 검토 마침"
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
                  </IconButton>
                </div>
              )}
              <div
                ref={stage}
                className={classNames('stage', display && 'one')}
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
        {aside && <button className="notes-overlay" aria-label="의견 닫기" onClick={() => right(false)} />}
        <aside className={'notes' + (aside ? ' visible' : '')} aria-label="탐색 피드백" hidden={!aside}>
          <div className="row">
            <div className="seg">
              <button aria-pressed={tab === 'insight'} onClick={() => setTab('insight')}>
                선택과 조건
              </button>
              <button aria-pressed={tab === 'thread'} onClick={() => setTab('thread')}>
                대화
              </button>
            </div>
            <IconButton label="패널 접기" onClick={() => right(false)}>
              <X />
            </IconButton>
          </div>
          {aside && <Notes tab={tab} request={generate} go={handle} remember={rememberAs} />}
          <Composer
            nested
            focus={!current?.rejected && result ? current?.id : undefined}
            dialogue={tab === 'thread' && !!round}
            request={request}
            onStarted={start}
            openSource={openSource}
          />
        </aside>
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
            <DocumentMixer
              sources={mixer.sources}
              roundId={mixer.roundId}
              close={() => mix(undefined)}
              review={() => {
                mix(undefined)
                ask({ ...mixer.request })
              }}
              saved={() => {
                mix(undefined)
                start()
                app.notify('새 문서를 만들었습니다. 사용한 원문은 탐색 지도에서 다시 열 수 있습니다.')
              }}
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
          <div className="form-stack">
            <p>{retry.c.angle}</p>
            <p className="notice">
              {routeName(retry.c.route, app.options)}에 이전 요청과 첨부 자료를 다시 보내며 추가 비용이 발생할
              수 있습니다. 다른 후보는 유지됩니다.
            </p>
            <button className="primary" disabled={launching} onClick={() => app.safe(rerun)}>
              다시 생성
            </button>
          </div>
        </Modal>
      )}
      {confirm && (
        <ConfirmModal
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
