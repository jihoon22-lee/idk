import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeftRight,
  Download,
  Expand,
  Maximize2,
  Pin,
  RotateCcw,
  Shrink,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Artifact, Constraint, Workspace } from '@idk/contracts'
import { classNames, clean, Modal, saveFile } from '../common.tsx'
import { isSafeRasterDataImage } from '../lib/sanitize.ts'
import { btn } from '../ui/primitives.tsx'

export function isSafeImageSrc(src: string | undefined): src is string {
  return isSafeRasterDataImage(src)
}

function extensionFromDataUrl(src: string): { ext: string; mime: string } {
  const m = /^data:(image\/[a-z0-9.+-]+)/i.exec(src.trim())
  const mime = (m?.[1] ?? 'image/png').toLowerCase()
  if (mime === 'image/jpeg' || mime === 'image/jpg') return { ext: 'jpg', mime: 'image/jpeg' }
  if (mime === 'image/webp') return { ext: 'webp', mime }
  if (mime === 'image/gif') return { ext: 'gif', mime }
  if (mime === 'image/avif') return { ext: 'avif', mime }
  if (mime === 'image/bmp') return { ext: 'bmp', mime }
  return { ext: 'png', mime: 'image/png' }
}

function downloadDataImage(src: string, baseName: string) {
  if (!isSafeImageSrc(src)) return
  const trimmed = src.trim()
  const { ext, mime } = extensionFromDataUrl(trimmed)
  const comma = trimmed.indexOf(',')
  if (comma === -1) return
  const header = trimmed.slice(0, comma)
  const payload = trimmed.slice(comma + 1)
  try {
    if (/;base64$/i.test(header)) {
      const binary = atob(payload.replace(/\s+/g, ''))
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      saveFile(`${baseName}.${ext}`, bytes, mime)
    }
  } catch {
    /* Ignore malformed base64 payloads without throwing unhandled UI errors. */
  }
}

const neutralCanvasClass =
  'bg-neutral-100 dark:bg-neutral-900 bg-[image:repeating-conic-gradient(rgba(128,128,128,0.09)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px]'

const toolBtn = (active = false) =>
  classNames(
    'inline-flex items-center justify-center gap-1 min-h-7.5 px-2 @max-[360px]:px-1.5 rounded-xs border border-transparent text-xs font-medium transition-colors shrink-0',
    active ? 'bg-accent-soft text-link font-semibold' : 'text-muted hover:bg-surface-hover hover:text-ink',
  )

export type ImageCompareSide = { label: string; title: string; src: string }

export function ImageWipeCompare({
  left,
  right,
  choices,
  close,
}: {
  left: ImageCompareSide
  right: ImageCompareSide
  choices?: ImageCompareSide[]
  close: () => void
}) {
  const safeChoices = useMemo(
    () => (choices ?? [left, right]).filter((c) => isSafeImageSrc(c.src)),
    [choices, left, right],
  )
  const [leftSide, setLeftSide] = useState<ImageCompareSide>(left)
  const [rightSide, setRightSide] = useState<ImageCompareSide>(right)
  const [position, setPosition] = useState(50)
  const stageRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)

  useEffect(() => {
    setLeftSide(left)
    setRightSide(right)
    setPosition(50)
  }, [left, right])

  const valid = isSafeImageSrc(leftSide.src) && isSafeImageSrc(rightSide.src)

  function updateFromClientX(clientX: number) {
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const pct = ((clientX - rect.left) / rect.width) * 100
    setPosition(Math.max(0, Math.min(100, pct)))
  }

  function stepPosition(delta: number) {
    setPosition((prev) => Math.max(0, Math.min(100, Math.round((prev + delta) * 10) / 10)))
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    const step = e.shiftKey ? 10 : 2
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      stepPosition(-step)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      stepPosition(step)
    } else if (e.key === 'Home') {
      e.preventDefault()
      setPosition(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      setPosition(100)
    }
  }

  const rounded = Math.round(position)

  return (
    <Modal
      title="이미지 와이프 비교"
      description="슬라이더를 좌우로 움직이거나 키보드 ←/→ 키로 두 이미지를 겹쳐 비교하세요."
      wide
      contentClassName="w-[min(980px,95vw)]"
      close={close}
    >
      <div className="flex flex-col gap-3.5 min-w-0">
        {safeChoices.length > 2 ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1.5 min-w-0 flex-1">
              <span className="font-semibold text-muted shrink-0">왼쪽</span>
              <select
                aria-label="왼쪽 비교 이미지"
                className="min-w-0 flex-1 rounded-sm border border-edge bg-panel px-2 py-1.5 text-xs text-ink"
                value={safeChoices.findIndex((c) => c.src === leftSide.src && c.label === leftSide.label)}
                onChange={(e) => {
                  const chosen = safeChoices[Number(e.target.value)]
                  if (chosen) setLeftSide(chosen)
                }}
              >
                {safeChoices.map((c, idx) => (
                  <option key={idx} value={idx}>
                    {c.label} · {clean(c.title, 40)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={btn('ghost', 'sm', 'px-2 text-xs')}
              title="좌우 바꾸기"
              onClick={() => {
                setLeftSide(rightSide)
                setRightSide(leftSide)
              }}
            >
              <ArrowLeftRight size={14} />
              교체
            </button>
            <label className="flex items-center gap-1.5 min-w-0 flex-1">
              <span className="font-semibold text-muted shrink-0">오른쪽</span>
              <select
                aria-label="오른쪽 비교 이미지"
                className="min-w-0 flex-1 rounded-sm border border-edge bg-panel px-2 py-1.5 text-xs text-ink"
                value={safeChoices.findIndex((c) => c.src === rightSide.src && c.label === rightSide.label)}
                onChange={(e) => {
                  const chosen = safeChoices[Number(e.target.value)]
                  if (chosen) setRightSide(chosen)
                }}
              >
                {safeChoices.map((c, idx) => (
                  <option key={idx} value={idx}>
                    {c.label} · {clean(c.title, 40)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span className="truncate font-semibold text-ink">
              {leftSide.label} · {clean(leftSide.title, 36)} vs {rightSide.label} ·{' '}
              {clean(rightSide.title, 36)}
            </span>
            <button
              type="button"
              className={btn('ghost', 'sm', 'px-2 text-xs')}
              onClick={() => {
                setLeftSide(rightSide)
                setRightSide(leftSide)
              }}
            >
              <ArrowLeftRight size={14} />
              좌우 바꾸기
            </button>
          </div>
        )}

        {!valid ? (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-md border border-error/30 bg-error-bg px-3.5 py-3 text-sm text-error"
          >
            <AlertTriangle size={16} className="shrink-0" />
            안전한 데이터 이미지(data:image/)만 비교할 수 있습니다.
          </div>
        ) : (
          <>
            <div
              ref={stageRef}
              className={classNames(
                'relative h-[min(56dvh,500px)] w-full overflow-hidden rounded-md border border-line select-none touch-none cursor-ew-resize',
                neutralCanvasClass,
              )}
              onPointerDown={(e) => {
                draggingRef.current = true
                e.currentTarget.setPointerCapture(e.pointerId)
                updateFromClientX(e.clientX)
              }}
              onPointerMove={(e) => {
                if (!draggingRef.current) return
                updateFromClientX(e.clientX)
              }}
              onPointerUp={(e) => {
                draggingRef.current = false
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                }
              }}
              onPointerCancel={() => {
                draggingRef.current = false
              }}
            >
              <img
                src={rightSide.src}
                alt={`${rightSide.label} · ${rightSide.title}`}
                draggable={false}
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              />
              <img
                src={leftSide.src}
                alt={`${leftSide.label} · ${leftSide.title}`}
                draggable={false}
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
              />

              <span className="pointer-events-none absolute top-2.5 left-2.5 z-10 max-w-[44%] truncate rounded-full bg-neutral-900/80 px-2.5 py-1 text-xs font-semibold text-white shadow-xs">
                {leftSide.label} · {leftSide.title}
              </span>
              <span className="pointer-events-none absolute top-2.5 right-2.5 z-10 max-w-[44%] truncate rounded-full bg-neutral-900/80 px-2.5 py-1 text-xs font-semibold text-white shadow-xs">
                {rightSide.label} · {rightSide.title}
              </span>

              <div
                role="slider"
                tabIndex={0}
                aria-label="이미지 와이프 분할 위치"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={rounded}
                aria-valuetext={`${rounded}%`}
                onKeyDown={handleKeyDown}
                style={{ left: `${position}%` }}
                className="absolute inset-y-0 z-20 -ml-px w-0.5 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.45)] focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span className="absolute top-1/2 left-1/2 grid h-9 w-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-neutral-300 bg-white text-neutral-900 shadow-pop">
                  <ArrowLeftRight size={15} />
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className={btn('ghost', 'sm', 'px-2 text-xs')}
                  onClick={() => setPosition(100)}
                >
                  {leftSide.label}만
                </button>
                <button
                  type="button"
                  className={btn('ghost', 'sm', 'px-2 text-xs')}
                  onClick={() => setPosition(50)}
                >
                  50 / 50
                </button>
                <button
                  type="button"
                  className={btn('ghost', 'sm', 'px-2 text-xs')}
                  onClick={() => setPosition(0)}
                >
                  {rightSide.label}만
                </button>
              </div>
              <div className="flex min-w-[160px] flex-1 items-center gap-2">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  aria-label="와이프 비교 슬라이더"
                  value={rounded}
                  onChange={(e) => setPosition(Number(e.target.value))}
                  className="w-full cursor-pointer accent-accent"
                />
                <span className="w-10 shrink-0 text-right text-xs font-semibold text-muted tabular-nums">
                  {rounded}%
                </span>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}

export default function ImageView({
  artifact,
  state,
  pin,
}: {
  artifact: Artifact
  state: Workspace
  pin: (value: Omit<Constraint, 'id'>) => void
}) {
  const allMedia = artifact.media ?? []
  const safeMedia = useMemo(() => allMedia.filter((m) => isSafeImageSrc(m.src)), [allMedia])
  const blockedCount = allMedia.length - safeMedia.length

  const [activeIdx, setActiveIdx] = useState(0)
  const [fitMode, setFitMode] = useState<'fit' | 'actual'>('fit')
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null)
  const [promptExpanded, setPromptExpanded] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)

  useEffect(() => {
    void artifact
    setActiveIdx(0)
    setFitMode('fit')
    setZoom(1)
    setPan({ x: 0, y: 0 })
    setNaturalSize(null)
    setPromptExpanded(false)
  }, [artifact])

  useEffect(() => {
    void activeIdx
    setPan({ x: 0, y: 0 })
    setNaturalSize(null)
  }, [activeIdx])

  const clampedIdx = Math.min(activeIdx, Math.max(0, safeMedia.length - 1))
  const current = safeMedia[clampedIdx]

  if (!current) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
        <AlertTriangle size={22} className="text-caution" />
        <strong className="font-semibold text-ink">표시할 수 있는 안전한 이미지가 없습니다.</strong>
        <p className="text-xs text-muted">
          {blockedCount > 0
            ? '보안을 위해 data:image/ 형식의 로컬 데이터 이미지 외의 외부 주소는 차단됩니다.'
            : '이미지 데이터가 비어 있습니다.'}
        </p>
      </div>
    )
  }

  const canPan = zoom > 1 || fitMode === 'actual'
  const isTransformed = zoom !== 1 || pan.x !== 0 || pan.y !== 0 || fitMode === 'actual'
  const pinValue = clean(current.prompt || current.alt || artifact.title, 16000)
  const isPinned = state.pins.some((p) => p.value === pinValue && !p.element)
  const width = current.width ?? naturalSize?.width
  const height = current.height ?? naturalSize?.height
  const caption = current.prompt || current.alt

  function stepZoom(delta: number) {
    setZoom((prev) => {
      const next = Math.max(0.25, Math.min(4, Math.round((prev + delta) * 100) / 100))
      if (next <= 1 && fitMode === 'fit') setPan({ x: 0, y: 0 })
      return next
    })
  }

  function toggleFitMode() {
    setFitMode((prev) => {
      const next = prev === 'fit' ? 'actual' : 'fit'
      setZoom(1)
      setPan({ x: 0, y: 0 })
      return next
    })
  }

  function resetView() {
    setFitMode('fit')
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }

  return (
    <div className="@container flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden">
      <div className="flex flex-none items-center justify-between gap-1 px-2.5 py-1.5 @max-[340px]:px-1.5 bg-soft border-b border-line min-w-0">
        <div className="flex items-center gap-0.5 min-w-0">
          <button
            type="button"
            className={toolBtn(false)}
            aria-label="축소"
            title="축소"
            disabled={zoom <= 0.25}
            onClick={() => stepZoom(-0.25)}
          >
            <ZoomOut size={14} />
          </button>
          <output
            className="min-w-10 text-center text-[11px] font-semibold text-body tabular-nums"
            aria-label="확대 배율"
          >
            {Math.round(zoom * 100)}%
          </output>
          <button
            type="button"
            className={toolBtn(false)}
            aria-label="확대"
            title="확대"
            disabled={zoom >= 4}
            onClick={() => stepZoom(0.25)}
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className={toolBtn(fitMode === 'actual')}
            aria-pressed={fitMode === 'actual'}
            aria-label={fitMode === 'fit' ? '원본 크기로 보기' : '화면에 맞추기'}
            title={fitMode === 'fit' ? '원본 크기로 보기' : '화면에 맞추기'}
            onClick={toggleFitMode}
          >
            {fitMode === 'fit' ? <Expand size={13} /> : <Shrink size={13} />}
            <span className="@max-[390px]:hidden">{fitMode === 'fit' ? '원본 크기' : '맞춤'}</span>
          </button>
          {isTransformed && (
            <button
              type="button"
              className={toolBtn(false)}
              aria-label="보기 초기화"
              title="보기 초기화"
              onClick={resetView}
            >
              <RotateCcw size={13} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            className={toolBtn(isPinned)}
            aria-pressed={isPinned}
            aria-label="이미지 방향 고정"
            title="이미지 방향 고정"
            onClick={() => pin({ label: '이미지 방향', value: pinValue })}
          >
            <Pin size={13} />
            <span className="@max-[360px]:hidden">고정</span>
          </button>
          <button
            type="button"
            className={toolBtn(false)}
            aria-label="이미지 저장"
            title="이미지 저장"
            onClick={() =>
              downloadDataImage(
                current.src,
                safeMedia.length > 1 ? `${artifact.title}-${clampedIdx + 1}` : artifact.title,
              )
            }
          >
            <Download size={13} />
            <span className="@max-[430px]:hidden">저장</span>
          </button>
        </div>
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer pan/double-click canvas has dedicated zoom/reset toolbar buttons for keyboard users */}
      <div
        className={classNames(
          'relative flex flex-1 min-h-[200px] items-center justify-center overflow-hidden select-none',
          neutralCanvasClass,
          canPan && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        )}
        onDoubleClick={() => {
          if (zoom === 1 && fitMode === 'fit') {
            setZoom(2)
          } else {
            resetView()
          }
        }}
        onPointerDown={(e) => {
          if (!canPan) return
          setDragging(true)
          dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const start = dragStartRef.current
          if (!start) return
          setPan({
            x: start.panX + (e.clientX - start.x),
            y: start.panY + (e.clientY - start.y),
          })
        }}
        onPointerUp={(e) => {
          dragStartRef.current = null
          setDragging(false)
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId)
          }
        }}
        onPointerCancel={() => {
          dragStartRef.current = null
          setDragging(false)
        }}
      >
        <img
          src={current.src}
          alt={current.alt || artifact.title}
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget
            if (img.naturalWidth && img.naturalHeight) {
              setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight })
            }
          }}
          className={classNames(
            'block transition-transform duration-100 ease-out',
            fitMode === 'fit' ? 'max-h-full max-w-full object-contain' : 'max-w-none',
            dragging && 'transition-none',
          )}
          style={
            zoom !== 1 || pan.x !== 0 || pan.y !== 0
              ? { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }
              : undefined
          }
        />
        {canPan && (
          <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-neutral-900/70 px-2 py-0.5 text-[10px] font-medium text-white">
            <Maximize2 size={10} />
            드래그해 이동
          </span>
        )}
      </div>

      {safeMedia.length > 1 && (
        <div
          role="tablist"
          aria-label="이미지 목록"
          className="flex flex-none items-center gap-2 overflow-x-auto border-t border-line bg-soft px-2.5 py-2 [scrollbar-width:thin]"
        >
          {safeMedia.map((item, idx) => {
            const active = idx === clampedIdx
            return (
              <button
                key={idx}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`이미지 ${idx + 1}`}
                onClick={() => setActiveIdx(idx)}
                className={classNames(
                  'relative h-12 w-12 shrink-0 overflow-hidden rounded-sm border bg-neutral-100 dark:bg-neutral-900 transition-[border-color,box-shadow]',
                  active
                    ? 'border-accent ring-2 ring-accent/30'
                    : 'border-line opacity-75 hover:opacity-100 hover:border-edge-strong',
                )}
              >
                <img
                  src={item.src}
                  alt={item.alt || `이미지 ${idx + 1}`}
                  draggable={false}
                  className="h-full w-full object-cover"
                />
                <span className="absolute right-0.5 bottom-0.5 rounded-xs bg-neutral-900/75 px-1 text-[9px] font-bold text-white tabular-nums">
                  {idx + 1}
                </span>
              </button>
            )
          })}
        </div>
      )}

      <div className="flex flex-none flex-col gap-1 border-t border-line bg-panel px-3 py-2 text-xs text-muted">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {width && height ? (
              <span className="rounded-xs bg-inset px-1.5 py-0.5 text-[11px] font-semibold text-body tabular-nums">
                {width} × {height}
              </span>
            ) : null}
            {safeMedia.length > 1 && (
              <span className="text-[11px] font-medium text-muted tabular-nums">
                {clampedIdx + 1} / {safeMedia.length}
              </span>
            )}
            {blockedCount > 0 && (
              <span className="text-[11px] font-medium text-caution">
                안전하지 않은 이미지 {blockedCount}개 차단됨
              </span>
            )}
          </div>
          {caption && caption.length > 90 && (
            <button
              type="button"
              className="text-[11px] font-semibold text-link hover:underline shrink-0"
              onClick={() => setPromptExpanded((v) => !v)}
            >
              {promptExpanded ? '접기' : '프롬프트 전체'}
            </button>
          )}
        </div>
        {caption && (
          <p
            title={caption}
            className={classNames('text-xs leading-relaxed text-body', !promptExpanded && 'line-clamp-2')}
          >
            {caption}
          </p>
        )}
      </div>
    </div>
  )
}
