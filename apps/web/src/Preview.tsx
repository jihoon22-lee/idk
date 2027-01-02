import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Monitor,
  Tablet,
  Smartphone,
  RefreshCw,
  MousePointer2,
  Pin,
  Pencil,
  Maximize2,
  Minimize2,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { classNames } from './common.tsx'
import { sanitizeElementHtml } from './lib/sanitize.ts'
import type { ElementPin, ReplayStep } from '@idk/contracts'

export type HoverInfo = {
  tag: string
  selector: string
  text: string
}

type Props = {
  html: string
  onPick?: (value: ElementPin) => void
  onScale?: (scale: number) => void
  onError?: (message: string) => void
  onHover?: (info: HoverInfo | null) => void
  onReplayStep?: (step: ReplayStep) => void
  onReplayResult?: (results: Array<{ id: string; ok: boolean }>) => void
  width?: number
  state?: string
  pick?: boolean
  specific?: boolean
  recording?: boolean
  replaySteps?: ReplayStep[]
  replaySeq?: number
}

export function PreviewFrame({
  html,
  onPick,
  onScale,
  onError,
  onHover,
  onReplayStep,
  onReplayResult,
  width = 0,
  state = 'default',
  pick = false,
  specific = false,
  recording = false,
  replaySteps,
  replaySeq = 0,
}: Props) {
  const parent = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const [size, resize] = useState({ width: 600, height: 480 })
  const [ready, update] = useState(0)
  const lastZoom = useRef(-1)
  const loaded = () => update(1)
  const callbacksRef = useRef({ onPick, onError, onHover, onReplayStep, onReplayResult })
  callbacksRef.current = { onPick, onError, onHover, onReplayStep, onReplayResult }

  useEffect(() => {
    const el = parent.current!
    let raf = 0
    let pending: { width: number; height: number } | null = null
    const obs = new ResizeObserver((e) => {
      const { width, height } = e[0].contentRect
      pending = { width, height }
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        if (pending) {
          resize(pending)
          pending = null
        }
      })
    })
    obs.observe(el)
    return () => {
      obs.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  useEffect(() => {
    function msg(e: MessageEvent) {
      if (e.source !== frame.current?.contentWindow || e.origin !== 'null') return
      if (e.data?.type === 'idk:ready') update(1)
      const { onPick: handlePick, onError: handleError, onHover: handleHover } = callbacksRef.current
      if (
        pick &&
        handlePick &&
        e.data?.type === 'idk:element' &&
        typeof e.data.selector === 'string' &&
        typeof e.data.html === 'string'
      ) {
        handlePick({
          selector: e.data.selector.slice(0, 1200),
          html: sanitizeElementHtml(e.data.html.slice(0, 15000)),
          file: 'index.html',
        })
      }
      if (
        pick &&
        handleHover &&
        e.data?.type === 'idk:hover' &&
        typeof e.data.tag === 'string' &&
        typeof e.data.selector === 'string'
      ) {
        if (!e.data.tag) handleHover(null)
        else
          handleHover({
            tag: e.data.tag.slice(0, 40),
            selector: e.data.selector.slice(0, 1200),
            text: typeof e.data.text === 'string' ? e.data.text.slice(0, 120) : '',
          })
      }
      if (handleError && e.data?.type === 'idk:error' && typeof e.data.message === 'string') {
        handleError(e.data.message.slice(0, 400))
      }
      const { onReplayStep: handleStep, onReplayResult: handleReplayResult } = callbacksRef.current
      if (
        handleStep &&
        e.data?.type === 'idk:replay-step' &&
        e.data.step &&
        typeof e.data.step === 'object'
      ) {
        handleStep(e.data.step as ReplayStep)
      }
      if (handleReplayResult && e.data?.type === 'idk:replay-result' && Array.isArray(e.data.results)) {
        handleReplayResult(e.data.results as Array<{ id: string; ok: boolean }>)
      }
    }
    window.addEventListener('message', msg)
    return () => window.removeEventListener('message', msg)
  }, [pick])

  useEffect(() => {
    if (!pick) callbacksRef.current.onHover?.(null)
  }, [pick])

  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage({ type: 'idk:load', html }, '*')
  }, [html, ready])

  useEffect(() => {
    if (!ready) return
    void html
    frame.current?.contentWindow?.postMessage({ type: 'idk:pick', active: pick, specific }, '*')
    frame.current?.contentWindow?.postMessage({ type: 'idk:state', state }, '*')
  }, [state, html, pick, specific, ready])

  useEffect(() => {
    if (!ready) return
    frame.current?.contentWindow?.postMessage({ type: 'idk:record', active: recording }, '*')
  }, [recording, ready])

  useEffect(() => {
    if (!ready || !replaySeq || !replaySteps?.length) return
    frame.current?.contentWindow?.postMessage({ type: 'idk:replay', steps: replaySteps }, '*')
  }, [replaySeq, replaySteps, ready])

  const viewport = width || size.width
  const scale = Math.min(1, Math.max(0.01, size.width / Math.max(1, viewport)))

  useEffect(() => {
    const pct = Math.round(scale * 100)
    if (pct !== lastZoom.current) {
      lastZoom.current = pct
      onScale?.(scale)
    }
  }, [scale, onScale])

  return (
    <div className="preview-frame relative flex-1 min-w-0 min-h-0 h-full overflow-hidden" ref={parent}>
      <iframe
        title="결과 미리보기"
        ref={frame}
        src="/api/preview-shell"
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        onLoad={loaded}
        style={{
          height: Math.floor(size.height / scale),
          width: viewport,
          transform: 'scale(' + scale + ')',
          left: Math.max(0, (size.width - viewport * scale) / 2),
        }}
      />
    </div>
  )
}

const toolBtn = (active: boolean) =>
  classNames(
    'inline-grid place-items-center min-h-8 min-w-8 @max-[380px]:min-w-7 @max-[380px]:w-7 @max-[340px]:min-w-[26px] @max-[340px]:w-[26px] rounded-xs border border-transparent transition-colors shrink-0',
    active ? 'bg-accent-soft text-link' : 'text-muted hover:bg-surface-hover hover:text-ink',
  )

const presetWidths = [0, 1440, 768, 390] as const

export default function Preview({
  html,
  onSelect,
  onEdit,
  expand,
  full = false,
  syncWidth,
  onSyncWidth,
  syncStage,
  onSyncStage,
}: {
  html: string
  onSelect: (el: ElementPin) => void
  onEdit?: (el: ElementPin) => void
  expand?: () => void
  full?: boolean
  syncWidth?: number
  onSyncWidth?: (w: number) => void
  syncStage?: string
  onSyncStage?: (s: string) => void
}) {
  const [localWidth, setLocalWidth] = useState(0)
  const [localStage, setLocalStage] = useState('default')
  const [pick, picking] = useState<'pin' | 'edit'>()
  const [iteration, startOver] = useState(0)
  const [scale, setScale] = useState(1)
  const [customOpen, setCustomOpen] = useState(false)
  const [customInput, setCustomInput] = useState('1024')
  const [runtimeError, setRuntimeError] = useState<{ count: number; latest: string; dismissed: boolean }>({
    count: 0,
    latest: '',
    dismissed: false,
  })
  const [hoverInfo, setHoverInfo] = useState<HoverInfo | null>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const width = syncWidth !== undefined ? syncWidth : localWidth
  const stage = syncStage !== undefined ? syncStage : localStage
  const isCustomWidth = width > 0 && !(presetWidths as readonly number[]).includes(width)
  const zoomPct = Math.round(scale * 100)

  useEffect(() => {
    if (syncWidth !== undefined) setLocalWidth(syncWidth)
  }, [syncWidth])

  useEffect(() => {
    if (syncStage !== undefined) setLocalStage(syncStage)
  }, [syncStage])

  useEffect(() => {
    void html
    void iteration
    setRuntimeError({ count: 0, latest: '', dismissed: false })
    setHoverInfo(null)
  }, [html, iteration])

  useEffect(() => {
    if (!pick) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        picking(undefined)
        setHoverInfo(null)
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [pick])

  useEffect(() => {
    if (!customOpen) return
    function onDown(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) setCustomOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setCustomOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [customOpen])

  function applyWidth(next: number) {
    setLocalWidth(next)
    onSyncWidth?.(next)
  }

  function applyStage(next: string) {
    setLocalStage(next)
    onSyncStage?.(next)
  }

  const isSyncedViewport = syncWidth !== undefined && syncStage !== undefined

  return (
    <div className="@container flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden relative">
      <div className="preview-tools flex items-center justify-between flex-none min-w-0 gap-1.5 @max-[340px]:gap-0.5 px-2.5 py-1 @max-[340px]:px-1.5 bg-soft border-b border-line">
        <div className="flex items-center gap-0.5 min-w-0">
          {!isSyncedViewport &&
            (
              [
                [0, Maximize2, '맞춤'],
                [1440, Monitor, '데스크톱 1440'],
                [768, Tablet, '태블릿 768'],
                [390, Smartphone, '모바일 390'],
              ] as const
            ).map(([n, I, label]) => (
              <button
                type="button"
                key={n}
                aria-label={label}
                title={label}
                aria-pressed={width === n}
                className={toolBtn(width === n)}
                onClick={() => {
                  applyWidth(n)
                  setCustomOpen(false)
                }}
              >
                <I size={15} />
              </button>
            ))}
          {!isSyncedViewport && (
            <button
              type="button"
              aria-label="사용자 지정 너비"
              title={isCustomWidth ? `사용자 지정 너비 (${width}px)` : '사용자 지정 너비 (320–1920px)'}
              aria-pressed={isCustomWidth || customOpen}
              className={classNames(toolBtn(isCustomWidth || customOpen), '@max-[360px]:hidden')}
              onClick={() => {
                setCustomInput(String(width >= 320 && width <= 1920 ? width : 1024))
                setCustomOpen((open) => !open)
              }}
            >
              <SlidersHorizontal size={14} />
            </button>
          )}
          {isSyncedViewport && (
            <span className="px-1 text-[11px] font-medium text-muted tabular-nums">
              {width ? `${width}px` : '맞춤'}
            </span>
          )}
          {scale < 0.99 && (
            <span
              className="@max-[380px]:hidden ml-1 shrink-0 rounded-xs bg-inset px-1.5 py-0.5 text-[11px] font-semibold text-muted tabular-nums"
              title={`현재 배율 ${zoomPct}% (${width}px)`}
            >
              {zoomPct}%
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5 min-w-0">
          <select
            className="w-auto min-h-8 max-w-[82px] @max-[380px]:max-w-[68px] @max-[340px]:max-w-[64px] rounded-xs border border-transparent bg-transparent px-1.5 @max-[340px]:px-1 py-1 text-xs text-body cursor-pointer hover:bg-surface-hover hover:text-ink focus:border-accent"
            value={stage}
            aria-label="미리보기 상태"
            title="상태 전환을 지원하는 시안에 적용됩니다."
            onChange={(e) => applyStage(e.target.value)}
          >
            <option value="default">기본</option>
            <option value="loading">로딩</option>
            <option value="empty">빈 상태</option>
            <option value="error">오류</option>
            <option value="long">긴 글</option>
          </select>
          <button
            type="button"
            className={toolBtn(false)}
            aria-label="미리보기 다시 열기"
            title="미리보기 다시 열기"
            onClick={() => startOver((v) => v + 1)}
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            className={toolBtn(pick === 'pin')}
            aria-label="화면 요소 고정"
            title="화면 요소 고정"
            aria-pressed={pick === 'pin'}
            onClick={() => picking(pick === 'pin' ? undefined : 'pin')}
          >
            <MousePointer2 size={15} />
          </button>
          {onEdit && (
            <button
              type="button"
              className={toolBtn(pick === 'edit')}
              aria-label="화면 일부 수정"
              title="화면 일부 수정"
              aria-pressed={pick === 'edit'}
              onClick={() => picking(pick === 'edit' ? undefined : 'edit')}
            >
              <Pencil size={15} />
            </button>
          )}
          {expand && (
            <button
              type="button"
              className={toolBtn(false)}
              aria-label={full ? '비교 화면으로' : '크게 보기'}
              title={full ? '비교 화면으로' : '크게 보기'}
              onClick={expand}
            >
              {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          )}
        </div>
      </div>
      {customOpen && (
        <div
          ref={popoverRef}
          className="absolute top-11 left-2.5 z-10 w-[216px] rounded-md border border-edge bg-panel p-2.5 shadow-pop"
        >
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const parsed = Math.round(Number(customInput))
              if (Number.isFinite(parsed)) {
                const clamped = Math.min(1920, Math.max(320, parsed))
                applyWidth(clamped)
                setCustomInput(String(clamped))
                setCustomOpen(false)
              }
            }}
          >
            <label className="text-xs font-semibold text-body">
              사용자 지정 너비 (320–1920px)
              <input
                type="number"
                min={320}
                max={1920}
                step={10}
                autoFocus
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                className="mt-1 w-full rounded-xs border border-edge bg-surface px-2.5 py-1.5 text-xs text-ink tabular-nums"
              />
            </label>
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                className="rounded-xs px-2 py-1 text-xs font-medium text-muted hover:bg-surface-hover hover:text-ink"
                onClick={() => {
                  applyWidth(0)
                  setCustomOpen(false)
                }}
              >
                맞춤
              </button>
              <button
                type="submit"
                className="rounded-xs bg-solid px-2.5 py-1 text-xs font-semibold text-white hover:bg-solid-hover"
              >
                적용
              </button>
            </div>
          </form>
        </div>
      )}
      {runtimeError.count > 0 && !runtimeError.dismissed && (
        <div
          role="alert"
          className="flex items-center gap-2 flex-none px-2.5 py-1.5 bg-error-bg border-b border-error/25 text-xs text-error"
        >
          <AlertTriangle size={14} className="shrink-0" />
          <span className="flex-1 min-w-0 truncate" title={runtimeError.latest}>
            실행 오류{runtimeError.count > 1 ? ` (${runtimeError.count})` : ''}: {runtimeError.latest}
          </span>
          <button
            type="button"
            className="inline-grid h-6 w-6 shrink-0 place-items-center rounded-xs text-error hover:bg-error/15"
            aria-label="오류 배너 닫기"
            title="오류 배너 닫기"
            onClick={() => setRuntimeError((prev) => ({ ...prev, dismissed: true }))}
          >
            <X size={13} />
          </button>
        </div>
      )}
      {pick && (
        <p className="pointer-events-none absolute top-12 left-1/2 -translate-x-1/2 z-3 inline-flex items-center gap-1.5 rounded-full bg-solid px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap shadow-pop">
          <Pin size={13} />
          {pick === 'edit' ? '수정할' : '고정할'} 요소를 클릭하세요.
        </p>
      )}
      {pick && hoverInfo?.tag && (
        <div className="pointer-events-none absolute bottom-2.5 inset-x-2.5 z-3 flex justify-center">
          <span className="inline-flex items-center gap-1.5 max-w-full rounded-sm border border-edge bg-panel/95 px-2.5 py-1 text-[11px] font-mono text-ink shadow-pop backdrop-blur-xs">
            <strong className="shrink-0 font-semibold text-link">{hoverInfo.tag}</strong>
            <span className="text-muted">·</span>
            <span className="truncate text-body">{hoverInfo.selector}</span>
            {hoverInfo.text && (
              <>
                <span className="shrink-0 text-muted">·</span>
                <span className="max-w-[140px] truncate font-sans text-muted">{hoverInfo.text}</span>
              </>
            )}
          </span>
        </div>
      )}
      <PreviewFrame
        key={iteration}
        html={html}
        width={width}
        state={stage}
        pick={!!pick}
        specific={pick === 'edit'}
        onScale={setScale}
        onHover={setHoverInfo}
        onError={(latest) =>
          setRuntimeError((prev) => ({
            count: prev.count + 1,
            latest,
            dismissed: false,
          }))
        }
        onPick={(el) => {
          picking(undefined)
          setHoverInfo(null)
          if (pick === 'edit') onEdit?.(el)
          else onSelect(el)
        }}
      />
    </div>
  )
}
