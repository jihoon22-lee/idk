import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Heart,
  Layers,
  ListChecks,
  Merge,
  MousePointer2,
  Pin,
  Plus,
  RefreshCcw,
  RotateCcw,
  Shuffle,
  Tag,
  Trophy,
  Undo2,
  X,
} from 'lucide-react'
import { contentOf, pin } from '@idk/engine'
import {
  answerPair,
  championCandidates,
  detectCycles,
  expectedPairCount,
  joinCandidate,
  newReview,
  nextPair,
  pairOrder,
  recordReview,
  reviewScores,
  stillCurrent,
} from '@idk/engine/match'
import type { Artifact, Candidate, PairChoice, PairResponse, PairReview, Round } from '@idk/contracts'
import { useApp } from './state.tsx'
import { Busy, Modal, Empty, IconButton, useNarrow, classNames, clean } from './common.tsx'
import { askConfirm } from './ConfirmDialog.tsx'
import DocumentView, { Prose } from './Document.tsx'
import { PreviewFrame } from './Preview.tsx'
import type { Request } from './Composer.tsx'

const ImageView = lazy(() => import('./formats/ImageView.tsx'))
const DiagramView = lazy(() => import('./formats/DiagramView.tsx'))
const SlideView = lazy(() => import('./formats/SlideView.tsx'))
const AppView = lazy(() => import('./formats/AppView.tsx'))
const HypothesisCard = lazy(() => import('./HypothesisCard.tsx'))

type Entry = {
  c: Candidate
  a: Artifact
  roundId: string
  roundIndex: number
  letter: string
}
type Props = {
  round: Round
  close: () => void
  generate: (v: Request) => void
  decide: (v: { c: Candidate; a: Artifact }) => void
}

const PRESET_CRITERIA = ['명확성', '완성도', '차별성'] as const
const MAX_TOURNAMENT_CANDIDATES = 16
const MAX_CRITERIA = 12

export default function PairPicker(props: Props) {
  const app = useApp()
  const state = app.project!.state

  // Map all non-rejected candidates across all rounds so cross-round champion tournaments work seamlessly.
  const allEntries = useMemo(() => {
    const map = new Map<string, Entry>()
    state.rounds.forEach((r, roundIndex) => {
      r.candidates.forEach((c, cIdx) => {
        if (c.rejected) return
        const a = contentOf(c, app.jobs)
        if (!a) return
        const letter =
          r.id === props.round.id
            ? String.fromCharCode(65 + cIdx)
            : `${roundIndex + 1}차 ${String.fromCharCode(65 + cIdx)}`
        map.set(c.id, { c, a, roundId: r.id, roundIndex, letter })
      })
    })
    return map
  }, [state.rounds, props.round.id, app.jobs])

  const roundRows = useMemo(
    () =>
      props.round.candidates.flatMap((c) => {
        const entry = allEntries.get(c.id)
        return entry ? [entry] : []
      }),
    [props.round.candidates, allEntries],
  )

  const prior = props.round.pairReview

  // Hydrate any cross-round candidates referenced by an existing pairReview after reload.
  useEffect(() => {
    if (!prior?.ids.length) return
    const missingTickets: string[] = []
    for (const id of prior.ids) {
      if (allEntries.has(id)) continue
      for (const r of state.rounds) {
        const found = r.candidates.find((c) => c.id === id)
        if (found?.ticket) missingTickets.push(found.ticket)
      }
    }
    if (missingTickets.length) {
      void app.hydrate(missingTickets).catch(() => {})
    }
  }, [prior?.ids, allEntries, state.rounds, app.hydrate])

  const champions = useMemo(() => championCandidates(state, app.jobs), [state, app.jobs])
  const hasCrossRoundChampions = useMemo(
    () => champions.length >= 2 && new Set(champions.map((c) => c.roundId)).size >= 2,
    [champions],
  )

  // A delayed model must not reshuffle results while someone is actively reading them.
  const [initialState, setInitialState] = useState(() => ({
    roundId: props.round.id,
    ids: roundRows.map((v) => v.c.id),
  }))
  const initialIds = initialState.roundId === props.round.id ? initialState.ids : roundRows.map((v) => v.c.id)
  const replace = (nextIds: string[]) => setInitialState({ roundId: props.round.id, ids: nextIds })
  const ids = Array.isArray(prior?.ids) ? prior.ids : initialIds
  const retained = ids.flatMap((id) => {
    const entry = allEntries.get(id)
    return entry ? [entry] : []
  })
  const visible = retained.length === ids.length && ids.length >= 2 ? retained : roundRows
  const visibleSet = new Set(visible.map((e) => e.c.id))
  const isCrossRoundMode = visible.some((e) => e.roundId !== props.round.id)
  const lateCandidates = isCrossRoundMode ? [] : roundRows.filter((row) => !visibleSet.has(row.c.id))

  async function launchChampionTournament() {
    if (!hasCrossRoundChampions) return
    const champIds = champions.slice(0, MAX_TOURNAMENT_CANDIDATES).map((c) => c.id)
    if (
      prior?.answers.length &&
      !(await askConfirm({
        title: '회차 간 대표 비교 시작',
        message: '현재 비교 기록을 대체하고 각 회차의 대표 후보로 새 블라인드 비교를 시작할까요?',
        confirmLabel: '대표 비교 시작',
        danger: true,
      }))
    ) {
      return
    }
    app.safe(async () => {
      const tickets: string[] = []
      for (const id of champIds) {
        for (const r of state.rounds) {
          const found = r.candidates.find((c) => c.id === id)
          if (found?.ticket && !contentOf(found, app.jobs)) tickets.push(found.ticket)
        }
      }
      if (tickets.length) await app.hydrate(tickets)
      const next = newReview(champIds)
      await app.update((s) => recordReview(s, props.round, next))
      replace(next.ids)
      app.notify(`회차 간 대표 후보 ${champIds.length}개 블라인드 비교를 시작했습니다.`)
    })
  }

  async function switchToCurrentRound() {
    if (roundRows.length < 2) return
    if (
      prior?.answers.length &&
      !(await askConfirm({
        title: '현재 탐색 비교로 전환',
        message: '회차 간 대표 비교 기록을 지우고 현재 탐색 후보만 다시 비교할까요?',
        confirmLabel: '전환하기',
        danger: true,
      }))
    ) {
      return
    }
    const all = roundRows.slice(0, MAX_TOURNAMENT_CANDIDATES).map((e) => e.c.id)
    app.safe(async () => {
      const next = newReview(all)
      await app.update((s) => recordReview(s, props.round, next))
      replace(next.ids)
    })
  }

  if (visible.length < 2)
    return (
      <Empty
        title="두 개 이상의 결과가 필요합니다."
        description="생성이 끝난 후보 또는 직접 작성한 시안을 비교할 수 있습니다."
      >
        <div className="flex flex-wrap items-center justify-center gap-2">
          {hasCrossRoundChampions && (
            <button type="button" className="primary small" onClick={() => void launchChampionTournament()}>
              <Trophy size={15} />
              회차 간 대표 비교
            </button>
          )}
          <button type="button" className="secondary" onClick={props.close}>
            비교로 돌아가기
          </button>
        </div>
      </Empty>
    )

  return (
    <>
      {lateCandidates.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-accent-soft px-3 py-1.5 text-[13px] text-ink"
          role="status"
        >
          <span>새로 준비된 후보가 {lateCandidates.length}개 있습니다.</span>
          {visible.length < MAX_TOURNAMENT_CANDIDATES && (
            <button
              type="button"
              className="textlink"
              onClick={() =>
                app.safe(async () => {
                  const base =
                    prior &&
                    stillCurrent(
                      prior,
                      visible.map((e) => e.c.id),
                    )
                      ? prior
                      : newReview(visible.map((e) => e.c.id))
                  let next = base
                  for (const row of lateCandidates) {
                    if (next.ids.length >= MAX_TOURNAMENT_CANDIDATES) break
                    next = joinCandidate(next, row.c.id)
                  }
                  await app.update((s) => recordReview(s, props.round, next))
                  replace(next.ids)
                  app.notify('기존 비교 기록을 유지한 채 새 후보가 합류했습니다.')
                })
              }
            >
              새 후보 합류 (기존 기록 유지)
            </button>
          )}
          <button
            type="button"
            className="text-xs font-medium text-muted hover:text-ink hover:underline"
            onClick={() =>
              void (async () => {
                if (
                  prior?.answers.length &&
                  !(await askConfirm({
                    title: '새 후보 포함해 처음부터 다시 비교',
                    message: '이 비교의 메모와 선택을 지우고 새 후보를 포함해 처음부터 비교할까요?',
                    confirmLabel: '처음부터 다시',
                    danger: true,
                  }))
                )
                  return
                const all = roundRows.slice(0, MAX_TOURNAMENT_CANDIDATES).map((e) => e.c.id)
                app.safe(async () => {
                  const next = newReview(all)
                  await app.update((s) => recordReview(s, props.round, next))
                  replace(next.ids)
                })
              })()
            }
          >
            처음부터 다시
          </button>
        </div>
      )}
      <PickSession
        key={visible.map((e) => e.c.id).join(',')}
        {...props}
        rows={visible}
        isCrossRoundMode={isCrossRoundMode}
        canStartChampions={hasCrossRoundChampions}
        canSwitchToRound={isCrossRoundMode && roundRows.length >= 2}
        onStartChampions={() => void launchChampionTournament()}
        onSwitchToRound={() => void switchToCurrentRound()}
      />
    </>
  )
}

const labels: Record<PairChoice, string> = {
  left: '왼쪽',
  right: '오른쪽',
  both: '둘 다',
  neither: '둘 다 아님',
  skip: '보류',
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function PickSession({
  round,
  close,
  generate,
  decide,
  rows,
  isCrossRoundMode,
  canStartChampions,
  canSwitchToRound,
  onStartChampions,
  onSwitchToRound,
}: Props & {
  rows: Entry[]
  isCrossRoundMode: boolean
  canStartChampions: boolean
  canSwitchToRound: boolean
  onStartChampions: () => void
  onSwitchToRound: () => void
}) {
  const app = useApp()
  const s = app.project!.state
  const ids = rows.map((v) => v.c.id)
  const [initial] = useState(() => newReview(ids))
  const [optimistic, setOptimistic] = useState<PairReview | null>(null)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [note, type] = useState('')
  const [activeCriterion, setActiveCriterion] = useState('')
  const [addingCriterion, setAddingCriterion] = useState(false)
  const [customCriterion, setCustomCriterion] = useState('')
  const [summaryCriterion, setSummaryCriterion] = useState('')
  const [reviewing, showScore] = useState(false)
  const [reset, resetting] = useState(false)
  const [picked, select] = useState<string[]>()
  const [expandedPreview, setExpandedPreview] = useState<string | null>(null)
  const [mobileSide, slide] = useState(0)
  const [picking, pick] = useState('')
  const [condition, copyAsPin] = useState<string>()
  const compact = useNarrow('(max-width:780px)')
  const [width, resize] = useState(0)
  const [stage, mode] = useState('default')
  const [showEvalEvidence, setShowEvalEvidence] = useState(false)
  const [busy, wait] = useState(false)
  const saveSeq = useRef(0)

  const evalGateByCandidate = useMemo(() => {
    const map = new Map<string, import('@idk/contracts').EvalGateSummary>()
    for (const r of s.rounds) {
      for (const c of r.candidates) {
        const gate = app.jobs.find((j) => j.id === c.buildTicket)?.result?.build?.evalGate
        if (gate) map.set(c.id, gate)
      }
    }
    return map
  }, [s.rounds, app.jobs])
  const hasAnyEvalEvidence = evalGateByCandidate.size > 0

  const persisted = round.pairReview && stillCurrent(round.pairReview, ids) ? round.pairReview : initial
  const review = optimistic ?? persisted
  const isAdaptive = Boolean(review.adaptive || review.ids.length > 6)
  const totalPairs = useMemo(() => expectedPairCount(review), [review])

  const fallbackPairs = useMemo(() => {
    const needsFallback = !isAdaptive || review.answers.some((a) => !a.leftId || !a.rightId)
    return needsFallback && review.ids.length >= 2 ? pairOrder(review.ids) : []
  }, [review.ids, review.answers, isAdaptive])

  function resolvePair(answer: PairResponse | undefined, answerIdx: number): [string, string] | undefined {
    if (answer?.leftId && answer?.rightId) return [answer.leftId, answer.rightId]
    return fallbackPairs[answerIdx]
  }

  const next = useMemo(() => nextPair(review), [review])
  const index = review.answers.length
  const current = editingIndex !== null ? resolvePair(review.answers[editingIndex], editingIndex) : next
  const finished = editingIndex === null && (!current || reviewing)

  const availableCriteria = useMemo(() => {
    const list: string[] = [...PRESET_CRITERIA]
    for (const c of review.criteria ?? []) {
      if (c && !list.includes(c)) list.push(c)
    }
    for (const ans of review.answers) {
      if (ans.criterion && !list.includes(ans.criterion)) list.push(ans.criterion)
    }
    return list
  }, [review.criteria, review.answers])

  const summaryCriteriaTabs = useMemo(() => {
    const set = new Set<string>()
    for (const ans of review.answers) {
      if (ans.criterion) set.add(ans.criterion)
    }
    for (const c of review.criteria ?? []) {
      if (c) set.add(c)
    }
    return [...set]
  }, [review.answers, review.criteria])

  const activeSummaryFilter =
    summaryCriterion && summaryCriteriaTabs.includes(summaryCriterion) ? summaryCriterion : ''

  const scores = useMemo(
    () => reviewScores(review, activeSummaryFilter || undefined),
    [review, activeSummaryFilter],
  )
  const cycles = useMemo(() => detectCycles(review), [review])

  const selected = picked ?? scores.filter((x) => x.leading).map((x) => x.id)
  const entry = (id: string) => rows.find((v) => v.c.id === id)!
  const initialLetter = (id: string) => entry(id)?.letter ?? '?'
  const html = !!current?.some((id) => entry(id)?.a.files['index.html'])

  function storeReview(nextReview: PairReview, nextNote = '', returnToSummary = false) {
    const seq = ++saveSeq.current
    setOptimistic(nextReview)
    type(nextNote)
    select(undefined)
    setEditingIndex(null)
    showScore(returnToSummary)
    pick('')
    slide(0)
    void app
      .update((state) => recordReview(state, round, nextReview))
      .then(() => {
        if (saveSeq.current === seq) setOptimistic(null)
      })
      .catch((e) => {
        if (saveSeq.current === seq) setOptimistic(null)
        app.problem(e)
      })
  }

  function addCustomCriterion() {
    const cleaned = customCriterion.trim().slice(0, 200)
    if (!cleaned || busy) return
    const existing = review.criteria ?? []
    const nextCriteria = existing.includes(cleaned) ? existing : [...existing, cleaned].slice(0, MAX_CRITERIA)
    setActiveCriterion(cleaned)
    setCustomCriterion('')
    setAddingCriterion(false)
    if (nextCriteria !== existing) {
      const updated: PairReview = { ...review, criteria: nextCriteria }
      setOptimistic(updated)
      void app
        .update((state) => recordReview(state, round, updated))
        .then(() => setOptimistic(null))
        .catch(() => setOptimistic(null))
    }
  }

  function approve() {
    const text = condition?.trim()
    if (!text || busy) return
    wait(true)
    app.safe(async () => {
      try {
        await app.update((state) => {
          if (state.active !== round.id) throw new Error('탐색이 바뀌었습니다.')
          if (state.pins.some((v) => !v.element && v.value === text))
            throw new Error('이미 고정한 조건입니다.')
          return pin(state, { label: '요구사항', value: text })
        })
        copyAsPin(undefined)
        app.notify('이 탐색의 조건에 고정했습니다.')
      } finally {
        wait(false)
      }
    })
  }

  function vote(choice: PairChoice) {
    if (!current || busy) return
    if (editingIndex !== null) {
      const updated = answerPair(review, choice, note, {
        replaceIndex: editingIndex,
        criterion: activeCriterion || undefined,
      })
      storeReview(updated, '', true)
      return
    }
    const updated = answerPair(review, choice, note, {
      leftId: current[0],
      rightId: current[1],
      criterion: activeCriterion || undefined,
    })
    storeReview(updated)
  }

  const prior = review.answers.at(-1)
  function undo() {
    if (editingIndex !== null) {
      setEditingIndex(null)
      showScore(true)
      type('')
      return
    }
    if (prior) {
      setActiveCriterion(prior.criterion ?? '')
      storeReview({ ...review, answers: review.answers.slice(0, -1) }, prior.note)
    }
  }

  function jumpToPair(pairIdx: number) {
    if (busy || pairIdx < 0 || pairIdx >= review.answers.length) return
    setEditingIndex(pairIdx)
    showScore(false)
    type(review.answers[pairIdx]?.note ?? '')
    setActiveCriterion(review.answers[pairIdx]?.criterion ?? '')
    pick('')
    slide(0)
  }

  const shortcutRef = useRef({ finished, vote, undo, prior, modalOpen: false })
  shortcutRef.current = {
    finished,
    vote,
    undo,
    prior,
    modalOpen: condition !== undefined || reset,
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const ctx = shortcutRef.current
      if (ctx.modalOpen || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (document.querySelector('.modal,[role=menu]')) return
      if (isEditableElement(e.target)) return
      const key = e.key
      if (key === 'z' || key === 'Z') {
        if (ctx.prior) {
          e.preventDefault()
          ctx.undo()
        }
        return
      }
      if (ctx.finished) return
      const insideCard = e.target instanceof HTMLElement && !!e.target.closest('.pair-card')
      if (key === '1' || (key === 'ArrowLeft' && !insideCard)) {
        e.preventDefault()
        ctx.vote('left')
      } else if (key === '2' || (key === 'ArrowRight' && !insideCard)) {
        e.preventDefault()
        ctx.vote('right')
      } else if (key === 'b' || key === 'B') {
        e.preventDefault()
        ctx.vote('both')
      } else if (key === 'n' || key === 'N') {
        e.preventDefault()
        ctx.vote('neither')
      } else if (key === 's' || key === 'S') {
        e.preventDefault()
        ctx.vote('skip')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  function apply(action: 'use' | 'mix' | 'decide') {
    if (!selected.length || busy || !selected.every((id) => entry(id))) return
    wait(true)
    app.safe(async () => {
      try {
        await app.update({ selection: selected })
        close()
        if (action === 'mix') generate({ action: 'mix', parentIds: selected })
        if (action === 'decide' && selected.length === 1) {
          const item = entry(selected[0])
          decide({ c: item.c, a: item.a })
        }
      } finally {
        wait(false)
      }
    })
  }

  function copy() {
    const text = [
      isCrossRoundMode ? '# 회차 간 대표 비교' : '# 둘씩 고르기',
      round.goal,
      ...scores.map(
        (row) =>
          initialLetter(row.id) +
          ' · ' +
          entry(row.id).a.title +
          ' — ' +
          `${row.seen}회 중 ${row.chosen}회 선택 (${row.wins}승 ${row.ties}동시 ${row.losses}패 · 둘 다 아님 ${row.neither} · 보류 ${row.skips})`,
      ),
      ...review.answers.map((answer, i) => {
        const pair = resolvePair(answer, i)
        if (!pair) return ''
        const [a, b] = pair.map(initialLetter)
        return (
          (answer.criterion ? `[${answer.criterion}] ` : '') +
          a +
          ' / ' +
          b +
          ' → ' +
          (answer.choice === 'left' ? a : answer.choice === 'right' ? b : labels[answer.choice]) +
          (answer.note ? ' · ' + answer.note : '')
        )
      }),
    ]
      .filter(Boolean)
      .join('\n\n')
    app.safe(async () => {
      await navigator.clipboard.writeText(text)
      app.notify('비교 기록을 복사했습니다.')
    })
  }

  const singleSelectedInCurrentRound = selected.length === 1 && entry(selected[0])?.roundId === round.id

  const neutralVoteBtn =
    'col-span-2 flex h-9 items-center justify-center gap-1 rounded-[10px] border border-edge bg-panel px-1 text-xs font-semibold whitespace-nowrap text-body transition-colors hover:border-edge-strong hover:bg-surface-hover hover:text-ink min-[781px]:h-[42px] min-[781px]:gap-1.5 min-[781px]:rounded-[11px] min-[781px]:px-3.5 min-[781px]:text-sm [&>svg]:h-[15px] [&>svg]:w-[15px] min-[781px]:[&>svg]:h-[17px] min-[781px]:[&>svg]:w-[17px]'
  const kbdNeutral =
    'hidden min-[781px]:inline-grid place-items-center min-w-[20px] h-[20px] px-1 rounded-xs border border-line bg-soft font-mono text-[11px] leading-none text-muted'
  const kbdOnSolid =
    'hidden min-[781px]:inline-grid place-items-center min-w-[20px] h-[20px] px-1 rounded-xs border border-white/25 bg-white/15 font-mono text-[11px] leading-none text-white/95'

  return (
    <section
      className="pair-picker flex min-h-0 flex-1 animate-[idk-fade_160ms_ease-out] flex-col overflow-auto overscroll-contain bg-backdrop px-3 pt-1 min-[781px]:px-[clamp(14px,2.5vw,50px)] min-[781px]:pt-2"
      aria-label="둘씩 고르기"
    >
      <div className="pair-top flex min-h-9 flex-none flex-wrap items-center justify-between gap-2">
        <div className="pair-progress flex min-w-0 flex-wrap items-center gap-2 text-xs font-bold tabular-nums text-ink min-[781px]:gap-3 min-[781px]:text-[13px]">
          <span aria-live="polite" className="whitespace-nowrap">
            {finished
              ? '비교 결과'
              : editingIndex !== null
                ? `${editingIndex + 1} / ${totalPairs} · 다시 고르기`
                : `${index + 1} / ${totalPairs}`}
          </span>
          <progress
            aria-label="비교 진행"
            value={Math.min(index, totalPairs)}
            max={Math.max(1, totalPairs)}
            className="h-1.5 w-[10vw] overflow-hidden rounded-full border-0 bg-inset accent-solid min-[781px]:w-[clamp(96px,15vw,200px)] [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-solid [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-solid"
          />
          {isAdaptive && (
            <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-link">
              적응형 토너먼트 (약 {totalPairs}회 비교)
            </span>
          )}
          {isCrossRoundMode && (
            <span className="inline-flex items-center gap-1 rounded-full bg-good-bg px-2 py-0.5 text-[11px] font-semibold text-good">
              <Trophy size={11} />
              회차 간 대표
            </span>
          )}
          <span className="hidden items-center gap-1.5 font-medium text-muted min-[781px]:flex">
            <EyeOff size={14} />
            모델 숨김
          </span>
          {hasAnyEvalEvidence && (
            <button
              type="button"
              className={classNames(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors',
                showEvalEvidence
                  ? 'border-accent bg-accent-soft text-link'
                  : 'border-edge bg-panel text-muted hover:text-ink',
              )}
              aria-pressed={showEvalEvidence}
              onClick={() => setShowEvalEvidence((v) => !v)}
            >
              <Eye size={11} />
              {showEvalEvidence ? '검증 근거 숨기기' : '검증 근거 보기'}
            </button>
          )}
        </div>
        <div className="inline shrink-0 gap-1 min-[781px]:gap-2">
          {canStartChampions && !isCrossRoundMode && (
            <button
              type="button"
              className="ghost small max-[420px]:!px-1.5 max-[420px]:!text-xs"
              disabled={busy}
              onClick={onStartChampions}
            >
              <Trophy size={14} />
              <span className="max-[380px]:hidden">회차 간 대표 비교</span>
              <span className="min-[381px]:hidden">대표 비교</span>
            </button>
          )}
          {canSwitchToRound && (
            <button
              type="button"
              className="ghost small max-[420px]:!px-1.5 max-[420px]:!text-xs"
              disabled={busy}
              onClick={onSwitchToRound}
            >
              현재 탐색 비교
            </button>
          )}
          {(prior || editingIndex !== null) && (
            <IconButton disabled={busy} onClick={undo} label="직전 선택 취소">
              <Undo2 size={16} />
            </IconButton>
          )}
          {prior && !finished && (
            <button
              type="button"
              className="ghost small"
              onClick={() => {
                setEditingIndex(null)
                showScore(true)
              }}
            >
              <ListChecks size={16} />
              {editingIndex !== null ? '결과로 돌아가기' : '중간 결과'}
            </button>
          )}
          {finished && (
            <IconButton label="비교 기록 복사" onClick={copy}>
              <Copy size={16} />
            </IconButton>
          )}
          <IconButton label="둘씩 고르기 닫기" onClick={close}>
            <X size={18} />
          </IconButton>
        </div>
      </div>
      {!finished && current ? (
        <>
          <div className="pair-intro flex flex-none flex-wrap items-center justify-between gap-2 pt-1 pb-2 min-[781px]:flex-nowrap min-[781px]:pt-1.5 min-[781px]:pb-3 [@media(max-height:710px)]:pt-0 [@media(max-height:710px)]:pb-1.5">
            <div className="min-w-0">
              <h2 className="text-[17px] leading-snug font-bold tracking-[-0.04em] text-ink [word-break:keep-all] min-[781px]:text-[clamp(19px,1.6vw,26px)]">
                어느 쪽을 더 발전시키고 싶나요?
              </h2>
              <p className="mt-0.5 truncate text-xs text-muted min-[781px]:text-sm [@media(max-height:710px)]:hidden">
                {isCrossRoundMode
                  ? `여러 회차의 대표 후보 ${rows.length}개를 블라인드로 비교합니다.`
                  : round.change || round.goal}
              </p>
            </div>
            {html && (
              <div className="flex w-full flex-none items-center justify-between gap-1 rounded-[10px] border border-line bg-panel px-1.5 py-0.5 min-[781px]:w-auto min-[781px]:justify-start">
                <select
                  className="flat-select flex-1 border-0 bg-transparent py-1 text-xs min-[781px]:w-auto min-[781px]:flex-none sm:text-[13px]"
                  aria-label="두 시안 크기"
                  value={width}
                  onChange={(e) => resize(Number(e.target.value))}
                >
                  <option value={0}>맞춤</option>
                  <option value={1440}>PC</option>
                  <option value={768}>태블릿</option>
                  <option value={390}>모바일</option>
                </select>
                <span className="h-4 w-px bg-line" aria-hidden />
                <select
                  aria-label="두 시안 상태"
                  className="flat-select flex-1 border-0 bg-transparent py-1 text-xs min-[781px]:w-auto min-[781px]:flex-none sm:text-[13px]"
                  value={stage}
                  onChange={(e) => mode(e.target.value)}
                >
                  <option value="default">기본</option>
                  <option value="empty">빈 상태</option>
                  <option value="loading">로딩</option>
                  <option value="error">오류</option>
                  <option value="long">긴 글</option>
                </select>
              </div>
            )}
          </div>
          {compact && (
            <div className="mb-2 flex gap-1.5">
              {current.map((id, i) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={mobileSide === i}
                  className={classNames(
                    'flex h-9 flex-1 items-center justify-center rounded-[10px] bg-inset text-[13px] font-semibold text-body transition-colors hover:bg-surface-hover hover:text-ink',
                    i === 0
                      ? 'aria-pressed:bg-solid aria-pressed:text-white'
                      : 'aria-pressed:bg-mint aria-pressed:text-dark-btn-ink',
                  )}
                  onClick={() => {
                    pick('')
                    slide(i)
                  }}
                >
                  {i + 1}번 보기
                </button>
              ))}
            </div>
          )}
          <div className="flex min-h-0 flex-[1_0_180px] gap-4 min-[781px]:flex-[1_0_235px]">
            {current.map((id, i) => {
              const { c, a } = entry(id)
              return (
                <article
                  key={id}
                  hidden={compact && i !== mobileSide}
                  className={classNames(
                    'pair-card min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-edge bg-panel shadow-card [container-type:inline-size] min-[781px]:rounded-[18px]',
                    compact && i !== mobileSide ? 'hidden' : 'flex',
                  )}
                >
                  <header className="flex items-center gap-2 border-b border-line px-2.5 py-1.5 text-[13px] font-semibold text-ink min-[781px]:px-3.5 min-[781px]:py-2.5 min-[781px]:text-sm [@media(max-height:710px)]:py-1">
                    <b
                      className={classNames(
                        'grid h-[22px] w-[22px] flex-none place-items-center rounded-sm text-xs font-bold min-[781px]:h-[26px] min-[781px]:w-[26px]',
                        i === 0 ? 'bg-accent-soft text-link' : 'bg-good-bg text-good',
                      )}
                    >
                      {i + 1}
                    </b>
                    <span className="truncate">{picking === id ? '고정할 요소를 눌러 주세요' : a.title}</span>
                    {showEvalEvidence &&
                      evalGateByCandidate.get(id) &&
                      (() => {
                        const g = evalGateByCandidate.get(id)!
                        const secFail = (g.securityChecks ?? []).filter((ch) => ch.status === 'failed').length
                        const accPass = (g.acceptanceResults ?? []).filter(
                          (ar) => ar.status === 'passed',
                        ).length
                        const accTotal = (g.acceptanceResults ?? []).length
                        return (
                          <span
                            className={classNames(
                              'rounded-xs px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                              secFail > 0 ? 'bg-error-bg text-error' : 'bg-good-bg text-good',
                            )}
                          >
                            {secFail > 0 ? `보안 ${secFail}건` : '보안 통과'}
                            {accTotal > 0 ? ` · 기준 ${accPass}/${accTotal}` : ''}
                            {g.vitals?.domNodes !== undefined ? ` · DOM ${g.vitals.domNodes}` : ''}
                          </span>
                        )
                      })()}
                    {a.files['index.html'] && (
                      <button
                        type="button"
                        className="ml-auto inline-flex min-h-8 items-center gap-1 rounded-sm px-2 py-1 text-[13px] font-medium whitespace-nowrap text-muted transition-colors hover:bg-accent-soft hover:text-link aria-pressed:bg-accent-soft aria-pressed:text-link"
                        disabled={busy}
                        aria-label={i + 1 + '번 화면 요소 고정'}
                        aria-pressed={picking === id}
                        onClick={() => pick(picking === id ? '' : id)}
                      >
                        {picking === id ? <MousePointer2 size={15} /> : <Pin size={14} />}
                        {picking === id ? '취소' : '요소 고정'}
                      </button>
                    )}
                  </header>
                  {a.files['index.html'] ? (
                    <PreviewFrame
                      html={a.files['index.html']}
                      width={width}
                      state={stage}
                      pick={picking === id}
                      onPick={(element) => {
                        if (picking !== id) return
                        pick('')
                        app.safe(async () => {
                          const pinned = s.pins.some(
                            (v) => v.element?.selector === element.selector && v.value === element.selector,
                          )
                          await app.update((state) =>
                            pin(state, {
                              candidateId: id,
                              element,
                              label: '화면 요소',
                              value: element.selector,
                            }),
                          )
                          app.notify(pinned ? '고정을 해제했습니다.' : '화면 요소를 고정했습니다.')
                        })
                      }}
                    />
                  ) : a.media?.length ? (
                    <Suspense fallback={<Busy />}>
                      <ImageView
                        artifact={a}
                        state={s}
                        pin={(part) =>
                          app.safe(() => app.update((state) => pin(state, { ...part, candidateId: c.id })))
                        }
                      />
                    </Suspense>
                  ) : a.diagram?.code.trim() ? (
                    <Suspense fallback={<Busy />}>
                      <DiagramView
                        artifact={a}
                        state={s}
                        pin={(part) =>
                          app.safe(() => app.update((state) => pin(state, { ...part, candidateId: c.id })))
                        }
                      />
                    </Suspense>
                  ) : a.slides?.length ? (
                    <Suspense fallback={<Busy />}>
                      <SlideView
                        artifact={a}
                        state={s}
                        pin={(part) =>
                          app.safe(() => app.update((state) => pin(state, { ...part, candidateId: c.id })))
                        }
                      />
                    </Suspense>
                  ) : a.app ? (
                    <Suspense fallback={<Busy />}>
                      <AppView
                        artifact={a}
                        state={s}
                        pin={(part) =>
                          app.safe(() => app.update((state) => pin(state, { ...part, candidateId: c.id })))
                        }
                      />
                    </Suspense>
                  ) : (
                    <DocumentView
                      artifact={a}
                      state={s}
                      pin={(part) =>
                        app.safe(() => app.update((state) => pin(state, { ...part, candidateId: c.id })))
                      }
                    />
                  )}
                </article>
              )
            })}
          </div>
          <div className="pair-vote w-full max-w-[780px] flex-none self-center py-2 min-[781px]:py-3.5 [@media(max-height:710px)]:py-1.5">
            {/* Compact optional evaluation criterion selector */}
            <div
              className="mb-2 flex flex-wrap items-center gap-1 text-[11px]"
              role="group"
              aria-label="평가 기준 선택"
            >
              <span className="mr-0.5 inline-flex items-center gap-1 font-semibold text-muted">
                <Tag size={11} />
                기준
              </span>
              <button
                type="button"
                aria-pressed={activeCriterion === ''}
                className={classNames(
                  'min-h-6 rounded-full border px-2.5 py-0.5 font-semibold transition-colors',
                  activeCriterion === ''
                    ? 'border-accent bg-accent-soft text-link'
                    : 'border-edge bg-panel text-muted hover:text-ink',
                )}
                onClick={() => setActiveCriterion('')}
              >
                전체
              </button>
              {availableCriteria.map((crit) => (
                <button
                  key={crit}
                  type="button"
                  aria-pressed={activeCriterion === crit}
                  className={classNames(
                    'min-h-6 rounded-full border px-2.5 py-0.5 font-semibold transition-colors',
                    activeCriterion === crit
                      ? 'border-accent bg-accent-soft text-link'
                      : 'border-edge bg-panel text-muted hover:text-ink',
                  )}
                  onClick={() => setActiveCriterion(activeCriterion === crit ? '' : crit)}
                >
                  {crit}
                </button>
              ))}
              {addingCriterion ? (
                <form
                  className="inline-flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault()
                    addCustomCriterion()
                  }}
                >
                  <input
                    type="text"
                    aria-label="새 평가 기준 이름"
                    autoFocus
                    maxLength={80}
                    placeholder="기준 입력"
                    value={customCriterion}
                    onChange={(e) => setCustomCriterion(e.target.value)}
                    className="h-6 w-24 rounded-xs border border-edge bg-panel px-1.5 text-[11px] text-ink"
                  />
                  <button
                    type="submit"
                    className="rounded-xs bg-solid px-2 py-0.5 text-[11px] font-semibold text-white"
                    disabled={!customCriterion.trim()}
                  >
                    추가
                  </button>
                  <button
                    type="button"
                    className="rounded-xs px-1.5 py-0.5 text-[11px] text-muted hover:text-ink"
                    onClick={() => {
                      setAddingCriterion(false)
                      setCustomCriterion('')
                    }}
                  >
                    취소
                  </button>
                </form>
              ) : (
                (review.criteria?.length ?? 0) < MAX_CRITERIA && (
                  <button
                    type="button"
                    className="inline-flex min-h-6 items-center gap-0.5 rounded-full border border-dashed border-edge px-2.5 py-0.5 font-medium text-muted hover:border-accent hover:text-link"
                    onClick={() => setAddingCriterion(true)}
                  >
                    <Plus size={10} />
                    기준 추가
                  </button>
                )
              )}
            </div>
            <input
              type="text"
              aria-label="이번 비교 메모"
              value={note}
              maxLength={500}
              className="mb-2 h-9 w-full rounded-[11px] border border-edge bg-panel px-3.5 text-base text-ink transition-colors hover:border-edge-strong focus:border-accent focus:ring-3 focus:ring-accent/15 sm:text-sm min-[781px]:mb-2.5 min-[781px]:h-10"
              onChange={(e) => type(e.target.value)}
              placeholder="마음에 들거나 아쉬운 점을 적어 두세요. 선택 사항입니다."
            />
            <div className="grid grid-cols-6 gap-1.5 min-[781px]:flex min-[781px]:items-center min-[781px]:justify-between min-[781px]:gap-2">
              <button
                type="button"
                className="col-span-3 row-start-1 flex h-10 items-center justify-center gap-1.5 rounded-[11px] bg-solid px-3 text-sm font-semibold whitespace-nowrap text-white shadow-xs transition-colors hover:bg-solid-hover min-[781px]:h-[42px] min-[781px]:flex-1"
                disabled={busy}
                onClick={() => vote('left')}
              >
                <ArrowLeft size={17} />
                1번 선택
                <span aria-hidden="true" className={kbdOnSolid}>
                  1
                </span>
              </button>
              <button type="button" className={neutralVoteBtn} disabled={busy} onClick={() => vote('both')}>
                <Heart />둘 다 좋아요
                <span aria-hidden="true" className={kbdNeutral}>
                  B
                </span>
              </button>
              <button
                type="button"
                className={neutralVoteBtn}
                disabled={busy}
                onClick={() => vote('neither')}
              >
                <X />둘 다 아님
                <span aria-hidden="true" className={kbdNeutral}>
                  N
                </span>
              </button>
              <button type="button" className={neutralVoteBtn} disabled={busy} onClick={() => vote('skip')}>
                보류
                <span aria-hidden="true" className={kbdNeutral}>
                  S
                </span>
              </button>
              <button
                type="button"
                className="col-span-3 row-start-1 flex h-10 items-center justify-center gap-1.5 rounded-[11px] bg-mint px-3 text-sm font-semibold whitespace-nowrap text-dark-btn-ink shadow-xs transition-colors hover:bg-mint-hover min-[781px]:h-[42px] min-[781px]:flex-1"
                disabled={busy}
                onClick={() => vote('right')}
              >
                2번 선택
                <span aria-hidden="true" className={kbdOnSolid}>
                  2
                </span>
                <ArrowRight size={17} />
              </button>
            </div>
            <p className="mt-1.5 hidden text-center text-[11px] text-muted min-[781px]:block">
              단축키: <kbd className="font-mono">1</kbd>/<kbd className="font-mono">←</kbd> 1번 ·{' '}
              <kbd className="font-mono">2</kbd>/<kbd className="font-mono">→</kbd> 2번 ·{' '}
              <kbd className="font-mono">B</kbd> 둘 다 · <kbd className="font-mono">N</kbd> 아님 ·{' '}
              <kbd className="font-mono">S</kbd> 보류 · <kbd className="font-mono">Z</kbd> 되돌리기
            </p>
          </div>
        </>
      ) : (
        <div className="flex flex-col items-center pt-2.5 pb-8 min-[781px]:pt-[clamp(5px,4vh,42px)]">
          <div className="w-full max-w-[680px] animate-[idk-slide-up_180ms_ease-out] rounded-[22px] border border-line bg-panel p-[clamp(18px,3vw,36px)] shadow-card">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-[13px] font-semibold text-link">
                <ListChecks size={15} />
                {index} / {totalPairs} 비교 완료
              </span>
              {isAdaptive && (
                <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-[11px] font-semibold text-link">
                  적응형 토너먼트 (약 {totalPairs}회 비교)
                </span>
              )}
            </div>
            <h2 className="text-[clamp(19px,1.6vw,26px)] leading-snug font-bold tracking-[-0.04em] text-ink [word-break:keep-all]">
              {scores[0]?.chosen ? '계속 탐색할 결과를 골라 보세요.' : '마음에 드는 결과가 없었나요?'}
            </h2>
            <p className="mt-1 text-sm text-muted">
              선택한 횟수 / 비교한 횟수입니다. 보류는 빼고 가장 많이 고른 후보에 표시했어요.
            </p>

            {/* Criterion filter tabs when criteria were tagged */}
            {summaryCriteriaTabs.length > 0 && (
              <div
                className="mt-4 flex flex-wrap items-center gap-1.5"
                role="tablist"
                aria-label="기준별 결과 보기"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSummaryFilter === ''}
                  className={classNames(
                    'rounded-full border px-3 py-1 text-xs font-semibold transition-colors',
                    activeSummaryFilter === ''
                      ? 'border-accent bg-accent-soft text-link'
                      : 'border-edge bg-panel text-muted hover:text-ink',
                  )}
                  onClick={() => {
                    setSummaryCriterion('')
                    select(undefined)
                  }}
                >
                  전체
                </button>
                {summaryCriteriaTabs.map((crit) => (
                  <button
                    key={crit}
                    type="button"
                    role="tab"
                    aria-selected={activeSummaryFilter === crit}
                    className={classNames(
                      'rounded-full border px-3 py-1 text-xs font-semibold transition-colors',
                      activeSummaryFilter === crit
                        ? 'border-accent bg-accent-soft text-link'
                        : 'border-edge bg-panel text-muted hover:text-ink',
                    )}
                    onClick={() => {
                      setSummaryCriterion(crit)
                      select(undefined)
                    }}
                  >
                    {crit}
                  </button>
                ))}
              </div>
            )}

            {(s.hypotheses ?? []).some((h) => h.status === 'pending') && (
              <div className="mt-4 grid gap-2">
                {(s.hypotheses ?? [])
                  .filter((h) => h.status === 'pending')
                  .map((h) => (
                    <Suspense key={h.id} fallback={<Busy />}>
                      <HypothesisCard
                        hypothesis={h}
                        onResolve={(hid, status) => {
                          app.safe(async () => {
                            await app.update((prev) => ({
                              ...prev,
                              hypotheses: (prev.hypotheses ?? []).map((item) =>
                                item.id === hid
                                  ? { ...item, status, resolvedAt: new Date().toISOString() }
                                  : item,
                              ),
                              context:
                                status === 'accepted_round'
                                  ? [...prev.context, h.statement].slice(-100)
                                  : prev.context,
                            }))
                            app.notify(
                              status === 'accepted_round'
                                ? '이 회차에만 가설을 반영했습니다.'
                                : status === 'promoted_long_term'
                                  ? '장기 선호로 승격했습니다.'
                                  : '가설을 무시했습니다.',
                            )
                          })
                        }}
                      />
                    </Suspense>
                  ))}
              </div>
            )}

            {/* Calm informational notice on circular preferences (A > B > C > A) */}
            {cycles.length > 0 && (
              <div
                role="note"
                className="mt-4 flex items-start gap-2.5 rounded-md border border-caution/30 bg-caution-bg/70 px-3.5 py-2.5 text-xs leading-relaxed text-ink"
              >
                <AlertCircle size={15} className="mt-0.5 shrink-0 text-caution" />
                <div className="min-w-0 flex-1">
                  <strong className="font-semibold text-caution">
                    순환 선택이 있습니다 ({cycles.length}건)
                  </strong>
                  <p className="mt-0.5 text-body">
                    {cycles
                      .slice(0, 3)
                      .map(
                        ([a, b, c]) =>
                          `${initialLetter(a)} > ${initialLetter(b)} > ${initialLetter(c)} > ${initialLetter(a)}`,
                      )
                      .join(' · ')}
                    {cycles.length > 3 ? ` 외 ${cycles.length - 3}건` : ''}
                  </p>
                  <p className="mt-0.5 text-muted">
                    기준에 따라 선호가 엇갈릴 수 있는 참고 정보입니다. 자동으로 확정하지 않으며, 원하시면 아래
                    비교별 기록에서 다시 고를 수 있습니다.
                  </p>
                </div>
              </div>
            )}

            <div className="my-5 grid gap-2.5">
              {scores.map(({ id, chosen, seen, wins, ties, losses, neither, skips, rating, ciWidth }) => {
                const isSelected = selected.includes(id)
                const item = entry(id)
                if (!item) return null
                const isOpen = expandedPreview === id
                const excerpt = clean(
                  item.a.summary ||
                    item.a.markdown
                      .replace(/[#>*_`]/g, ' ')
                      .replace(/\s+/g, ' ')
                      .trim(),
                  120,
                )
                return (
                  <div
                    key={id}
                    className={classNames(
                      'rounded-[14px] border transition-colors',
                      isSelected
                        ? 'border-accent bg-accent-soft'
                        : 'border-edge bg-panel hover:border-accent',
                    )}
                  >
                    <div className="flex items-stretch gap-1.5 p-2 min-[781px]:p-3">
                      <button
                        type="button"
                        className="pair-rank flex min-w-0 flex-1 items-center gap-2.5 rounded-[10px] p-1 text-left text-sm min-[781px]:gap-3.5 min-[781px]:text-[15px]"
                        aria-pressed={isSelected}
                        onClick={() =>
                          select(isSelected ? selected.filter((v) => v !== id) : [...selected, id])
                        }
                      >
                        <i
                          className={classNames(
                            'grid h-6 min-w-6 flex-none place-items-center rounded-sm px-1 text-xs font-bold not-italic',
                            isSelected ? 'bg-solid text-white' : 'bg-soft text-muted',
                          )}
                        >
                          {isSelected ? <Check size={15} /> : initialLetter(id)}
                        </i>
                        <div className="min-w-0 flex-1 break-words">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="font-semibold text-ink">
                              {initialLetter(id)} · {item.a.title}
                            </strong>
                            {isAdaptive && (
                              <span className="rounded-xs bg-inset px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-muted">
                                평점 {rating.toFixed(1)}
                                {ciWidth !== undefined ? ` ±${(ciWidth / 2).toFixed(1)}` : ''}
                              </span>
                            )}
                          </div>
                          {excerpt && (
                            <p className="mt-0.5 line-clamp-1 text-xs font-normal text-muted">{excerpt}</p>
                          )}
                          <span className="mt-2 block h-[5px] overflow-hidden rounded-full bg-inset">
                            <span
                              className={classNames(
                                'block h-full rounded-full transition-[width] duration-200',
                                isSelected ? 'bg-solid' : 'bg-muted/60',
                              )}
                              style={{
                                width: (isAdaptive ? rating : seen ? (chosen / seen) * 100 : 0) + '%',
                              }}
                            />
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium tabular-nums text-muted">
                            <span className="text-good">{wins}승</span>
                            <span>{ties}동시</span>
                            <span>{losses}패</span>
                            <span>둘 다 아님 {neither}</span>
                            <span>보류 {skips}</span>
                          </span>
                        </div>
                        <small className="shrink-0 font-semibold tabular-nums text-muted">
                          {chosen} / {seen}회
                        </small>
                      </button>
                      <button
                        type="button"
                        className="inline-flex flex-none items-center gap-1 self-center rounded-sm px-2 py-1.5 text-xs font-semibold text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                        aria-expanded={isOpen}
                        aria-label={initialLetter(id) + ' 미리보기 ' + (isOpen ? '접기' : '열기')}
                        onClick={() => setExpandedPreview(isOpen ? null : id)}
                      >
                        <Eye size={14} />
                        <span className="hidden sm:inline">{isOpen ? '접기' : '미리보기'}</span>
                        {isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>
                    </div>
                    {isOpen && (
                      <div className="rounded-b-[13px] border-t border-line/80 bg-panel/90 px-3.5 py-3">
                        {item.a.files['index.html'] ? (
                          <div className="flex h-[220px] flex-col overflow-hidden rounded-md border border-line">
                            <PreviewFrame html={item.a.files['index.html']} width={width} state={stage} />
                          </div>
                        ) : item.a.media?.length ? (
                          <div className="flex h-[240px] flex-col overflow-hidden rounded-md border border-line">
                            <Suspense fallback={<Busy />}>
                              <ImageView
                                artifact={item.a}
                                state={s}
                                pin={(part) =>
                                  app.safe(() =>
                                    app.update((state) => pin(state, { ...part, candidateId: item.c.id })),
                                  )
                                }
                              />
                            </Suspense>
                          </div>
                        ) : item.a.diagram?.code.trim() ? (
                          <div className="flex h-[240px] flex-col overflow-hidden rounded-md border border-line">
                            <Suspense fallback={<Busy />}>
                              <DiagramView
                                artifact={item.a}
                                state={s}
                                pin={(part) =>
                                  app.safe(() =>
                                    app.update((state) => pin(state, { ...part, candidateId: item.c.id })),
                                  )
                                }
                              />
                            </Suspense>
                          </div>
                        ) : item.a.slides?.length ? (
                          <div className="flex h-[260px] flex-col overflow-hidden rounded-md border border-line">
                            <Suspense fallback={<Busy />}>
                              <SlideView
                                artifact={item.a}
                                state={s}
                                pin={(part) =>
                                  app.safe(() =>
                                    app.update((state) => pin(state, { ...part, candidateId: item.c.id })),
                                  )
                                }
                              />
                            </Suspense>
                          </div>
                        ) : item.a.app ? (
                          <div className="flex h-[260px] flex-col overflow-hidden rounded-md border border-line">
                            <Suspense fallback={<Busy />}>
                              <AppView
                                artifact={item.a}
                                state={s}
                                pin={(part) =>
                                  app.safe(() =>
                                    app.update((state) => pin(state, { ...part, candidateId: item.c.id })),
                                  )
                                }
                              />
                            </Suspense>
                          </div>
                        ) : (
                          <div className="paper !m-0 !w-full max-w-none max-h-[220px] overflow-auto rounded-md border border-line bg-soft/60 !p-3.5 !text-[13px] !leading-relaxed [scrollbar-width:thin]">
                            {item.a.summary && <p className="lede !my-0 !mb-2 !text-xs">{item.a.summary}</p>}
                            <Prose text={item.a.markdown.slice(0, 1500)} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {next && (
                <button type="button" className="secondary small" onClick={() => showScore(false)}>
                  <ChevronLeft size={15} />
                  이어서 비교
                </button>
              )}
              <button
                type="button"
                className="secondary small"
                disabled={!selected.length || busy}
                onClick={() => apply('use')}
              >
                <Layers size={15} />
                선택 적용
              </button>
              {!selected.length ? (
                <button type="button" className="primary small" onClick={() => generate({ action: 'other' })}>
                  <Shuffle size={15} />
                  다른 방향 탐색
                </button>
              ) : selected.length === 1 && singleSelectedInCurrentRound ? (
                <button
                  type="button"
                  className="primary small"
                  disabled={busy}
                  onClick={() => apply('decide')}
                >
                  <Check size={15} />
                  확정 검토
                </button>
              ) : selected.length >= 2 ? (
                <button type="button" className="primary small" disabled={busy} onClick={() => apply('mix')}>
                  <Merge size={15} />
                  조합 검토
                </button>
              ) : null}
            </div>
            <details className="pair-records mt-5 mb-2.5 border-y border-line py-3 text-[13px]">
              <summary className="font-semibold text-ink">비교별 선택과 메모</summary>
              {review.answers.map((answer, i) => {
                const pair = resolvePair(answer, i)
                if (!pair) return null
                const [a, b] = pair.map(initialLetter)
                return (
                  <div
                    key={i}
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-1 pt-2.5 sm:grid sm:grid-cols-[minmax(52px,auto)_minmax(68px,auto)_1fr_auto] sm:gap-1.5"
                  >
                    <span className="text-muted">
                      {a} / {b}
                    </span>
                    <strong className="font-semibold text-ink">
                      {answer.choice === 'left' ? a : answer.choice === 'right' ? b : labels[answer.choice]}
                    </strong>
                    <div className="min-w-0">
                      {answer.criterion && (
                        <span className="mb-0.5 mr-1.5 inline-block rounded-xs bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-link">
                          {answer.criterion}
                        </span>
                      )}
                      <p className="break-words text-body">{answer.note || '—'}</p>
                      {answer.note && (
                        <button
                          type="button"
                          className="textlink mt-1 inline-flex items-center gap-1 text-xs"
                          onClick={() => copyAsPin(answer.note)}
                        >
                          <Pin size={12} />
                          조건으로 검토
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      className="ghost small !min-h-7 !px-2 !text-xs text-muted hover:text-ink"
                      disabled={busy}
                      onClick={() => jumpToPair(i)}
                    >
                      <RotateCcw size={12} />
                      다시 고르기
                    </button>
                  </div>
                )
              })}
            </details>
            <button type="button" className="ghost small" onClick={() => resetting(true)}>
              <RefreshCcw size={15} />
              다시 비교
            </button>
          </div>
        </div>
      )}
      {condition !== undefined && (
        <Modal
          title="이번 탐색에 고정할까요?"
          description="확정한 문구만 다음 탐색에서 모델에 전달할 조건에 포함합니다. 원래 메모는 그대로 남습니다."
          close={() => {
            if (!busy) copyAsPin(undefined)
          }}
        >
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault()
              approve()
            }}
          >
            <label className="field">
              고정할 조건
              <textarea
                autoFocus
                rows={4}
                maxLength={3000}
                value={condition}
                onChange={(e) => copyAsPin(e.target.value)}
              />
            </label>
            <div className="row end">
              <button type="button" className="ghost" disabled={busy} onClick={() => copyAsPin(undefined)}>
                취소
              </button>
              <button type="submit" className="primary" disabled={busy || !condition.trim()}>
                조건으로 고정
              </button>
            </div>
          </form>
        </Modal>
      )}
      {reset && (
        <Modal
          title="이 비교를 처음부터 다시 할까요?"
          description="지금까지의 비교 메모와 선택 기록만 지웁니다. 후보와 확정한 결정은 유지됩니다."
          close={() => resetting(false)}
        >
          <div className="row end">
            <button type="button" className="ghost" onClick={() => resetting(false)}>
              취소
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                resetting(false)
                storeReview(newReview(ids, review.criteria ? { criteria: review.criteria } : undefined))
              }}
            >
              다시 비교
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
