import { useMemo, useRef, useState, type ReactNode } from 'react'
import DOMPurify from 'dompurify'
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  FileCheck2,
  GripVertical,
  Presentation,
  Plus,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react'
import type { Artifact, SlideItem, SlideLayout } from '@idk/contracts'
import { composeSlides, type SlidePiece } from '@idk/engine/composition'
import { Modal, IconButton, useLeaveWarning, useNarrow, clean, failText, classNames } from '../common.tsx'
import { askConfirm } from '../ConfirmDialog.tsx'
import { Prose } from '../Document.tsx'
import { useApp } from '../state.tsx'
import { ui } from '../ui/primitives.tsx'

export type SlideMixerCandidate = {
  id: string
  label: string
  roundLabel?: string
  artifact: Artifact
}

type Props = {
  candidates: SlideMixerCandidate[]
  roundId: string
  headerExtra?: ReactNode
  close: () => void
  review: () => void
}

type DeckEntry = {
  key: string
  candidateId: string
  candidateLabel: string
  roundLabel?: string
  slide: SlideItem
}

const layoutLabels: Record<SlideLayout, string> = {
  cover: '표지',
  content: '본문',
  'two-column': '2단 구성',
  quote: '인용',
  metric: '지표',
  image: '이미지',
}

function isSafeVisualUrl(src: string): boolean {
  return /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,/i.test(src.trim())
}

function SlideStagePreview({ slide }: { slide: SlideItem }) {
  const layout = slide.layout ?? 'content'
  const safeSvgDataUrl = useMemo(() => {
    if (!slide.visual?.trim().startsWith('<svg')) return undefined
    const sanitized = DOMPurify.sanitize(slide.visual, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed'],
      FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'href', 'xlink:href'],
    }).trim()
    if (!sanitized.startsWith('<svg')) return undefined
    const openEnd = sanitized.indexOf('>')
    const withXmlns =
      openEnd !== -1 && /\bxmlns=/.test(sanitized.slice(0, openEnd + 1))
        ? sanitized
        : sanitized.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withXmlns)}`
  }, [slide.visual])
  const safeImg = slide.visual && isSafeVisualUrl(slide.visual) ? slide.visual : undefined
  const visualSrc = safeImg ?? safeSvgDataUrl

  const twoColumns = useMemo(() => {
    if (layout !== 'two-column') return null
    const parts = slide.body.split(/\n---+\n/)
    if (parts.length >= 2) return [parts[0], parts.slice(1).join('\n\n')] as const
    const paras = slide.body.split(/\n\n+/).filter(Boolean)
    const mid = Math.ceil(paras.length / 2)
    return [paras.slice(0, mid).join('\n\n'), paras.slice(mid).join('\n\n')] as const
  }, [layout, slide.body])

  return (
    <div className="flex flex-col gap-3">
      <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-edge bg-surface shadow-card">
        <div
          className={classNames(
            'flex h-full w-full flex-col overflow-auto p-6 [scrollbar-width:thin]',
            layout === 'cover' && 'items-center justify-center bg-accent-soft/45 text-center',
            layout === 'quote' && 'items-center justify-center bg-soft text-center',
          )}
        >
          <span className="mb-2 inline-flex self-start rounded-full bg-inset px-2 py-0.5 text-[10px] font-semibold text-muted">
            {layoutLabels[layout]}
          </span>
          {layout === 'cover' ? (
            <div className="my-auto max-w-[85%] space-y-3">
              <h3 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">{slide.title}</h3>
              {slide.body && (
                <div className="text-sm text-body">
                  <Prose text={slide.body} />
                </div>
              )}
            </div>
          ) : layout === 'quote' ? (
            <div className="my-auto max-w-[85%] space-y-3">
              <blockquote className="border-l-4 border-accent pl-4 text-left text-base font-semibold italic text-ink sm:text-lg">
                <Prose text={slide.body || slide.title} />
              </blockquote>
              {slide.body && <p className="text-right text-xs font-semibold text-muted">— {slide.title}</p>}
            </div>
          ) : layout === 'two-column' && twoColumns ? (
            <>
              <h3 className="mb-3 text-base font-bold text-ink sm:text-lg">{slide.title}</h3>
              <div className="grid flex-1 grid-cols-1 gap-4 text-xs leading-relaxed text-body sm:grid-cols-2 sm:text-[13px]">
                <div className="rounded-md border border-line bg-soft/60 p-3">
                  <Prose text={twoColumns[0]} />
                </div>
                <div className="rounded-md border border-line bg-soft/60 p-3">
                  <Prose text={twoColumns[1]} />
                </div>
              </div>
            </>
          ) : layout === 'image' && visualSrc ? (
            <>
              <h3 className="mb-3 text-base font-bold text-ink sm:text-lg">{slide.title}</h3>
              <div className="grid flex-1 grid-cols-1 items-center gap-4 sm:grid-cols-2">
                <div className="text-xs leading-relaxed text-body sm:text-[13px]">
                  <Prose text={slide.body} />
                </div>
                <div className="flex max-h-full items-center justify-center overflow-hidden rounded-md border border-line bg-soft p-2">
                  <img
                    src={visualSrc}
                    alt={slide.title}
                    className="max-h-40 max-w-full rounded-xs object-contain"
                  />
                </div>
              </div>
            </>
          ) : (
            <>
              <h3 className="mb-2.5 text-base font-bold tracking-tight text-ink sm:text-lg">{slide.title}</h3>
              <div
                className={classNames(
                  'paper !m-0 !w-full max-w-none flex-1 !p-0 !text-xs !leading-relaxed sm:!text-[13px]',
                  layout === 'metric' && '[&_strong]:text-link',
                )}
              >
                <Prose text={slide.body} />
              </div>
            </>
          )}
        </div>
      </div>
      {slide.notes && (
        <div className="rounded-md border border-line bg-soft px-3 py-2 text-xs text-body">
          <strong className="mb-0.5 block text-[11px] font-semibold text-muted">발표자 노트</strong>
          <p className="whitespace-pre-wrap">{slide.notes}</p>
        </div>
      )}
    </div>
  )
}

export default function SlideMixer({ candidates, roundId, headerExtra, close, review }: Props) {
  const app = useApp()
  const slideCandidates = useMemo(
    () => candidates.filter((c) => (c.artifact.slides?.length ?? 0) > 0),
    [candidates],
  )
  const originalTitle = clean(app.project!.title, 100) + ' · 슬라이드 조합'
  const [title, setTitle] = useState(originalTitle)
  const [sourceIdx, setSourceIdx] = useState(0)
  const [deck, setDeck] = useState<DeckEntry[]>([])
  const [previewKey, setPreviewKey] = useState<string>('')
  const [fallbackPreview, setFallbackPreview] = useState<SlideItem | undefined>(
    () => slideCandidates[0]?.artifact.slides?.[0],
  )
  const [mobileTab, setMobileTab] = useState<'sources' | 'deck' | 'preview'>('sources')
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const seq = useRef(0)
  const compact = useNarrow('(max-width:920px)')

  const dirty = deck.length > 0 || title !== originalTitle
  useLeaveWarning(dirty)

  const safeIdx = Math.min(sourceIdx, Math.max(0, slideCandidates.length - 1))
  const activeSource = slideCandidates[safeIdx]

  const contributingSources = useMemo(() => new Set(deck.map((d) => d.candidateId)), [deck])
  const activeDeckIdx = useMemo(() => {
    const idx = deck.findIndex((d) => d.key === previewKey)
    return idx >= 0 ? idx : deck.length > 0 ? 0 : -1
  }, [deck, previewKey])

  const previewSlide = activeDeckIdx >= 0 ? deck[activeDeckIdx].slide : fallbackPreview

  const canSave =
    !!title.trim() && deck.length >= 1 && deck.length <= 60 && contributingSources.size >= 2 && !busy

  function addSlide(c: SlideMixerCandidate, slide: SlideItem) {
    if (busy || deck.length >= 60) return
    const key = `${c.id}/${slide.id}/${++seq.current}`
    setDeck((prev) => [
      ...prev,
      {
        key,
        candidateId: c.id,
        candidateLabel: c.label,
        roundLabel: c.roundLabel,
        slide,
      },
    ])
    setPreviewKey(key)
    setFallbackPreview(slide)
    setError('')
  }

  function addAllSlides(c: SlideMixerCandidate) {
    const list = c.artifact.slides ?? []
    if (busy || !list.length) return
    const remaining = Math.max(0, 60 - deck.length)
    if (!remaining) return
    const added: DeckEntry[] = list.slice(0, remaining).map((slide) => ({
      key: `${c.id}/${slide.id}/${++seq.current}`,
      candidateId: c.id,
      candidateLabel: c.label,
      roundLabel: c.roundLabel,
      slide,
    }))
    setDeck((prev) => [...prev, ...added])
    setPreviewKey(added[0].key)
    setError('')
  }

  function moveSlide(i: number, delta: number) {
    const next = deck.slice()
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setDeck(next)
    setError('')
  }

  function reorderSlide(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= deck.length || to >= deck.length) return
    const next = deck.slice()
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setDeck(next)
    setError('')
  }

  async function requestClose() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: '슬라이드 조합 닫기',
        message: '조합 중인 발표 자료를 저장하지 않고 닫을까요?',
        confirmLabel: '저장하지 않고 닫기',
        danger: true,
      }))
    ) {
      close()
    }
  }

  async function requestReview() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: 'AI 조합 검토로 전환',
        message: '직접 조합 중인 슬라이드를 닫고 AI 조합을 검토할까요?',
        confirmLabel: '전환하기',
      }))
    ) {
      review()
    }
  }

  async function save() {
    if (!canSave) return
    setBusy(true)
    setError('')
    try {
      // Ensure every slide id is unique across candidates (composeSlides rejects duplicate ids).
      const usedIds = new Set<string>()
      const pieces: SlidePiece[] = deck.map((entry, idx) => {
        const base = (entry.slide.id.trim() || `slide-${idx + 1}`).slice(0, 88)
        let id = base
        let n = 1
        while (usedIds.has(id)) id = `${base}-${++n}`
        usedIds.add(id)
        return {
          candidateId: entry.candidateId,
          slide: { ...entry.slide, id },
        }
      })
      await app.update((s) => composeSlides(s, app.jobs, roundId, title, pieces))
      app.notify('새 슬라이드 덱을 만들었습니다. 사용한 원문은 탐색 지도에서 다시 열 수 있습니다.')
      close()
    } catch (e) {
      setError(failText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="슬라이드 덱 조합"
      wide
      close={() => void requestClose()}
      description="여러 후보의 슬라이드를 골라 순서를 배치하고 새 발표 자료를 만듭니다."
      contentClassName="w-[min(1160px,96vw)] h-[min(850px,92dvh)]"
      bodyClassName="flex flex-1 flex-col pb-2.5 max-[730px]:px-3.5"
      descriptionClassName="[@media(max-height:500px)]:hidden"
      footer={
        <div className="flex-none border-t border-line px-3 py-2.5 min-[731px]:px-6 min-[731px]:pt-3.5 min-[731px]:pb-5">
          {error && (
            <p role="alert" className="mb-2 text-[13px] font-medium break-words text-error">
              {error}
            </p>
          )}
          <div className="flex min-w-0 items-center justify-between gap-2.5">
            <button
              type="button"
              className="ghost small max-[730px]:gap-1 max-[730px]:px-2"
              disabled={busy}
              onClick={() => void requestReview()}
            >
              <Sparkles size={15} />
              AI 조합 검토
            </button>
            <button
              type="button"
              className="primary max-[730px]:gap-1 max-[730px]:px-3 max-[730px]:text-[13px]"
              disabled={!canSave}
              onClick={() => void save()}
            >
              <FileCheck2 size={16} />새 슬라이드 만들기
            </button>
          </div>
        </div>
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-none flex-wrap items-end gap-2.5">
          <label className="field flex-1 min-w-[200px]">
            새 슬라이드 제목
            <input
              maxLength={240}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                setError('')
              }}
              disabled={busy}
            />
          </label>
          <span className={classNames(ui.pillBase, ui.pillGood, 'h-9 self-end px-3')}>
            <Zap size={13} />
            모델 호출 없음 · 즉시 조합
          </span>
        </div>

        {headerExtra}

        {compact && (
          <div className="seg flex-none">
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'sources'}
              onClick={() => setMobileTab('sources')}
            >
              원문 슬라이드
            </button>
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'deck'}
              onClick={() => setMobileTab('deck')}
            >
              구성 ({deck.length})
            </button>
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'preview'}
              onClick={() => setMobileTab('preview')}
            >
              16:9 미리보기
            </button>
          </div>
        )}

        <div className="grid min-h-[260px] flex-1 grid-cols-1 gap-3 min-[921px]:grid-cols-[260px_250px_minmax(0,1fr)]">
          {/* Source Slides */}
          {(!compact || mobileTab === 'sources') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="원문 슬라이드 고르기"
            >
              <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-line p-2">
                {slideCandidates.map((c, i) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={i === safeIdx}
                    title={c.roundLabel ? `${c.roundLabel} · ${c.artifact.title}` : c.artifact.title}
                    className="inline-flex h-7 min-w-7 items-center justify-center rounded-sm border border-line bg-panel px-2 text-xs font-bold text-body transition-colors hover:border-edge-strong aria-pressed:border-transparent aria-pressed:bg-accent aria-pressed:text-surface"
                    onClick={() => setSourceIdx(i)}
                  >
                    {c.label}
                  </button>
                ))}
                {activeSource && (
                  <button
                    type="button"
                    className="ml-auto text-[11px] font-semibold text-link hover:underline"
                    disabled={busy || deck.length >= 60}
                    onClick={() => addAllSlides(activeSource)}
                  >
                    전체 추가
                  </button>
                )}
              </div>
              <div className="min-h-0 flex-1 space-y-2 overflow-auto overscroll-contain p-2 [scrollbar-width:thin]">
                {activeSource?.artifact.slides?.map((slide, idx) => {
                  const count = deck.filter(
                    (d) => d.candidateId === activeSource.id && d.slide.id === slide.id,
                  ).length
                  return (
                    <button
                      key={slide.id + '-' + idx}
                      type="button"
                      disabled={busy || deck.length >= 60}
                      className="flex w-full min-w-0 items-start justify-between gap-2 rounded-md border border-line bg-panel p-2.5 text-left transition-colors hover:border-accent hover:shadow-card"
                      onMouseEnter={() => {
                        if (!deck.length) setFallbackPreview(slide)
                      }}
                      onClick={() => addSlide(activeSource, slide)}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-bold tabular-nums text-muted">#{idx + 1}</span>
                          <span className="rounded-xs bg-inset px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                            {layoutLabels[slide.layout ?? 'content']}
                          </span>
                        </div>
                        <strong className="mt-1 block truncate text-xs font-semibold text-ink">
                          {slide.title || `슬라이드 ${idx + 1}`}
                        </strong>
                        {slide.body && (
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-muted">
                            {slide.body.replace(/[#>*_`]/g, ' ')}
                          </p>
                        )}
                      </div>
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-xs bg-accent-soft text-xs font-bold text-link">
                        {count > 0 ? count : <Plus size={14} />}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          {/* Composed Deck Order */}
          {(!compact || mobileTab === 'deck') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="조합된 슬라이드 순서"
            >
              <div className="flex flex-none items-center justify-between border-b border-line px-3 py-2 text-xs font-semibold text-ink">
                <span className="inline-flex items-center gap-1.5">
                  <Presentation size={13} className="text-accent" />덱 순서 ({deck.length} / 60)
                </span>
                {deck.length > 0 && (
                  <button
                    type="button"
                    className="text-[11px] font-medium text-muted hover:text-error"
                    onClick={() => setDeck([])}
                  >
                    비우기
                  </button>
                )}
              </div>
              <div className="min-h-0 flex-1 space-y-1.5 overflow-auto overscroll-contain p-2 [scrollbar-width:thin]">
                {deck.map((entry, idx) => {
                  const isPreview = idx === activeDeckIdx
                  return (
                    <div
                      key={entry.key}
                      draggable={!busy}
                      onDragStart={(e) => {
                        setDragIdx(idx)
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('text/plain', String(idx))
                      }}
                      onDragOver={(e) => {
                        if (dragIdx === null) return
                        e.preventDefault()
                        if (dragOverIdx !== idx) setDragOverIdx(idx)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        const from = dragIdx ?? Number(e.dataTransfer.getData('text/plain'))
                        if (Number.isInteger(from)) reorderSlide(from, idx)
                        setDragIdx(null)
                        setDragOverIdx(null)
                      }}
                      onDragEnd={() => {
                        setDragIdx(null)
                        setDragOverIdx(null)
                      }}
                      className={classNames(
                        'flex items-center gap-1.5 rounded-md border bg-panel p-2 shadow-card transition-colors',
                        dragOverIdx === idx && dragIdx !== idx
                          ? 'border-accent ring-2 ring-accent/25'
                          : isPreview
                            ? 'border-accent bg-accent-soft/50'
                            : 'border-line',
                        dragIdx === idx && 'opacity-55',
                      )}
                    >
                      <GripVertical size={13} className="shrink-0 cursor-grab text-muted" aria-hidden />
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left"
                        onClick={() => {
                          setPreviewKey(entry.key)
                          if (compact) setMobileTab('preview')
                        }}
                      >
                        <div className="flex items-center gap-1 text-[10px] font-semibold text-muted">
                          <span className="tabular-nums text-link">{idx + 1}</span>
                          <span>·</span>
                          <span>
                            {entry.roundLabel ? `${entry.roundLabel} ` : ''}
                            {entry.candidateLabel}
                          </span>
                        </div>
                        <strong className="block truncate text-xs font-semibold text-ink">
                          {entry.slide.title || `슬라이드 ${idx + 1}`}
                        </strong>
                      </button>
                      <div className="flex shrink-0 items-center">
                        <IconButton
                          label={`${idx + 1}번 슬라이드 위로`}
                          className="!h-6 !w-6 !min-h-6 !min-w-6"
                          disabled={idx === 0 || busy}
                          onClick={() => moveSlide(idx, -1)}
                        >
                          <ArrowUp size={12} />
                        </IconButton>
                        <IconButton
                          label={`${idx + 1}번 슬라이드 아래로`}
                          className="!h-6 !w-6 !min-h-6 !min-w-6"
                          disabled={idx === deck.length - 1 || busy}
                          onClick={() => moveSlide(idx, 1)}
                        >
                          <ArrowDown size={12} />
                        </IconButton>
                        <IconButton
                          label={`${idx + 1}번 슬라이드 빼기`}
                          className="!h-6 !w-6 !min-h-6 !min-w-6"
                          disabled={busy}
                          onClick={() => setDeck((prev) => prev.filter((d) => d.key !== entry.key))}
                        >
                          <Trash2 size={12} />
                        </IconButton>
                      </div>
                    </div>
                  )
                })}
                {!deck.length && (
                  <p className="p-4 text-center text-xs text-muted">
                    왼쪽에서 슬라이드를 추가하면 순서가 여기에 쌓입니다.
                  </p>
                )}
              </div>
            </section>
          )}

          {/* 16:9 Live Preview */}
          {(!compact || mobileTab === 'preview') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel"
              aria-label="선택한 슬라이드 16:9 미리보기"
            >
              <div className="flex flex-none items-center justify-between gap-2 border-b border-line bg-soft px-3 py-1.5 text-xs">
                <strong className="font-semibold text-ink">
                  {activeDeckIdx >= 0
                    ? `16:9 미리보기 · ${activeDeckIdx + 1} / ${deck.length}`
                    : '16:9 미리보기'}
                </strong>
                {deck.length > 1 && (
                  <div className="flex items-center gap-1">
                    <IconButton
                      label="이전 슬라이드"
                      className="!h-7 !w-7 !min-h-7 !min-w-7"
                      disabled={activeDeckIdx <= 0}
                      onClick={() => setPreviewKey(deck[activeDeckIdx - 1].key)}
                    >
                      <ChevronLeft size={14} />
                    </IconButton>
                    <IconButton
                      label="다음 슬라이드"
                      className="!h-7 !w-7 !min-h-7 !min-w-7"
                      disabled={activeDeckIdx < 0 || activeDeckIdx >= deck.length - 1}
                      onClick={() => setPreviewKey(deck[activeDeckIdx + 1].key)}
                    >
                      <ChevronRight size={14} />
                    </IconButton>
                  </div>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-4 [scrollbar-width:thin]">
                {previewSlide ? (
                  <SlideStagePreview slide={previewSlide} />
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted">
                    <Presentation size={24} className="text-accent" />
                    <span className="text-xs">슬라이드를 선택하면 16:9 비율로 미리 볼 수 있습니다.</span>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

        <div
          className="flex min-w-0 flex-none flex-wrap items-center justify-between gap-2 text-xs text-muted"
          role="status"
        >
          <span>
            {contributingSources.size < 2
              ? '두 개 이상의 원문에서 슬라이드를 골라 주세요.'
              : `원문 ${contributingSources.size}개 · 슬라이드 ${deck.length}장`}
          </span>
          <span className="tabular-nums">{deck.length} / 60장</span>
        </div>
      </div>
    </Modal>
  )
}
