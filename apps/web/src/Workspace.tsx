import { lazy, Suspense, useState, useEffect, useRef } from 'react'
import {
  History,
  GitBranch,
  Check,
  CheckCircle2,
  AlertTriangle,
  PanelsTopLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  Workflow,
  CodeXml,
  FolderGit2,
  MessageCircle,
  Pin,
  X,
  FileText,
  MoreHorizontal,
  Maximize2,
  Minimize2,
  Columns2,
  Scale,
  Undo2,
  Merge,
  Shuffle,
  RotateCcw,
  Lightbulb,
  Pencil,
  Eye,
  Layers,
  ClipboardCheck,
  Sparkles,
  Ban,
} from 'lucide-react'
import {
  actions,
  formats,
  jobSchema,
  type Job,
  type Candidate,
  type Artifact,
  type Constraint,
  type Round,
  type Payload,
  type ElementPin,
} from '@idk/contracts'
import {
  uid,
  now,
  activeRound,
  contentOf,
  runFor,
  availableSelections,
  editVersion,
  reject,
  setFocus,
  visibleTickets,
  pin,
  mark,
  patchWorkspace,
  pendingImpact,
  confirmCandidate,
  dispatch,
} from '@idk/engine'
import { useApp } from './state.tsx'
import {
  Busy,
  Empty,
  Modal,
  IconButton,
  Menu,
  routeName,
  blankArtifact,
  relative,
  clean,
  classNames,
  useNarrow,
} from './common.tsx'
import Composer, { type Request } from './Composer.tsx'
import Preview, { PreviewFrame } from './Preview.tsx'
import DocumentView, { EditDocument, ExportMenu } from './Document.tsx'
import { Evaluation, Impact, Remember } from './Feedback.tsx'
import type { SourceDocument } from './DocumentMixer.tsx'
import type { SourceProps } from './buildProps.ts'
import Notes, { letter } from './Notes.tsx'
import { RunPanel, RunPlaceholder } from './RunPanel.tsx'
import './workspace.css'

const DocumentMixer = lazy(() => import('./DocumentMixer.tsx'))
const Comparison = lazy(() => import('./Comparison.tsx'))
const ScreenEditor = lazy(() => import('./ScreenEditor.tsx'))
const PairPicker = lazy(() => import('./PairPicker.tsx'))
const Graph = lazy(() => import('./Graph.tsx'))
const BuildView = lazy(() => import('./build/BuildView.tsx'))
const SourcePicker = lazy(() => import('./build/SourcePicker.tsx'))
const viewNames = { compare: '비교', pairs: '둘씩 고르기', map: '탐색 지도', build: '개발' }
type View = keyof typeof viewNames
type Pair = { c: Candidate; a: Artifact }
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
  const [editing, edit] = useState<Pair>()
  const [mixer, mix] = useState<{ sources: SourceDocument[]; roundId: string; request: Request }>()
  const [compare, compareWith] = useState<Candidate>()
  const [portion, selectPortion] = useState<Pair & { target: ElementPin }>()
  const [retry, again] = useState<{ job: Job; c: Candidate }>()
  const [launching, setLaunch] = useState(false)
  const [confirm, accept] = useState<Pair>()
  const [evaluating, evaluate] = useState<Candidate>()
  const [effectTrace, trace] = useState<Candidate>()
  const [remember, rememberAs] = useState<string>()
  const [reason, describe] = useState('')
  useEffect(() => {
    describe(confirm?.c.notes ?? '')
  }, [confirm])
  const [tab, setTab] = useState<'insight' | 'thread'>('insight')
  const stage = useRef<HTMLDivElement>(null)
  const mobile = useNarrow('(max-width: 780px)')
  const selected = availableSelections(state, app.jobs)
  const pinned = new Set([
    ...state.pins.map((p) => p.candidateId).filter(Boolean),
    ...selected.map((p) => p.id),
  ])
  const current = list.find((c) => c.id === focus) ?? list.find((c) => c.selected) ?? list[0]
  const result = current && contentOf(current, app.jobs)
  const blind = !!round?.blind && !revealed
  const display = single || list.length === 1
  const show = (v: View) => {
    switchView(v)
    if (v === 'pairs') bottom(false)
    if (mobile || v === 'pairs') {
      right(false)
      left(false)
    }
  }
  useEffect(() => {
    app.toggle(false)
    return () => {
      if (!matchMedia('(max-width:850px)').matches) app.toggle(true)
    }
  }, [])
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
  }, [log, history, aside, single, view])
  const jump = useRef(0)
  const [waitingFor, setWaiting] = useState('')
  function handle(roundId: string, id?: string) {
    const sequence = ++jump.current
    app.safe(async () => {
      if (roundId !== state.active) {
        setWaiting(roundId)
        try {
          const target = setFocus(state, roundId)
          await app.hydrate(visibleTickets(target))
          if (sequence !== jump.current || app.current.current?.id !== project.id) return
          await app.update((s) => setFocus(s, roundId))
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
  }
  useEffect(() => {
    if (app.target?.id !== project.id || !app.target?.roundId) return
    const result = app.target
    app.focusResult(undefined)
    if (state.rounds.some((r) => r.id === result.roundId))
      handle(result.roundId!, result.candidateId ?? undefined)
    else app.notify('이 결과는 현재 작업 공간에 없습니다. 저장 지점을 확인하세요.')
  }, [app.target, project.id])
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
  function openInsight() {
    setTab('insight')
    right(true)
    left(false)
    if (app.compact) bottom(false)
  }
  function start() {
    focusId('')
    full(false)
    show('compare')
    if (!mobile && !aside && window.innerWidth >= 1536) right(true)
  }
  const sourceProps: SourceProps = {
    state,
    jobs: app.jobs,
    options: app.options,
    signedIn: app.signed && !guest,
    openLogin: () => {
      showSource(false)
      if (guest) app.safe(app.saveSample)
      else app.show('login')
    },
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
  function build(c: Candidate) {
    focusId(c.id)
    show('build')
  }
  function choose(c: Candidate) {
    app.safe(() =>
      app.update((s) => ({
        ...s,
        selection: s.selection.includes(c.id)
          ? s.selection.filter((i) => i !== c.id)
          : [...s.selection.slice(-5), c.id],
      })),
    )
    focusId(c.id)
  }
  function keep(c: Candidate, p: Omit<Constraint, 'id'>) {
    const matches = state.pins.find((k) => k.value === p.value && k.element?.selector === p.element?.selector)
    if (!matches && state.pins.length >= 50) {
      app.notify('고정은 최대 50개까지 가능합니다.')
      return
    }
    app.safe(async () => {
      await app.update((s) => pin(s, { ...p, candidateId: c.id }))
      app.notify(
        matches ? '고정을 해제했습니다.' : clean(p.label, 33) + ' 고정됨 · 다음 탐색에도 유지합니다.',
      )
    })
  }
  function rejectOne(c: Candidate) {
    app.safe(async () => {
      await app.update((s) =>
        c.rejected
          ? patchWorkspace(mark(s, c.id, { rejected: false, reason: undefined }), {
              excluded: s.excluded.filter((v) => v !== c.reason),
            })
          : reject(s, c.id, app.jobs),
      )
    })
  }
  async function saveVersion(c: Candidate, a: Artifact, code = false) {
    await app.update((s) => editVersion(s, c, a, code ? '코드 수정' : '직접 편집', code ? 'code' : undefined))
    focusId('')
    full(false)
    app.notify('새 버전을 저장했습니다. 이전 결과는 탐색 지도에 남습니다.')
  }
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
  const openSource = () => {
    if (!sourceProps.signedIn) sourceProps.openLogin()
    else showSource(true)
  }
  const generate: Choose = (r) => {
    if (r.action === 'mix' && round && !r.text) {
      const activeIds = new Set(list.filter((c) => !c.rejected).map((c) => c.id))
      const hasMultiRoundSelection = !r.parentIds && selected.some((p) => !activeIds.has(p.id))
      const ids = r.parentIds
        ? new Set(r.parentIds)
        : hasMultiRoundSelection
          ? undefined
          : new Set([...pinned].filter((id): id is string => !!id && activeIds.has(id)))
      const sources = ids
        ? list.flatMap((candidate, i) => {
            if (candidate.rejected || !ids.has(candidate.id)) return []
            const a = contentOf(candidate, app.jobs)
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
        mix({ sources, roundId: round.id, request: r })
        return
      }
    }
    ask({ ...r })
  }
  const controls = (
    <div className="discovery-actions">
      {round && (
        <>
          <button
            className={classNames('ghost', 'small', list.every((c) => c.rejected) && 'again')}
            onClick={() => generate({ action: 'other' })}
          >
            <Shuffle size={15} />
            다른 거
          </button>
          <Menu
            align="end"
            trigger={
              <button aria-label="다시 탐색하는 방법" className="icon-btn">
                <ChevronDown />
              </button>
            }
            options={[
              {
                label: '이것만 유지',
                icon: <Pin />,
                detail: '고른 요소만 다음 탐색에 남깁니다.',
                run: () => generate({ action: 'keep' }),
              },
              {
                label: '전제부터 다시',
                icon: <Lightbulb />,
                detail: '문제 자체를 다르게 정의합니다.',
                run: () => generate({ action: 'rethink' }),
              },
              {
                label: '처음부터 다시',
                icon: <RotateCcw />,
                detail: '새 목표로 시작하고 이력은 보존합니다.',
                run: () => generate({ action: 'reset', format: 'idea' }),
              },
            ]}
          />
          {pinned.size >= 2 && (
            <button className="primary small" onClick={() => generate({ action: 'mix' })}>
              <Merge size={15} />
              조합 <span>{pinned.size}</span>
            </button>
          )}
        </>
      )}
    </div>
  )
  return (
    <div className="studio">
      <div className="studio-tools">
        <div className="inline">
          <IconButton
            label="탐색 이력"
            aria-pressed={history}
            className={history ? 'active' : ''}
            onClick={() => {
              left(!history)
              if (mobile) right(false)
            }}
          >
            <History />
          </IconButton>
          <div className="seg">
            {(
              [
                ['compare', Columns2],
                ['pairs', Scale],
                ['map', Workflow],
                ['build', CodeXml],
              ] as const
            ).map(([v, I]) => (
              <button
                key={v}
                aria-label={viewNames[v]}
                aria-pressed={v === view}
                disabled={
                  (v === 'map' && !round) ||
                  (v === 'pairs' && list.filter((c) => !c.rejected && contentOf(c, app.jobs)).length < 2)
                }
                title={v === 'pairs' ? '결과가 두 개 이상일 때 모델을 가리고 비교합니다.' : viewNames[v]}
                onClick={() => {
                  if (view === 'compare' && v === 'compare') full(false)
                  show(v)
                }}
              >
                <I size={15} />
                <span>{viewNames[v]}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="inline">
          {!mobile && view !== 'pairs' && controls}
          {blind && view !== 'pairs' && (
            <button className="ghost small" onClick={() => reveal(true)}>
              <Eye size={15} />
              {!mobile && '모델 공개'}
            </button>
          )}
          <button
            aria-label="의견과 고정"
            className={classNames('ghost small', aside && 'active')}
            aria-pressed={aside}
            onClick={() => {
              if (aside) right(false)
              else openInsight()
            }}
          >
            <MessageCircle size={16} />
            {!mobile ? '의견과 고정' : ''}
            {!!state.pins.length && <b>{state.pins.length}</b>}
          </button>
        </div>
      </div>
      <div className="studio-main">
        {history && (
          <>
            <button className="history-overlay" aria-label="이력 닫기" onClick={() => left(false)} />
            <aside className="history">
              <div className="row">
                <h2>탐색 이력</h2>
                <IconButton label="이력 접기" onClick={() => left(false)}>
                  <X />
                </IconButton>
              </div>
              <button className="secondary small" onClick={openSource}>
                <FolderGit2 size={15} />
                {state.settings.source ? '소스 변경' : '소스 연결'}
              </button>
              {state.rounds
                .map((r, i) => (
                  <button
                    className={r.id === state.active ? 'here' : ''}
                    key={r.id}
                    onClick={() => handle(r.id)}
                  >
                    <small>
                      {i + 1} · {actions[r.action]}　{formats[r.format]}
                    </small>
                    <strong>{clean(r.change || r.goal || '남긴 요소로 탐색', 62)}</strong>
                    <small>
                      {r.candidates.length}개 후보 · {relative(r.createdAt)}
                    </small>
                  </button>
                ))
                .reverse()}
              {!round && <p className="sub">탐색을 시작하면 이전 결과를 여기서 다시 열 수 있습니다.</p>}
            </aside>
          </>
        )}
        <main className="studio-body" aria-busy={!!waitingFor}>
          {waitingFor && (
            <span className="loading-round" role="status">
              선택한 탐색을 불러오는 중…
            </span>
          )}
          <Suspense fallback={<Busy />}>
            {view === 'pairs' && round ? (
              <PairPicker
                key={round.id}
                round={round}
                close={() => show('compare')}
                generate={generate}
                decide={accept}
              />
            ) : view === 'map' ? (
              <Graph state={state} jobs={app.jobs} go={handle} />
            ) : view === 'build' && result && current ? (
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
                            rounds: s.rounds.map((r) =>
                              r.id === round.id ? { ...r, review: undefined } : r,
                            ),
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
                    const html = ['prototype', 'code'].includes(round.format) && a?.files['index.html']
                    const checked = state.selection.includes(c.id)
                    const enlarged = () => {
                      focusId(c.id)
                      full(!single)
                    }
                    const parts = a && [
                      ...a.parts,
                      { label: '전체 방향', value: clean(a.title + ' · ' + a.summary, 1500) },
                    ]
                    const depends = pendingImpact(state, c.id)
                    const evaluation = state.evaluations?.find((e) => e.candidateId === c.id)
                    return (
                      <section
                        key={c.id}
                        aria-label={letter(i) + ' 후보'}
                        className={classNames('candidate', checked && 'chosen', c.rejected && 'rejected')}
                        onPointerDown={() => focusId(c.id)}
                        style={
                          {
                            '--tone': ['#7255df', '#267e82', '#c96f39', '#7f69d8', '#a4517e', '#426cbe'][
                              i % 6
                            ],
                          } as React.CSSProperties
                        }
                      >
                        <div className="candidate-head">
                          <b className="letter">{letter(i)}</b>
                          <button
                            className="candidate-name"
                            title={a ? a.summary : c.angle}
                            onClick={() => (list.length > 1 ? enlarged() : openInsight())}
                          >
                            <strong className="truncate">{a?.title ?? c.angle}</strong>
                            {c.route && (
                              <small className="truncate">
                                {blind ? '블라인드 비교' : routeName(c.route, app.options)}
                              </small>
                            )}
                          </button>
                          {job?.result?.warnings?.length ? (
                            <IconButton
                              className="warn"
                              label="확인이 필요한 내용"
                              onClick={() => app.notify(job.result!.warnings!.join(' · '))}
                            >
                              <AlertTriangle />
                            </IconButton>
                          ) : null}
                          {c.selected && <CheckCircle2 size={16} className="purple" aria-label="확정함" />}
                          {list.length > 1 && (
                            <IconButton label={display ? '모두 보기' : '크게 보기'} onClick={enlarged}>
                              {display ? <Minimize2 /> : <Maximize2 />}
                            </IconButton>
                          )}
                          {a && (
                            <Menu
                              align="end"
                              trigger={
                                <button className="icon-btn" aria-label="후보 작업">
                                  <MoreHorizontal />
                                </button>
                              }
                              options={[
                                {
                                  label: '이 결과로 확정',
                                  icon: <ClipboardCheck />,
                                  disabled: c.rejected,
                                  run: () => {
                                    accept({ c, a })
                                    describe('')
                                  },
                                },
                                {
                                  label: evaluation ? '평가 보기' : '사용 후기 남기기',
                                  icon: <CheckCircle2 />,
                                  run: () => evaluate(c),
                                },
                                ...(depends.length
                                  ? [
                                      {
                                        label: '변경 영향',
                                        icon: <Workflow />,
                                        detail: depends.length + '개 하위 탐색과 연결된 파일·검사',
                                        run: () =>
                                          app.safe(async () => {
                                            const linked = new Set(pendingImpact(state, c.id))
                                            await app.hydrate(
                                              state.rounds
                                                .filter((r) => linked.has(r.id))
                                                .flatMap((r) =>
                                                  r.candidates.flatMap((v) => [v.ticket, v.buildTicket]),
                                                ),
                                            )
                                            trace(c)
                                          }),
                                      },
                                    ]
                                  : []),
                                {
                                  label: '버전 비교',
                                  icon: <Columns2 />,
                                  disabled: c.rejected,
                                  run: () => compareWith(c),
                                },
                                {
                                  label: '여기에서 분기',
                                  icon: <GitBranch />,
                                  disabled: c.rejected,
                                  run: () => generate({ action: 'branch', parentIds: [c.id] }),
                                },
                                {
                                  label: '제품 명세 만들기',
                                  icon: <FileText />,
                                  disabled: c.rejected,
                                  run: () =>
                                    generate({ action: 'branch', format: 'plan', parentIds: [c.id] }),
                                },
                                {
                                  label: 'UI·UX 시안 만들기',
                                  icon: <PanelsTopLeft />,
                                  disabled: c.rejected,
                                  run: () =>
                                    generate({ action: 'branch', format: 'prototype', parentIds: [c.id] }),
                                },
                                {
                                  label: 'AI로 구현',
                                  icon: <Sparkles />,
                                  disabled: c.rejected,
                                  run: () =>
                                    generate({ action: 'implement', format: 'code', parentIds: [c.id] }),
                                },
                                { label: '코드 열기', icon: <CodeXml />, run: () => build(c) },
                                {
                                  label: '문서 편집',
                                  icon: <Pencil />,
                                  detail: depends.length
                                    ? '변경 검토 대상 ' + depends.length + '개'
                                    : undefined,
                                  run: () => edit({ c, a }),
                                },
                                { label: '의견과 요구사항', icon: <MessageCircle />, run: openInsight },
                              ]}
                            />
                          )}
                        </div>
                        {c.rejected ? (
                          <Empty
                            icon={<Ban />}
                            title="이 방향을 제외했습니다."
                            description="다음 탐색에서 같은 방향을 피합니다."
                          >
                            <div className="row-center flex-wrap">
                              <button className="secondary small" onClick={() => rejectOne(c)}>
                                <Undo2 size={14} />
                                제외 취소
                              </button>
                              <button
                                className="ghost small"
                                onClick={() => {
                                  const why = window.prompt(
                                    '다음 탐색에서 피하고 싶은 점을 적어주세요. 입력하지 않아도 됩니다.',
                                    c.notes ?? '',
                                  )
                                  if (why === null) return
                                  app.safe(() =>
                                    app.update((s) =>
                                      mark(
                                        reject(
                                          patchWorkspace(s, {
                                            excluded: s.excluded.filter((v) => v !== c.reason),
                                          }),
                                          c.id,
                                          app.jobs,
                                          why.trim(),
                                        ),
                                        c.id,
                                        { notes: why.slice(0, 2000) },
                                      ),
                                    ),
                                  )
                                }}
                              >
                                {c.notes ? '이유 수정' : '이유 추가'}
                              </button>
                            </div>
                          </Empty>
                        ) : !a ? (
                          <RunPlaceholder job={job} c={c} onRetry={() => job && again({ c, job })} />
                        ) : (
                          <>
                            {html ? (
                              <Preview
                                html={html}
                                onEdit={(target) => selectPortion({ c, a, target })}
                                onSelect={(el) =>
                                  keep(c, { element: el, label: '화면 요소', value: el.selector })
                                }
                              />
                            ) : (
                              <DocumentView
                                artifact={a}
                                state={state}
                                pin={(p) => keep(c, p)}
                                onChange={(a) => app.safe(() => saveVersion(c, a))}
                              />
                            )}
                            {a.proposal && (
                              <div className="recommended">
                                <div>
                                  <strong>
                                    {formats[a.proposal.format]} · {a.proposal.angles.length}개 방향
                                  </strong>
                                  {a.proposal.angles.map((angle, i) => (
                                    <p key={i}>
                                      <b>{letter(i)}</b> {clean(angle, 140)}
                                    </p>
                                  ))}
                                </div>
                                <button
                                  className="primary small"
                                  onClick={() =>
                                    generate({
                                      action: 'refine',
                                      format: a.proposal!.format,
                                      parentIds: [c.id],
                                      proposal: a.proposal,
                                    })
                                  }
                                >
                                  제안 검토하기
                                  <ArrowRight size={15} />
                                </button>
                              </div>
                            )}
                            <div className="candidate-foot">
                              <button
                                aria-pressed={checked}
                                className={classNames('small', checked ? 'primary' : 'secondary')}
                                onClick={() => choose(c)}
                              >
                                <Check size={15} />
                                {checked ? '선택됨' : '선택'}
                              </button>
                              <Menu
                                trigger={
                                  <button className="ghost small">
                                    <Pin size={15} />
                                    고정
                                  </button>
                                }
                                label="다음 탐색에도 유지할 요소"
                                options={parts!.map((p) => ({
                                  label: clean(p.label, 30),
                                  detail: clean(p.value, 70),
                                  selected: state.pins.some((k) => k.value === p.value),
                                  run: () => keep(c, p),
                                }))}
                              />
                              <IconButton label="이 방향 제외" onClick={() => rejectOne(c)}>
                                <Ban />
                              </IconButton>
                              <span className="grow" />
                              {display && (
                                <button
                                  className="secondary small single-next"
                                  onClick={() => (c.selected ? evaluate(c) : accept({ c, a }))}
                                >
                                  {c.selected ? (evaluation ? '평가 보기' : '후기 남기기') : '결과 확정'}
                                </button>
                              )}
                              {!html && (
                                <IconButton label="문서 편집" onClick={() => edit({ c, a })}>
                                  <Pencil />
                                </IconButton>
                              )}
                              <ExportMenu
                                artifact={a}
                                state={state}
                                child={
                                  <button className="icon-btn" aria-label="내보내기">
                                    <ArrowRight style={{ transform: 'rotate(-45deg)' }} />
                                  </button>
                                }
                              />
                            </div>
                          </>
                        )}
                      </section>
                    )
                  })}
                </div>
              </>
            )}
          </Suspense>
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
      {mobile && view === 'compare' && controls}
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
        <Suspense fallback={<Busy />}>
          <Comparison
            base={compare}
            close={() => compareWith(undefined)}
            mix={(parentIds) => generate({ action: 'mix', parentIds })}
          />
        </Suspense>
      )}
      {portion && (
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
      )}
      {mixer && (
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
          <Suspense fallback={<Busy />}>
            <SourcePicker
              {...sourceProps}
              onDone={() => {
                showSource(false)
                if (!round) right(true)
              }}
            />
          </Suspense>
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
        <Modal title="결과 확정" close={() => accept(undefined)}>
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault()

              app.safe(async () => {
                await app.update((s) => confirmCandidate(s, confirm.c, confirm.a, reason))
                focusId(confirm.c.id)
                full(true)
                accept(undefined)
                app.notify('확정한 결과를 이 프로젝트의 결정에 남겼습니다.')
              })
            }}
          >
            <strong>{confirm.a.title}</strong>
            <p className="sub">{confirm.a.summary}</p>
            <label className="field">
              선택한 이유 · 선택 사항
              <textarea
                className="input"
                value={reason}
                maxLength={1500}
                onChange={(e) => describe(e.target.value)}
              />
            </label>
            <div className="row">
              <ExportMenu artifact={confirm.a} state={state} />
              <button className="primary">확정하기</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
