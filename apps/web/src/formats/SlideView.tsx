import { useEffect, useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  Pencil,
  Pin,
  Plus,
  Printer,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react'
import type { Artifact, Constraint, SlideItem, SlideLayout, Workspace } from '@idk/contracts'
import { classNames, clean, Menu, Modal, saveFile, useLeaveWarning } from '../common.tsx'
import { askConfirm } from '../ConfirmDialog.tsx'
import { FullscreenDialog } from '../ui/Drawer.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import {
  escapeHtmlText,
  renderSlideMarkdownHtml,
  resolveSafeSlideVisual,
  slideLayoutLabels,
  SlideStage,
} from './SlideStage.tsx'

const layoutLabels = slideLayoutLabels

function slidesToMarkdown(title: string, slides: SlideItem[]): string {
  const header = title.trim() ? `# ${title.trim()}\n\n` : ''
  return (
    header +
    slides
      .map((s, idx) => {
        const heading = `## ${idx + 1}. ${s.title.trim() || '슬라이드 ' + (idx + 1)}`
        const notes = s.notes?.trim() ? `\n\n> 발표자 노트: ${s.notes.trim().replace(/\n+/g, ' ')}` : ''
        return [heading, s.body.trim()].filter(Boolean).join('\n\n') + notes
      })
      .join('\n\n---\n\n')
  )
}

function printDeck(title: string, slides: SlideItem[]) {
  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'; frame-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'"
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<title>${escapeHtmlText(title || '슬라이드')}</title>
<style>
  @page { size: landscape; margin: 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; color: #1f1e29; background: #fff; }
  .slide { page-break-after: always; border: 1px solid #dfdde8; border-radius: 10px; padding: 28px 36px; min-height: 82vh; display: flex; flex-direction: column; justify-content: space-between; margin-bottom: 16px; }
  .slide:last-child { page-break-after: auto; }
  h1 { margin: 0 0 16px; font-size: 28px; line-height: 1.3; border-bottom: 2px solid #eae9f0; padding-bottom: 10px; }
  .body { font-size: 16px; line-height: 1.65; flex: 1; }
  .body h2, .body h3 { margin: 14px 0 8px; }
  .body p { margin: 0 0 10px; }
  .body ul, .body ol { margin: 0 0 12px; padding-left: 22px; }
  .body li { margin-bottom: 4px; }
  .body blockquote { margin: 12px 0; padding-left: 14px; border-left: 3px solid #6947e9; color: #3a3747; }
  .body code { background: #f3f2f8; padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, monospace; font-size: 0.9em; }
  .visual { max-width: 100%; max-height: 260px; object-fit: contain; margin: 12px 0; }
  .notes { margin-top: 16px; padding-top: 10px; border-top: 1px dashed #c9c5da; font-size: 12px; color: #555; }
  .num { text-align: right; font-size: 12px; color: #686675; margin-top: 10px; }
</style>
</head>
<body>
${slides
  .map((s, idx) => {
    const safeSrc = resolveSafeSlideVisual(s.visual)
    const imgTag = safeSrc
      ? `<img class="visual" src="${escapeHtmlText(safeSrc)}" alt="${escapeHtmlText(s.title)}" />`
      : ''
    const notesTag = s.notes?.trim()
      ? `<div class="notes"><strong>발표자 노트:</strong> ${escapeHtmlText(s.notes.trim())}</div>`
      : ''
    return `<section class="slide"><div><h1>${escapeHtmlText(s.title || `슬라이드 ${idx + 1}`)}</h1>${imgTag}<div class="body">${renderSlideMarkdownHtml(s.body)}</div></div><div>${notesTag}<div class="num">${idx + 1} / ${slides.length}</div></div></section>`
  })
  .join('')}
<script>
window.addEventListener('load', () => {
  try { window.focus(); window.print(); } catch {}
});
window.addEventListener('afterprint', () => {
  parent.postMessage('idk:print-done', '*');
});
</script>
</body>
</html>`

  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.right = '0'
  iframe.style.bottom = '0'
  iframe.style.width = '0'
  iframe.style.height = '0'
  iframe.style.border = '0'
  iframe.setAttribute('aria-hidden', 'true')
  iframe.setAttribute('sandbox', 'allow-modals allow-scripts')
  iframe.setAttribute('referrerpolicy', 'no-referrer')
  iframe.srcdoc = html
  document.body.appendChild(iframe)

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    window.removeEventListener('message', onDone)
    window.clearTimeout(fallbackTimer)
    iframe.remove()
  }
  const onDone = (e: MessageEvent) => {
    if (e.source === iframe.contentWindow && e.data === 'idk:print-done') {
      cleanup()
    }
  }
  window.addEventListener('message', onDone)
  const fallbackTimer = window.setTimeout(cleanup, 60_000)
}

function SlideEditorModal({
  artifact,
  initialSlides,
  initialIndex,
  close,
  onSave,
}: {
  artifact: Artifact
  initialSlides: SlideItem[]
  initialIndex: number
  close: () => void
  onSave?: (slides: SlideItem[]) => void
}) {
  const [slides, setSlides] = useState<SlideItem[]>(() => initialSlides.map((s) => ({ ...s })))
  const [selectedIdx, setSelectedIdx] = useState(() =>
    Math.min(Math.max(0, initialIndex), Math.max(0, initialSlides.length - 1)),
  )
  const dirty = useMemo(
    () => JSON.stringify(slides) !== JSON.stringify(initialSlides),
    [slides, initialSlides],
  )
  useLeaveWarning(dirty)

  const current = slides[selectedIdx] ?? slides[0]

  function patchCurrent(patch: Partial<SlideItem>) {
    setSlides((prev) => prev.map((s, idx) => (idx === selectedIdx ? { ...s, ...patch } : s)))
  }

  function addSlide() {
    if (slides.length >= 60) return
    const next: SlideItem = {
      id: 's-' + crypto.randomUUID().slice(0, 8),
      title: `새 슬라이드 ${slides.length + 1}`,
      body: '- 핵심 포인트를 입력하세요.',
      layout: 'content',
    }
    const insertAt = selectedIdx + 1
    setSlides((prev) => [...prev.slice(0, insertAt), next, ...prev.slice(insertAt)])
    setSelectedIdx(insertAt)
  }

  function removeSlide(idx: number) {
    if (slides.length <= 1) return
    setSlides((prev) => prev.filter((_, i) => i !== idx))
    setSelectedIdx((prev) => Math.max(0, Math.min(prev > idx ? prev - 1 : prev, slides.length - 2)))
  }

  function moveSlide(idx: number, delta: -1 | 1) {
    const target = idx + delta
    if (target < 0 || target >= slides.length) return
    setSlides((prev) => {
      const next = prev.slice()
      const [moved] = next.splice(idx, 1)
      next.splice(target, 0, moved)
      return next
    })
    if (selectedIdx === idx) setSelectedIdx(target)
    else if (selectedIdx === target) setSelectedIdx(idx)
  }

  function commit() {
    if (!onSave || !slides.length) return
    onSave(slides)
    close()
  }

  async function requestClose() {
    if (
      !dirty ||
      (await askConfirm({
        title: '슬라이드 편집 닫기',
        message: '수정 중인 슬라이드를 저장하지 않고 닫을까요?',
        confirmLabel: '저장하지 않고 닫기',
        danger: true,
      }))
    ) {
      close()
    }
  }

  return (
    <Modal
      title="슬라이드 편집"
      description="슬라이드의 제목·본문·레이아웃·발표자 노트를 편집하고 순서를 바꿀 수 있습니다."
      wide
      contentClassName="w-[min(1060px,95vw)]"
      close={() => void requestClose()}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: container listens for Ctrl/Cmd+S shortcut bubbling from nested slide editor inputs */}
      <div
        className="flex flex-col gap-4 min-w-0"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            commit()
          }
        }}
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[240px_1fr] min-w-0">
          <div className="flex flex-col gap-2 rounded-md border border-line bg-soft p-2.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <strong className="text-xs font-semibold text-ink">슬라이드 {slides.length}장</strong>
              <button
                type="button"
                className={btn('ghost', 'sm', 'min-h-7 px-2 text-xs')}
                disabled={slides.length >= 60 || !onSave}
                onClick={addSlide}
              >
                <Plus size={13} />
                추가
              </button>
            </div>
            <div className="flex max-h-[340px] flex-col gap-1.5 overflow-y-auto [scrollbar-width:thin]">
              {slides.map((item, idx) => (
                <div
                  key={item.id}
                  className={classNames(
                    'flex items-center gap-1 rounded-sm border px-2 py-1.5 text-xs transition-colors',
                    idx === selectedIdx
                      ? 'border-accent bg-accent-soft/75 text-link font-semibold'
                      : 'border-line bg-panel text-body hover:border-edge-strong',
                  )}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    onClick={() => setSelectedIdx(idx)}
                  >
                    <span className="shrink-0 tabular-nums text-[11px] font-bold opacity-75">{idx + 1}.</span>
                    <span className="truncate">{item.title || `슬라이드 ${idx + 1}`}</span>
                  </button>
                  {onSave && (
                    <div className="flex items-center shrink-0">
                      <button
                        type="button"
                        aria-label={`${idx + 1}번 슬라이드 위로`}
                        disabled={idx === 0}
                        className="grid h-6 w-6 place-items-center rounded-xs text-muted hover:bg-surface-hover hover:text-ink"
                        onClick={() => moveSlide(idx, -1)}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label={`${idx + 1}번 슬라이드 아래로`}
                        disabled={idx === slides.length - 1}
                        className="grid h-6 w-6 place-items-center rounded-xs text-muted hover:bg-surface-hover hover:text-ink"
                        onClick={() => moveSlide(idx, 1)}
                      >
                        <ArrowDown size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label={`${idx + 1}번 슬라이드 삭제`}
                        disabled={slides.length <= 1}
                        className="grid h-6 w-6 place-items-center rounded-xs text-muted hover:bg-error-bg hover:text-error"
                        onClick={() => removeSlide(idx)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {current && (
            <div className="flex flex-col gap-3 min-w-0">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_160px]">
                <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
                  제목
                  <input
                    className={ui.input + ' font-normal'}
                    maxLength={300}
                    readOnly={!onSave}
                    value={current.title}
                    onChange={(e) => patchCurrent({ title: e.target.value })}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
                  레이아웃
                  <select
                    className={ui.select + ' h-10 font-normal'}
                    disabled={!onSave}
                    value={current.layout ?? (selectedIdx === 0 ? 'cover' : 'content')}
                    onChange={(e) => patchCurrent({ layout: e.target.value as SlideLayout })}
                  >
                    {(Object.entries(layoutLabels) as [SlideLayout, string][]).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
                본문 (Markdown)
                <textarea
                  rows={6}
                  maxLength={20_000}
                  readOnly={!onSave}
                  className={ui.input + ' font-mono text-[13px] font-normal leading-relaxed resize-y'}
                  value={current.body}
                  onChange={(e) => patchCurrent({ body: e.target.value })}
                />
              </label>
              <div className="flex flex-col gap-1.5 text-xs font-semibold text-ink">
                <div className="flex items-center justify-between gap-2">
                  <span>시각 자료 (이미지 업로드 또는 SVG 마크업)</span>
                  <div className="flex items-center gap-1.5">
                    {onSave && (
                      <label className={btn('secondary', 'sm', 'min-h-7 cursor-pointer px-2 text-[11px]')}>
                        이미지 파일
                        <input
                          type="file"
                          hidden
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            e.target.value = ''
                            if (!file) return
                            if (file.size > 1_200_000) return
                            if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
                              void file
                                .text()
                                .then((svg) => patchCurrent({ visual: svg.trim() || undefined }))
                              return
                            }
                            const reader = new FileReader()
                            reader.onload = () => {
                              if (typeof reader.result === 'string') patchCurrent({ visual: reader.result })
                            }
                            reader.readAsDataURL(file)
                          }}
                        />
                      </label>
                    )}
                    {onSave && current.visual && (
                      <button
                        type="button"
                        className={btn('ghost', 'sm', 'min-h-7 px-2 text-[11px] text-error')}
                        onClick={() => patchCurrent({ visual: undefined })}
                      >
                        제거
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  rows={2}
                  maxLength={1_500_000}
                  readOnly={!onSave}
                  placeholder="<svg viewBox='0 0 200 100'>...</svg> 또는 이미지 파일 선택"
                  className={ui.input + ' font-mono text-xs font-normal leading-relaxed resize-y'}
                  value={current.visual ?? ''}
                  onChange={(e) => patchCurrent({ visual: e.target.value.trim() || undefined })}
                />
              </div>
              <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
                발표자 노트
                <textarea
                  rows={3}
                  maxLength={10_000}
                  readOnly={!onSave}
                  placeholder="발표 시 참고할 메모를 적으세요."
                  className={ui.input + ' text-[13px] font-normal leading-relaxed resize-y'}
                  value={current.notes ?? ''}
                  onChange={(e) => patchCurrent({ notes: e.target.value || undefined })}
                />
              </label>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
          <span className="text-xs text-muted">
            {onSave ? `원래 버전(${artifact.title})은 탐색 지도에 남습니다.` : '읽기 전용 보기'}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className={btn('ghost', 'sm')} onClick={() => void requestClose()}>
              닫기
            </button>
            {onSave && (
              <button
                type="button"
                className={btn('primary', 'sm')}
                disabled={!slides.length}
                onClick={commit}
              >
                새 버전으로 저장
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}

function PresentationModal({
  title,
  slides,
  index,
  onIndex,
  close,
}: {
  title: string
  slides: SlideItem[]
  index: number
  onIndex: (next: number) => void
  close: () => void
}) {
  const [showNotes, setShowNotes] = useState(false)
  const clamped = Math.max(0, Math.min(slides.length - 1, index))
  const current = slides[clamped]

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (document.querySelector('.modal.modal-layer-confirm')) return
      const isInteractive = e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement
      if (
        e.key === 'ArrowRight' ||
        e.key === 'ArrowDown' ||
        e.key === 'PageDown' ||
        (e.key === ' ' && !isInteractive)
      ) {
        e.preventDefault()
        onIndex(Math.min(slides.length - 1, clamped + 1))
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault()
        onIndex(Math.max(0, clamped - 1))
      } else if (e.key === 'Home') {
        e.preventDefault()
        onIndex(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        onIndex(slides.length - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [clamped, slides.length, onIndex])

  return (
    <FullscreenDialog open title={`${title} 발표 모드`} onClose={close}>
      <div className="mb-3 flex flex-none items-center justify-between gap-3">
        <div className="min-w-0">
          <strong className="block truncate text-sm font-semibold text-ink">{title}</strong>
          <span className="text-xs text-muted tabular-nums">
            슬라이드 {clamped + 1} / {slides.length} · ←/→/Space 이동 · Esc 닫기
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {current?.notes?.trim() && (
            <button
              type="button"
              aria-pressed={showNotes}
              className={btn(showNotes ? 'primary' : 'secondary', 'sm')}
              onClick={() => setShowNotes((v) => !v)}
            >
              <StickyNote size={14} />
              발표자 노트
            </button>
          )}
          <button
            type="button"
            className={ui.iconBtn}
            aria-label="발표 모드 닫기"
            title="발표 모드 닫기 (Esc)"
            onClick={close}
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center">
        <div className="w-full max-w-[min(1200px,calc((100dvh-160px)*16/9))]">
          {current && <SlideStage slide={current} index={clamped} total={slides.length} />}
        </div>
      </div>

      {showNotes && current?.notes?.trim() && (
        <div className="mx-auto mt-3 max-h-28 w-full max-w-[960px] overflow-auto rounded-md border border-line bg-panel px-4 py-2.5 text-sm text-body shadow-card">
          <strong className="mr-2 text-xs font-semibold text-link">발표자 노트</strong>
          {current.notes}
        </div>
      )}

      <div className="mt-3 flex flex-none items-center justify-center gap-2">
        <button
          type="button"
          className={btn('secondary', 'sm')}
          disabled={clamped <= 0}
          onClick={() => onIndex(Math.max(0, clamped - 1))}
        >
          <ChevronLeft size={15} />
          이전
        </button>
        <span className="min-w-16 text-center text-xs font-semibold text-muted tabular-nums">
          {clamped + 1} / {slides.length}
        </span>
        <button
          type="button"
          className={btn('secondary', 'sm')}
          disabled={clamped >= slides.length - 1}
          onClick={() => onIndex(Math.min(slides.length - 1, clamped + 1))}
        >
          다음
          <ChevronRight size={15} />
        </button>
      </div>
    </FullscreenDialog>
  )
}

const toolBtn = (active = false) =>
  classNames(
    'inline-flex items-center justify-center gap-1 min-h-7.5 px-2 @max-[360px]:px-1.5 rounded-xs border border-transparent text-xs font-medium transition-colors shrink-0',
    active ? 'bg-accent-soft text-link font-semibold' : 'text-muted hover:bg-surface-hover hover:text-ink',
  )

export default function SlideView({
  artifact,
  state,
  pin,
  onChange,
  slideIndex,
  onSlideIndex,
}: {
  artifact: Artifact
  state: Workspace
  pin: (value: Omit<Constraint, 'id'>) => void
  onChange?: (next: Artifact) => void
  slideIndex?: number
  onSlideIndex?: (index: number) => void
}) {
  const slides = artifact.slides ?? []
  const [localIndex, setLocalIndex] = useState(0)
  const [notesOpen, setNotesOpen] = useState(false)
  const [presentOpen, setPresentOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)

  useEffect(() => {
    void artifact
    setLocalIndex(0)
  }, [artifact])

  useEffect(() => {
    if (slideIndex !== undefined) setLocalIndex(slideIndex)
  }, [slideIndex])

  if (!slides.length) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">
        슬라이드 내용이 비어 있습니다.
      </div>
    )
  }

  const rawIndex = slideIndex !== undefined ? slideIndex : localIndex
  const currentIndex = Math.max(0, Math.min(slides.length - 1, rawIndex))
  const current = slides[currentIndex]

  function go(next: number) {
    const clamped = Math.max(0, Math.min(slides.length - 1, next))
    setLocalIndex(clamped)
    onSlideIndex?.(clamped)
  }

  const pinValue = clean(
    `${current.title || `슬라이드 ${currentIndex + 1}`}${current.body.trim() ? ' · ' + current.body.trim() : ''}`,
    1500,
  )
  const isPinned = state.pins.some((p) => p.value === pinValue && !p.element)

  return (
    <div className="@container flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden bg-soft/40">
      <div className="flex flex-none items-center justify-between gap-1 px-2.5 py-1.5 @max-[340px]:px-1.5 bg-soft border-b border-line min-w-0">
        <div className="flex items-center gap-0.5 min-w-0">
          {slideIndex === undefined && (
            <button
              type="button"
              className={toolBtn(false)}
              aria-label="이전 슬라이드"
              title="이전 슬라이드"
              disabled={currentIndex <= 0}
              onClick={() => go(currentIndex - 1)}
            >
              <ChevronLeft size={14} />
            </button>
          )}
          <span className="min-w-11 text-center text-[11px] font-semibold text-body tabular-nums">
            {currentIndex + 1} / {slides.length}
          </span>
          {slideIndex === undefined && (
            <button
              type="button"
              className={toolBtn(false)}
              aria-label="다음 슬라이드"
              title="다음 슬라이드"
              disabled={currentIndex >= slides.length - 1}
              onClick={() => go(currentIndex + 1)}
            >
              <ChevronRight size={14} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            className={toolBtn(notesOpen)}
            aria-pressed={notesOpen}
            aria-label="발표자 노트"
            title="발표자 노트"
            onClick={() => setNotesOpen((v) => !v)}
          >
            <StickyNote size={13} />
            <span className="@max-[540px]:hidden">발표자 노트</span>
          </button>
          <button
            type="button"
            className={toolBtn(isPinned)}
            aria-pressed={isPinned}
            aria-label="슬라이드 고정"
            title="현재 슬라이드 고정"
            onClick={() => pin({ label: '슬라이드 구성', value: pinValue })}
          >
            <Pin size={13} />
            <span className="@max-[480px]:hidden">슬라이드 고정</span>
          </button>
          <button
            type="button"
            className={toolBtn(editorOpen)}
            aria-label="슬라이드 편집"
            title="슬라이드 편집"
            onClick={() => setEditorOpen(true)}
          >
            <Pencil size={13} />
            <span className="@max-[430px]:hidden">슬라이드 편집</span>
          </button>
          <button
            type="button"
            className={toolBtn(presentOpen)}
            aria-label="발표 모드"
            title="전체 화면 발표 모드"
            onClick={() => setPresentOpen(true)}
          >
            <Maximize2 size={13} />
            <span className="@max-[380px]:hidden">발표 모드</span>
          </button>
          <Menu
            align="end"
            trigger={
              <button
                type="button"
                className={toolBtn(false)}
                aria-label="슬라이드 내보내기"
                title="Markdown 또는 인쇄 내보내기"
              >
                <Download size={13} />
              </button>
            }
            label="슬라이드 내보내기"
            options={[
              {
                label: 'Markdown 저장',
                icon: <Download size={15} />,
                run: () =>
                  saveFile(
                    `${artifact.title || 'slides'}.md`,
                    slidesToMarkdown(artifact.title, slides),
                    'text/markdown;charset=utf-8',
                  ),
              },
              {
                label: '인쇄 / PDF 저장',
                icon: <Printer size={15} />,
                run: () => printDeck(artifact.title, slides),
              },
            ]}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto p-3 @max-[360px]:p-2 [scrollbar-width:thin]">
        <div className="w-full max-w-[780px]">
          <SlideStage slide={current} index={currentIndex} total={slides.length} />
        </div>
      </div>

      {notesOpen && (
        <div className="flex-none max-h-28 overflow-auto border-t border-line bg-panel px-3 py-2 text-xs leading-relaxed text-body [scrollbar-width:thin]">
          <strong className="mr-1.5 font-semibold text-link">발표자 노트</strong>
          {current.notes?.trim() ? (
            current.notes
          ) : (
            <span className="text-muted">이 슬라이드에 작성된 발표자 노트가 없습니다.</span>
          )}
        </div>
      )}

      <div
        role="tablist"
        aria-label="슬라이드 썸네일"
        className="flex flex-none items-center gap-2 overflow-x-auto border-t border-line bg-soft px-2.5 py-2 [scrollbar-width:thin]"
      >
        {slides.map((item, idx) => {
          const active = idx === currentIndex
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              title={`슬라이드 ${idx + 1}: ${item.title || '제목 없음'}`}
              onClick={() => go(idx)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End')
                  return
                e.preventDefault()
                const next =
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? slides.length - 1
                      : (idx + (e.key === 'ArrowRight' ? 1 : -1) + slides.length) % slides.length
                go(next)
                const tabs =
                  e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                tabs?.[next]?.focus()
              }}
              className={classNames(
                'flex aspect-video w-24 shrink-0 flex-col justify-between overflow-hidden rounded-xs border bg-panel p-1.5 text-left transition-[border-color,box-shadow]',
                active ? 'border-accent ring-2 ring-accent/25' : 'border-line hover:border-edge-strong',
              )}
            >
              <span className="line-clamp-2 text-[10px] leading-tight font-semibold text-ink">
                {item.title || `슬라이드 ${idx + 1}`}
              </span>
              <span className="flex items-center justify-between text-[9px] text-body tabular-nums">
                <span className="truncate">
                  {layoutLabels[item.layout ?? (idx === 0 ? 'cover' : 'content')]}
                </span>
                <b>{idx + 1}</b>
              </span>
            </button>
          )
        })}
      </div>

      {presentOpen && (
        <PresentationModal
          title={artifact.title}
          slides={slides}
          index={currentIndex}
          onIndex={go}
          close={() => setPresentOpen(false)}
        />
      )}

      {editorOpen && (
        <SlideEditorModal
          artifact={artifact}
          initialSlides={slides}
          initialIndex={currentIndex}
          close={() => setEditorOpen(false)}
          onSave={
            onChange
              ? (nextSlides) =>
                  onChange({
                    ...artifact,
                    slides: nextSlides,
                    summary: `슬라이드 ${nextSlides.length}장`,
                    markdown: slidesToMarkdown(artifact.title, nextSlides),
                  })
              : undefined
          }
        />
      )}
    </div>
  )
}
