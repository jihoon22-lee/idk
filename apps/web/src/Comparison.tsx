import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { createTwoFilesPatch } from 'diff'
import {
  CodeXml,
  Eye,
  FileText,
  Merge,
  ArrowLeftRight,
  Columns2,
  List,
  Highlighter,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { type Artifact, type Candidate, type ReplayStep } from '@idk/contracts'
import { activeRound, contentOf, titleOf, markdownFor, pin } from '@idk/engine'
import { useApp } from './state.tsx'
import { Modal, clean, Busy, failText, classNames } from './common.tsx'
import { isSafeRasterDataImage } from './lib/sanitize.ts'
import { PreviewFrame } from './Preview.tsx'
import DocumentView from './Document.tsx'
import { btn, scrollBehavior, ui } from './ui/primitives.tsx'
import { computeInlineDiffParts, DiffInlineText, parseUnifiedPatchRows } from './ui/CodeDiff.tsx'

const ImageView = lazy(() => import('./formats/ImageView.tsx'))
const ImageWipeCompare = lazy(() =>
  import('./formats/ImageView.tsx').then((m) => ({ default: m.ImageWipeCompare })),
)
const DiagramView = lazy(() => import('./formats/DiagramView.tsx'))
const SlideView = lazy(() => import('./formats/SlideView.tsx'))
const AppView = lazy(() => import('./formats/AppView.tsx'))
const ActionReplayBar = lazy(() => import('./ActionReplayBar.tsx'))
const WebContainerPreview = lazy(() => import('./WebContainerPreview.tsx'))

type Version = { c: Candidate; a: Artifact; label: string; format: string }

const files = (v: Version) => ({ ...v.a.files, '(문서)': markdownFor(v.a) }) as Record<string, string>

function Changes({ left, right }: { left: Version; right: Version }) {
  const [path, pick] = useState('')
  const [split, setSplit] = useState(false)
  const [charHighlight, setCharHighlight] = useState(true)
  const [count, setCount] = useState(400)
  const [activeHunk, setActiveHunk] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)

  const before = files(left),
    after = files(right)
  const names = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).filter(
    (f) => before[f] !== after[f],
  )
  const chosen = names.includes(path) ? path : names[0]
  const prev = before[chosen],
    next = after[chosen]

  const patch = useMemo(() => {
    if (!chosen) return ''
    const cleanData = (text: string) =>
      text.replace(
        /data:image\/[^;]+;base64,[\w+/=]{70,}/g,
        (uri) => '[이미지 데이터 · ' + uri.length + '자]',
      )
    const a = cleanData(prev ?? ''),
      b = cleanData(next ?? '')
    if (a === b) return '표시하지 않는 이미지 데이터가 다릅니다.'
    if (a.length + b.length > 640000) return '큰 파일의 비교는 코드를 내보내서 확인하세요.'
    return (
      createTwoFilesPatch(
        prev === undefined ? '/dev/null' : 'a/' + chosen,
        next === undefined ? '/dev/null' : 'b/' + chosen,
        a,
        b,
        undefined,
        undefined,
        { context: 3, timeout: 350, maxEditLength: 10000 },
      ) ?? '차이가 큽니다. 전체 파일을 코드 편집기에서 확인하세요.'
    )
  }, [chosen, prev, next])

  const parsed = useMemo(() => parseUnifiedPatchRows(patch), [patch])
  const rawLines = useMemo(() => patch.split('\n'), [patch])

  const diffResetKey = `${chosen ?? ''}:${left.c.id}:${right.c.id}`
  useEffect(() => {
    void diffResetKey
    setActiveHunk(0)
    setCount(400)
  }, [diffResetKey])

  function jumpHunk(nextIdx: number) {
    if (!parsed.hunks) return
    const wrapped = ((nextIdx % parsed.hunks) + parsed.hunks) % parsed.hunks
    setActiveHunk(wrapped)
    const rowIdx = parsed.rows.findIndex((r) => r.hunkIndex === wrapped)
    if (rowIdx >= count) setCount(rowIdx + 200)
    requestAnimationFrame(() => {
      const target = scroller.current?.querySelector(`[data-diff-hunk="${wrapped}"]`)
      target?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
    })
  }

  if (!chosen) return <p className={ui.notice}>문서 본문과 파일이 같습니다.</p>

  const visibleRows = parsed.rows.slice(0, count)
  const hasParsed = parsed.rows.length > 0
  const hasMore = (hasParsed ? parsed.rows.length : rawLines.length) > count

  return (
    <div className="flex flex-col min-h-0 flex-1 gap-2">
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <select
          className={ui.select + ' min-w-[160px] flex-1'}
          value={chosen}
          onChange={(e) => pick(e.target.value)}
          aria-label="차이를 확인할 파일"
        >
          {names.map((f) => (
            <option key={f} value={f}>
              {f}　{before[f] === undefined ? '추가' : after[f] === undefined ? '삭제' : '수정'}
            </option>
          ))}
        </select>
        <div className={ui.segTrack} role="group" aria-label="변경 표시 방식">
          <button
            type="button"
            className={ui.segItem + ' !min-h-7 !px-2.5 !text-xs'}
            aria-pressed={!split}
            onClick={() => setSplit(false)}
          >
            <List size={13} />
            줄별
          </button>
          <button
            type="button"
            className={ui.segItem + ' !min-h-7 !px-2.5 !text-xs'}
            aria-pressed={split}
            onClick={() => setSplit(true)}
          >
            <Columns2 size={13} />
            나란히
          </button>
        </div>
        <button
          type="button"
          className={btn(
            'ghost',
            'sm',
            'border border-edge aria-pressed:border-accent-edge aria-pressed:bg-accent-soft aria-pressed:text-link',
          )}
          aria-pressed={charHighlight}
          onClick={() => setCharHighlight((v) => !v)}
          title="수정된 줄의 바뀐 문자를 강조합니다"
        >
          <Highlighter size={13} />
          문자 강조
        </button>
      </div>
      <div className="flex flex-col flex-1 min-h-0 rounded-md border border-line overflow-hidden bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-soft/60 px-3 py-1.5 text-xs shrink-0">
          <div className="flex items-center gap-2">
            <strong className="font-semibold text-ink">{names.length}개 변경</strong>
            {hasParsed && (
              <span className="flex items-center gap-1.5 tabular-nums font-mono text-[11px]">
                <span className="rounded-xs bg-good-bg px-1.5 py-0.5 font-semibold text-good">
                  +{parsed.added}
                </span>
                <span className="rounded-xs bg-error-bg px-1.5 py-0.5 font-semibold text-error">
                  −{parsed.removed}
                </span>
              </span>
            )}
          </div>
          {parsed.hunks > 0 && (
            <div className="flex items-center gap-1">
              <span className="tabular-nums text-muted mr-1">
                변경 구간 {activeHunk + 1} / {parsed.hunks}
              </span>
              <button
                type="button"
                className={ui.iconBtnSm + ' !min-h-6 !min-w-6'}
                aria-label="이전 변경 구간"
                title="이전 변경 구간"
                disabled={parsed.hunks < 2}
                onClick={() => jumpHunk(activeHunk - 1)}
              >
                <ChevronUp size={14} />
              </button>
              <button
                type="button"
                className={ui.iconBtnSm + ' !min-h-6 !min-w-6'}
                aria-label="다음 변경 구간"
                title="다음 변경 구간"
                disabled={parsed.hunks < 2}
                onClick={() => jumpHunk(activeHunk + 1)}
              >
                <ChevronDown size={14} />
              </button>
            </div>
          )}
        </div>
        <div
          ref={scroller}
          className="flex-1 min-h-0 overflow-auto bg-surface font-mono text-[12.5px] leading-[1.7] text-ink [scrollbar-width:thin]"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard-focusable for WCAG 2.1
          tabIndex={0}
          role="region"
          aria-label="코드 변경 내역"
        >
          {hasParsed ? (
            split ? (
              <div>
                {visibleRows.map((r, i) => {
                  if (r.heading !== undefined) {
                    const isCurrent = r.hunkIndex === activeHunk
                    return (
                      <div
                        key={i}
                        data-diff-hunk={r.hunkIndex}
                        className={classNames(
                          'px-3.5 py-0.5 text-xs whitespace-pre-wrap [overflow-wrap:anywhere] border-y border-line/60',
                          isCurrent ? 'bg-accent-soft text-link font-semibold' : 'bg-soft text-muted',
                        )}
                      >
                        {r.heading}
                      </div>
                    )
                  }
                  const inline =
                    charHighlight && !r.same && r.before && r.after
                      ? computeInlineDiffParts(r.before.text, r.after.text)
                      : undefined
                  return (
                    <div className="grid grid-cols-2" key={i}>
                      <div
                        className={classNames(
                          'flex min-w-0',
                          !r.same && r.before && 'bg-error-bg/80 text-error',
                          !r.same && !r.before && 'bg-soft/40',
                        )}
                      >
                        <small className="w-9 shrink-0 pr-2 select-none text-right text-[11px] leading-[21px] text-muted border-r border-line">
                          {r.before?.n}
                        </small>
                        <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                          {r.before ? (
                            <DiffInlineText text={r.before.text} parts={inline?.left} tone="removed" />
                          ) : (
                            ' '
                          )}
                        </pre>
                      </div>
                      <div
                        className={classNames(
                          'flex min-w-0 border-l border-line',
                          !r.same && r.after && 'bg-good-bg/80 text-good',
                          !r.same && !r.after && 'bg-soft/40',
                        )}
                      >
                        <small className="w-9 shrink-0 pr-2 select-none text-right text-[11px] leading-[21px] text-muted border-r border-line">
                          {r.after?.n}
                        </small>
                        <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                          {r.after ? (
                            <DiffInlineText text={r.after.text} parts={inline?.right} tone="added" />
                          ) : (
                            ' '
                          )}
                        </pre>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div>
                {visibleRows.map((r, i) => {
                  if (r.heading !== undefined) {
                    const isCurrent = r.hunkIndex === activeHunk
                    return (
                      <div
                        key={i}
                        data-diff-hunk={r.hunkIndex}
                        className={classNames(
                          'px-3.5 py-0.5 text-xs whitespace-pre-wrap [overflow-wrap:anywhere] border-y border-line/60',
                          isCurrent ? 'bg-accent-soft text-link font-semibold' : 'bg-soft text-muted',
                        )}
                      >
                        {r.heading}
                      </div>
                    )
                  }
                  if (r.same && r.before) {
                    return (
                      <div key={i} className="flex min-w-0">
                        <small className="w-9 shrink-0 pr-1.5 select-none text-right text-[11px] leading-[21px] text-muted border-r border-line">
                          {r.before.n}
                        </small>
                        <small className="w-9 shrink-0 pr-1.5 select-none text-right text-[11px] leading-[21px] text-muted border-r border-line">
                          {r.after?.n}
                        </small>
                        <pre className="m-0 min-w-0 flex-1 px-2.5 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                          {'  ' + r.before.text}
                        </pre>
                      </div>
                    )
                  }
                  const inline =
                    charHighlight && r.before && r.after
                      ? computeInlineDiffParts(r.before.text, r.after.text)
                      : undefined
                  return (
                    <div key={i}>
                      {r.before && (
                        <div className="flex min-w-0 bg-error-bg/80 text-error">
                          <small className="w-9 shrink-0 pr-1.5 select-none text-right text-[11px] leading-[21px] text-muted border-r border-line">
                            {r.before.n}
                          </small>
                          <small className="w-9 shrink-0 pr-1.5 select-none text-right text-[11px] leading-[21px] text-muted border-r border-line" />
                          <pre className="m-0 min-w-0 flex-1 px-2.5 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                            {'− '}
                            <DiffInlineText text={r.before.text} parts={inline?.left} tone="removed" />
                          </pre>
                        </div>
                      )}
                      {r.after && (
                        <div className="flex min-w-0 bg-good-bg/80 text-good">
                          <small className="w-9 shrink-0 pr-1.5 select-none text-right text-[11px] leading-[21px] text-muted border-r border-line" />
                          <small className="w-9 shrink-0 pr-1.5 select-none text-right text-[11px] leading-[21px] text-muted border-r border-line">
                            {r.after.n}
                          </small>
                          <pre className="m-0 min-w-0 flex-1 px-2.5 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                            {'+ '}
                            <DiffInlineText text={r.after.text} parts={inline?.right} tone="added" />
                          </pre>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          ) : (
            rawLines.slice(0, count).map((line, i) => (
              <pre
                key={i}
                className={classNames(
                  'm-0 px-3.5 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]',
                  /^(\+\+\+|---|@@|Index:|===)/.test(line)
                    ? 'bg-soft text-muted'
                    : line.startsWith('+')
                      ? 'bg-good-bg text-good'
                      : line.startsWith('-')
                        ? 'bg-error-bg text-error'
                        : '',
                )}
              >
                {line || ' '}
              </pre>
            ))
          )}
          {hasMore && (
            <button
              type="button"
              className={btn('ghost', 'sm', 'text-link hover:text-link m-2')}
              onClick={() => setCount((n) => n + 400)}
            >
              변경 더 보기
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export default function Comparison({
  base,
  initialOtherId,
  close,
  mix,
}: {
  base: Candidate
  initialOtherId?: string
  close: () => void
  mix: (ids: string[]) => void
}) {
  const app = useApp(),
    s = app.project!.state
  const entries = s.rounds.flatMap((r, i) =>
    r.candidates.flatMap((c, j) => {
      const a = contentOf(c, app.jobs)
      const caption = titleOf(c, app.jobs)
      if (caption === undefined || c.rejected) return []
      return [
        {
          c,
          a,
          label: i + 1 + '차 ' + String.fromCharCode(65 + j) + ' · ' + clean(caption, 45),
          format: r.format,
        },
      ]
    }),
  )
  const [a, left] = useState(base.id)
  const [b, right] = useState(() =>
    [
      ...(initialOtherId ? [initialOtherId] : []),
      ...s.selection,
      ...(activeRound(s)?.parents ?? []),
      ...entries.map((v) => v.c.id),
    ].find((id) => id !== a && entries.some((v) => v.c.id === id)),
  )
  const [view, show] = useState<'results' | 'diff' | 'docs'>('results')
  const [width, setWidth] = useState(0)
  const [stage, setStage] = useState('default')
  const first = entries.find((v) => v.c.id === a)
  const second = entries.find((v) => v.c.id === b)
  const before = first?.a ? { ...first, a: first.a } : undefined
  const after = second?.a ? { ...second, a: second.a } : undefined
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  const firstTicket = first && !first.a ? first.c.ticket : undefined
  const secondTicket = second && !second.a ? second.c.ticket : undefined
  const hydrate = app.hydrate
  useEffect(() => {
    let pending = true
    void attempt
    fail('')
    if (firstTicket || secondTicket) {
      void hydrate([firstTicket, secondTicket]).catch((err) => {
        if (pending) fail(failText(err))
      })
    }
    return () => {
      pending = false
    }
  }, [firstTicket, secondTicket, hydrate, attempt])

  const [syncSlide, setSyncSlide] = useState(0)
  const [wipeOpen, setWipeOpen] = useState(false)
  const [recording, setRecording] = useState(false)
  const [replaySteps, setReplaySteps] = useState<ReplayStep[]>([])
  const [replaySeq, setReplaySeq] = useState(0)
  const [replayResults, setReplayResults] = useState<Array<{ id: string; ok: boolean }>>([])

  const bothSafeImages = useMemo(() => {
    if (!before || !after) return null
    const leftImg = before.a.media?.find((m) => isSafeRasterDataImage(m.src))
    const rightImg = after.a.media?.find((m) => isSafeRasterDataImage(m.src))
    if (!leftImg || !rightImg) return null
    return {
      left: { label: '기준', title: before.a.title, src: leftImg.src },
      right: { label: '비교', title: after.a.title, src: rightImg.src },
    }
  }, [before, after])

  const maxSlides = useMemo(() => {
    if (!before || !after) return 0
    if (!before.a.slides?.length || !after.a.slides?.length) return 0
    return Math.max(before.a.slides.length, after.a.slides.length)
  }, [before, after])

  const render = (v: Version, side: string) => {
    const html = v.format !== 'image' ? v.a.files['index.html'] : undefined
    const hasPkgJson = !html && Boolean(v.a.files['package.json'])
    const hasMedia = Boolean(v.a.media?.length) && (v.format === 'image' || !html)
    const hasDiagram = !html && !hasMedia && Boolean(v.a.diagram?.code.trim())
    const hasSlides = !html && !hasMedia && !hasDiagram && Boolean(v.a.slides?.length)
    const hasApp = !html && !hasMedia && !hasDiagram && !hasSlides && Boolean(v.a.app)
    const onPin = (p: Omit<import('@idk/contracts').Constraint, 'id'>) =>
      app.safe(() => app.update((state) => pin(state, { ...p, candidateId: v.c.id })))
    const isLeft = side === '기준'

    return (
      <section
        key={v.c.id}
        className="version-artifact @container flex flex-col min-w-0 min-h-0 border border-line bg-panel rounded-lg overflow-hidden max-[680px]:flex-[0_0_97%] max-[680px]:snap-center"
        aria-label={side}
      >
        <strong className="flex-none truncate text-[13px] font-semibold text-ink px-3.5 py-2.5 border-b border-line bg-soft/60">
          {v.label}
        </strong>
        {view === 'results' && html ? (
          <PreviewFrame
            html={html}
            width={width}
            state={stage}
            recording={isLeft && recording}
            replaySteps={isLeft ? undefined : replaySteps}
            replaySeq={isLeft ? 0 : replaySeq}
            onReplayStep={
              isLeft
                ? (step) => setReplaySteps((prev) => (prev.length >= 100 ? prev : [...prev, step]))
                : undefined
            }
            onReplayResult={isLeft ? undefined : setReplayResults}
          />
        ) : view === 'results' && hasPkgJson ? (
          <div className="flex flex-1 min-h-0 flex-col gap-3 overflow-auto p-3">
            <Suspense fallback={<Busy />}>
              <WebContainerPreview files={v.a.files} />
            </Suspense>
            <DocumentView artifact={v.a} state={s} pin={onPin} />
          </div>
        ) : view === 'results' && hasMedia ? (
          <Suspense fallback={<Busy />}>
            <ImageView artifact={v.a} state={s} pin={onPin} />
          </Suspense>
        ) : view === 'results' && hasDiagram ? (
          <Suspense fallback={<Busy />}>
            <DiagramView artifact={v.a} state={s} pin={onPin} />
          </Suspense>
        ) : view === 'results' && hasSlides ? (
          <Suspense fallback={<Busy />}>
            <SlideView
              artifact={v.a}
              state={s}
              pin={onPin}
              slideIndex={maxSlides > 0 ? Math.min(syncSlide, (v.a.slides?.length ?? 1) - 1) : undefined}
              onSlideIndex={maxSlides > 0 ? setSyncSlide : undefined}
            />
          </Suspense>
        ) : view === 'results' && hasApp ? (
          <Suspense fallback={<Busy />}>
            <AppView artifact={v.a} state={s} pin={onPin} />
          </Suspense>
        ) : (
          <DocumentView artifact={v.a} state={s} pin={onPin} />
        )}
      </section>
    )
  }
  return (
    <Modal wide title="버전 비교" close={close}>
      <div className="compare-revisions flex flex-col gap-3 h-[min(72dvh,820px)] min-h-[360px]">
        {before && after ? (
          <>
            <div className="flex items-center gap-1.5 min-w-0">
              <select
                aria-label="기준 결과"
                className={ui.select + ' flex-1 min-w-0 truncate'}
                value={a}
                onChange={(e) => left(e.target.value)}
              >
                {entries.map((v) => (
                  <option key={v.c.id} value={v.c.id} disabled={v.c.id === b}>
                    {v.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={ui.iconBtnSm}
                aria-label="비교 순서 바꾸기"
                title="비교 순서 바꾸기"
                onClick={() => {
                  left(after.c.id)
                  right(before.c.id)
                }}
              >
                <ArrowLeftRight size={16} />
              </button>
              <select
                aria-label="비교할 결과"
                className={ui.select + ' flex-1 min-w-0 truncate'}
                value={b}
                onChange={(e) => right(e.target.value)}
              >
                {entries.map((v) => (
                  <option key={v.c.id} value={v.c.id} disabled={v.c.id === a}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between flex-wrap gap-2 max-[680px]:gap-1.5">
              <div className={ui.segTrack}>
                <button
                  type="button"
                  className={ui.segItem + ' max-[680px]:text-xs max-[680px]:px-2'}
                  aria-pressed={view === 'results'}
                  onClick={() => show('results')}
                >
                  <Eye size={14} />
                  결과
                </button>
                <button
                  type="button"
                  className={ui.segItem + ' max-[680px]:text-xs max-[680px]:px-2'}
                  aria-pressed={view === 'docs'}
                  onClick={() => show('docs')}
                >
                  <FileText size={14} />
                  문서
                </button>
                <button
                  type="button"
                  className={ui.segItem + ' max-[680px]:text-xs max-[680px]:px-2'}
                  aria-pressed={view === 'diff'}
                  onClick={() => show('diff')}
                >
                  <CodeXml size={14} />
                  차이
                </button>
              </div>
              {view === 'results' && before.a.files['index.html'] && after.a.files['index.html'] && (
                <div className="flex items-center gap-2 max-[680px]:order-3 max-[680px]:w-full">
                  <select
                    className={ui.select + ' flex-1 sm:flex-none'}
                    value={width}
                    aria-label="공통 화면 크기"
                    onChange={(e) => setWidth(Number(e.target.value))}
                  >
                    <option value={0}>맞춤</option>
                    <option value={1440}>데스크톱</option>
                    <option value={768}>태블릿</option>
                    <option value={390}>모바일</option>
                  </select>
                  <select
                    className={ui.select + ' flex-1 sm:flex-none'}
                    value={stage}
                    aria-label="공통 상태"
                    onChange={(e) => setStage(e.target.value)}
                  >
                    <option value="default">기본</option>
                    <option value="loading">로딩</option>
                    <option value="empty">빈 상태</option>
                    <option value="error">오류</option>
                    <option value="long">긴 글</option>
                  </select>
                </div>
              )}
              {view === 'results' && bothSafeImages && (
                <button
                  type="button"
                  className={btn('secondary', 'sm', 'text-link border-accent-edge/70 hover:bg-accent-soft')}
                  onClick={() => setWipeOpen(true)}
                >
                  <Columns2 size={14} />
                  와이프 비교
                </button>
              )}
              {view === 'results' && maxSlides > 0 && (
                <div className="flex items-center gap-1 rounded-sm border border-line bg-soft px-2 py-1 text-xs">
                  <button
                    type="button"
                    className={btn('ghost', 'sm', 'min-h-6 px-1.5 text-xs')}
                    aria-label="비교 이전 슬라이드"
                    disabled={syncSlide <= 0}
                    onClick={() => setSyncSlide((n) => Math.max(0, n - 1))}
                  >
                    <ChevronLeft size={13} />
                  </button>
                  <span className="tabular-nums font-semibold text-body">
                    {syncSlide + 1} / {maxSlides}
                  </span>
                  <button
                    type="button"
                    className={btn('ghost', 'sm', 'min-h-6 px-1.5 text-xs')}
                    aria-label="비교 다음 슬라이드"
                    disabled={syncSlide >= maxSlides - 1}
                    onClick={() => setSyncSlide((n) => Math.min(maxSlides - 1, n + 1))}
                  >
                    <ChevronRight size={13} />
                  </button>
                </div>
              )}
              <button
                type="button"
                className={btn('primary', 'sm', 'primary max-[680px]:text-xs')}
                onClick={() => {
                  close()
                  mix([before.c.id, after.c.id])
                }}
              >
                <Merge size={14} />두 결과 조합
              </button>
            </div>
            {view === 'results' && before.a.files['index.html'] && after.a.files['index.html'] && (
              <Suspense fallback={null}>
                <ActionReplayBar
                  recording={recording}
                  steps={replaySteps}
                  results={replayResults}
                  onToggleRecord={() => {
                    setRecording((on) => {
                      if (!on) {
                        setReplaySteps([])
                        setReplayResults([])
                      }
                      return !on
                    })
                  }}
                  onReplay={() => {
                    setReplayResults([])
                    setReplaySeq((n) => n + 1)
                  }}
                  onClear={() => {
                    setRecording(false)
                    setReplaySteps([])
                    setReplayResults([])
                  }}
                />
              </Suspense>
            )}
            {view === 'diff' ? (
              <Changes left={before} right={after} />
            ) : (
              <div className="grid grid-cols-2 gap-3 min-h-0 flex-1 max-[680px]:flex max-[680px]:overflow-x-auto max-[680px]:snap-x max-[680px]:snap-mandatory">
                {render(before, '기준')}
                {render(after, '비교')}
              </div>
            )}
          </>
        ) : first && second ? (
          error ? (
            <div className={ui.noticeError} role="alert">
              <span className="flex-1">{error}</span>
              <button
                type="button"
                className="text-xs font-semibold underline shrink-0"
                onClick={() => retry((v) => v + 1)}
              >
                다시 불러오기
              </button>
            </div>
          ) : (
            <Busy />
          )
        ) : (
          <div className={ui.notice}>
            비교할 수 있는 다른 후보가 없습니다. 현재 결과를 분기하거나 새 버전을 저장해 보세요.
          </div>
        )}
      </div>
      {wipeOpen && bothSafeImages && (
        <Suspense fallback={<Busy />}>
          <ImageWipeCompare
            left={bothSafeImages.left}
            right={bothSafeImages.right}
            close={() => setWipeOpen(false)}
          />
        </Suspense>
      )}
    </Modal>
  )
}
