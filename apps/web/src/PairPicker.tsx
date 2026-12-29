import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Heart,
  ListChecks,
  Merge,
  Pin,
  MousePointer2,
  RefreshCcw,
  RotateCcw,
  Shuffle,
  Undo2,
  X,
  Copy,
  Layers,
  ChevronLeft,
} from 'lucide-react'
import {
  answerPair,
  contentOf,
  newReview,
  pairOrder,
  pin,
  recordReview,
  reviewScores,
  stillCurrent,
} from '@idk/engine'
import type { Artifact, Candidate, PairChoice, PairReview, Round } from '@idk/contracts'
import { useApp } from './state.tsx'
import { Modal, Empty, IconButton, useNarrow, classNames, clean } from './common.tsx'
import { askConfirm } from './ConfirmDialog.tsx'
import DocumentView, { Prose } from './Document.tsx'
import { PreviewFrame } from './Preview.tsx'
import type { Request } from './Composer.tsx'

type Entry = { c: Candidate; a: Artifact }
type Props = { round: Round; close: () => void; generate: (v: Request) => void; decide: (v: Entry) => void }

export default function PairPicker(props: Props) {
  const app = useApp()
  const rows = props.round.candidates.flatMap((c) => {
    const a = contentOf(c, app.jobs)
    return !c.rejected && a ? [{ a, c }] : []
  })
  const prior = props.round.pairReview
  // A delayed third model must not reshuffle two results while someone is reading them.
  const [initialIds, replace] = useState(() => rows.map((v) => v.c.id))
  const ids = Array.isArray(prior?.ids) ? prior.ids : initialIds
  const retained = rows.filter((row) => ids.includes(row.c.id))
  const visible = retained.length === ids.length && ids.length >= 2 ? retained : rows
  if (rows.length < 2)
    return (
      <Empty
        title="두 개 이상의 결과가 필요합니다."
        description="생성이 끝난 후보 또는 직접 작성한 시안을 비교할 수 있습니다."
      >
        <button type="button" className="secondary" onClick={props.close}>
          비교로 돌아가기
        </button>
      </Empty>
    )
  return (
    <>
      {visible.length < rows.length && (
        <div
          className="flex flex-wrap items-center justify-center gap-3 bg-accent-soft px-3 py-1.5 text-[13px] text-ink"
          role="status"
        >
          새로 준비된 후보가 있습니다.
          <button
            type="button"
            className="textlink"
            onClick={() =>
              void (async () => {
                if (
                  prior?.answers.length &&
                  !(await askConfirm({
                    title: '새 후보 포함해 다시 비교',
                    message: '이 비교의 메모와 선택을 지우고 새 후보를 포함해 처음부터 비교할까요?',
                    confirmLabel: '다시 비교',
                    danger: true,
                  }))
                )
                  return
                const all = rows.map((e) => e.c.id)
                app.safe(async () => {
                  await app.update((s) => recordReview(s, props.round, newReview(all)))
                  replace(all)
                })
              })()
            }
          >
            전체 {rows.length}개로 다시 비교
          </button>
        </div>
      )}
      <PickSession key={visible.map((e) => e.c.id).join(',')} {...props} rows={visible} />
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

function PickSession({ round, close, generate, decide, rows }: Props & { rows: Entry[] }) {
  const app = useApp()
  const s = app.project!.state
  const ids = rows.map((v) => v.c.id)
  const [initial] = useState(() => newReview(ids))
  const [optimistic, setOptimistic] = useState<PairReview | null>(null)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [note, type] = useState('')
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
  const [busy, wait] = useState(false)
  const saveSeq = useRef(0)

  const persisted = round.pairReview && stillCurrent(round.pairReview, ids) ? round.pairReview : initial
  const review = optimistic ?? persisted
  const pairs = useMemo(() => pairOrder(review.ids), [review.ids])
  const index = review.answers.length
  const activeIndex = editingIndex !== null ? editingIndex : index
  const current = pairs[activeIndex]
  const finished = editingIndex === null && (!current || reviewing)
  const scores = useMemo(() => reviewScores(review), [review])
  const recordStats = useMemo(() => {
    const map = new Map(review.ids.map((id) => [id, { wins: 0, ties: 0, losses: 0 }]))
    review.answers.forEach(({ choice }, i) => {
      const pair = pairs[i]
      if (!pair || choice === 'skip') return
      const [leftId, rightId] = pair
      const l = map.get(leftId)!
      const r = map.get(rightId)!
      if (choice === 'left') {
        l.wins++
        r.losses++
      } else if (choice === 'right') {
        r.wins++
        l.losses++
      } else if (choice === 'both') {
        l.ties++
        r.ties++
      } else if (choice === 'neither') {
        l.losses++
        r.losses++
      }
    })
    return map
  }, [review, pairs])

  const selected = picked ?? scores.filter((x) => x.leading).map((x) => x.id)
  const entry = (id: string) => rows.find((v) => v.c.id === id)!
  const initialLetter = (id: string) =>
    String.fromCharCode(65 + round.candidates.findIndex((c) => c.id === id))
  const html = !!current?.some((id) => entry(id).a.files['index.html'])

  function storeReview(next: PairReview, nextNote = '', returnToSummary = false) {
    const seq = ++saveSeq.current
    // Optimistically advance immediately without flicker or button disable lag.
    setOptimistic(next)
    type(nextNote)
    select(undefined)
    setEditingIndex(null)
    showScore(returnToSummary)
    pick('')
    slide(0)
    void app
      .update((state) => recordReview(state, round, next))
      .then(() => {
        if (saveSeq.current === seq) setOptimistic(null)
      })
      .catch((e) => {
        if (saveSeq.current === seq) setOptimistic(null)
        app.problem(e)
      })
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
      const updatedAnswers = review.answers.map((ans, idx) =>
        idx === editingIndex ? { choice, note: note.trim().slice(0, 500) } : ans,
      )
      storeReview({ ...review, answers: updatedAnswers }, '', true)
      return
    }
    storeReview(answerPair(review, choice, note))
  }

  const prior = review.answers.at(-1)
  function undo() {
    if (editingIndex !== null) {
      setEditingIndex(null)
      showScore(true)
      type('')
      return
    }
    if (prior) storeReview({ ...review, answers: review.answers.slice(0, -1) }, prior.note)
  }

  function jumpToPair(pairIdx: number) {
    if (busy || pairIdx < 0 || pairIdx >= review.answers.length) return
    setEditingIndex(pairIdx)
    showScore(false)
    type(review.answers[pairIdx]?.note ?? '')
    pick('')
    slide(0)
  }

  // Keep latest handlers in a ref for smooth keyboard shortcuts without stale closures.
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
      if (key === '1' || key === 'ArrowLeft') {
        e.preventDefault()
        ctx.vote('left')
      } else if (key === '2' || key === 'ArrowRight') {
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

  function apply(next: 'use' | 'mix' | 'decide') {
    if (!selected.length || busy || !selected.every((id) => entry(id))) return
    wait(true)
    app.safe(async () => {
      try {
        await app.update({ selection: selected })
        close()
        if (next === 'mix') generate({ action: 'mix', parentIds: selected })
        if (next === 'decide' && selected.length === 1) decide(entry(selected[0]))
      } finally {
        wait(false)
      }
    })
  }

  function copy() {
    const text = [
      '# 둘씩 고르기',
      round.goal,
      ...scores.map(
        (row) =>
          initialLetter(row.id) +
          ' · ' +
          entry(row.id).a.title +
          ' — ' +
          row.seen +
          '회 중 ' +
          row.chosen +
          '회 선택',
      ),
      ...review.answers.map((answer, i) => {
        const [a, b] = pairs[i].map(initialLetter)
        return (
          a +
          ' / ' +
          b +
          ' → ' +
          (answer.choice === 'left' ? a : answer.choice === 'right' ? b : labels[answer.choice]) +
          (answer.note ? ' · ' + answer.note : '')
        )
      }),
    ].join('\n\n')
    app.safe(async () => {
      await navigator.clipboard.writeText(text)
      app.notify('비교 기록을 복사했습니다.')
    })
  }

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
      <div className="pair-top flex min-h-9 flex-none items-center justify-between gap-2">
        <div className="pair-progress flex items-center gap-2 text-xs font-bold tabular-nums text-ink min-[781px]:gap-3.5 min-[781px]:text-[13px]">
          <span aria-live="polite">
            {finished
              ? '비교 결과'
              : editingIndex !== null
                ? `${editingIndex + 1} / ${pairs.length} · 다시 고르기`
                : `${index + 1} / ${pairs.length}`}
          </span>
          <progress
            aria-label="비교 진행"
            value={index}
            max={pairs.length}
            className="h-1.5 w-[10vw] overflow-hidden rounded-full border-0 bg-inset accent-solid min-[781px]:w-[clamp(96px,15vw,200px)] [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-solid [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-solid"
          />
          <span className="hidden items-center gap-1.5 font-medium text-muted min-[781px]:flex">
            <EyeOff size={14} />
            모델 숨김
          </span>
        </div>
        <div className="inline gap-1 min-[781px]:gap-2">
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
      {!finished ? (
        <>
          <div className="pair-intro flex flex-none flex-wrap items-center justify-between gap-2 pt-1 pb-2.5 min-[781px]:flex-nowrap min-[781px]:pt-1.5 min-[781px]:pb-4 [@media(max-height:710px)]:pt-0 [@media(max-height:710px)]:pb-1.5">
            <div className="min-w-0">
              <h2 className="text-[17px] leading-snug font-bold tracking-[-0.04em] text-ink [word-break:keep-all] min-[781px]:text-[clamp(19px,1.6vw,26px)]">
                어느 쪽을 더 발전시키고 싶나요?
              </h2>
              <p className="mt-0.5 truncate text-xs text-muted min-[781px]:text-sm [@media(max-height:710px)]:hidden">
                {round.change || round.goal}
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
          <div className="pair-vote w-full max-w-[780px] flex-none self-center py-2.5 min-[781px]:py-4 [@media(max-height:710px)]:py-1.5">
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
                <kbd aria-hidden="true" className={kbdOnSolid}>
                  1
                </kbd>
              </button>
              <button type="button" className={neutralVoteBtn} disabled={busy} onClick={() => vote('both')}>
                <Heart />둘 다 좋아요
                <kbd aria-hidden="true" className={kbdNeutral}>
                  B
                </kbd>
              </button>
              <button
                type="button"
                className={neutralVoteBtn}
                disabled={busy}
                onClick={() => vote('neither')}
              >
                <X />둘 다 아님
                <kbd aria-hidden="true" className={kbdNeutral}>
                  N
                </kbd>
              </button>
              <button type="button" className={neutralVoteBtn} disabled={busy} onClick={() => vote('skip')}>
                보류
                <kbd aria-hidden="true" className={kbdNeutral}>
                  S
                </kbd>
              </button>
              <button
                type="button"
                className="col-span-3 row-start-1 flex h-10 items-center justify-center gap-1.5 rounded-[11px] bg-mint px-3 text-sm font-semibold whitespace-nowrap text-dark-btn-ink shadow-xs transition-colors hover:bg-mint-hover min-[781px]:h-[42px] min-[781px]:flex-1"
                disabled={busy}
                onClick={() => vote('right')}
              >
                2번 선택
                <kbd aria-hidden="true" className={kbdOnSolid}>
                  2
                </kbd>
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
            <span className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-link">
              <ListChecks size={15} />
              {index} / {pairs.length} 비교 완료
            </span>
            <h2 className="text-[clamp(19px,1.6vw,26px)] leading-snug font-bold tracking-[-0.04em] text-ink [word-break:keep-all]">
              {scores[0].chosen ? '계속 탐색할 결과를 골라 보세요.' : '마음에 드는 결과가 없었나요?'}
            </h2>
            <p className="mt-1 text-sm text-muted">
              선택한 횟수 / 비교한 횟수입니다. 보류는 빼고 가장 많이 고른 후보에 표시했어요.
            </p>
            <div className="my-5 grid gap-2.5">
              {scores.map(({ id, chosen, seen }) => {
                const isSelected = selected.includes(id)
                const item = entry(id)
                const stats = recordStats.get(id) ?? { wins: 0, ties: 0, losses: 0 }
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
                            'grid h-6 w-6 flex-none place-items-center rounded-sm text-xs font-bold not-italic',
                            isSelected ? 'bg-solid text-white' : 'bg-soft text-muted',
                          )}
                        >
                          {isSelected ? <Check size={15} /> : initialLetter(id)}
                        </i>
                        <div className="min-w-0 flex-1 break-words">
                          <strong className="font-semibold text-ink">
                            {initialLetter(id)} · {item.a.title}
                          </strong>
                          {excerpt && (
                            <p className="mt-0.5 line-clamp-1 text-xs font-normal text-muted">{excerpt}</p>
                          )}
                          <span className="mt-2 block h-[5px] overflow-hidden rounded-full bg-inset">
                            <span
                              className={classNames(
                                'block h-full rounded-full transition-[width] duration-200',
                                isSelected ? 'bg-solid' : 'bg-muted/60',
                              )}
                              style={{ width: (seen ? (chosen / seen) * 100 : 0) + '%' }}
                            />
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-medium tabular-nums text-muted">
                            <span className="text-good">{stats.wins}승</span>
                            <span>{stats.ties}무</span>
                            <span>{stats.losses}패</span>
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
                      <div className="border-t border-line/80 bg-panel/90 px-3.5 py-3 rounded-b-[13px]">
                        {item.a.files['index.html'] ? (
                          <div className="flex h-[220px] flex-col overflow-hidden rounded-md border border-line">
                            <PreviewFrame html={item.a.files['index.html']} width={width} state={stage} />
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
              {current && (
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
              ) : selected.length === 1 ? (
                <button
                  type="button"
                  className="primary small"
                  disabled={busy}
                  onClick={() => apply('decide')}
                >
                  <Check size={15} />
                  확정 검토
                </button>
              ) : (
                <button type="button" className="primary small" disabled={busy} onClick={() => apply('mix')}>
                  <Merge size={15} />
                  조합 검토
                </button>
              )}
            </div>
            <details className="pair-records mt-5 mb-2.5 border-y border-line py-3 text-[13px]">
              <summary className="font-semibold text-ink">비교별 선택과 메모</summary>
              {review.answers.map((answer, i) => {
                const [a, b] = pairs[i].map(initialLetter)
                return (
                  <div key={i} className="grid grid-cols-[52px_72px_1fr_auto] items-baseline gap-1.5 pt-2.5">
                    <span className="text-muted">
                      {a} / {b}
                    </span>
                    <strong className="font-semibold text-ink">
                      {answer.choice === 'left' ? a : answer.choice === 'right' ? b : labels[answer.choice]}
                    </strong>
                    <div className="min-w-0">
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
              <button className="primary" disabled={busy || !condition.trim()}>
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
                storeReview(newReview(ids))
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
