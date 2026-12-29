import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Code2,
  Download,
  ImageDown,
  LoaderCircle,
  Pin,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Artifact, Constraint, DiagramData, Workspace } from '@idk/contracts'
import { useDark } from '../Appearance.tsx'
import { classNames, clean, Modal, saveFile, useLeaveWarning } from '../common.tsx'
import { askConfirm } from '../ConfirmDialog.tsx'
import { Prose } from '../Document.tsx'
import { buildIsolatedSvgDoc, sanitizeSvgMarkup, stripUnsafeMermaidDirectives } from '../lib/sanitize.ts'
import { useApp } from '../state.tsx'
import { btn, ui } from '../ui/primitives.tsx'

export function sanitizeDiagramSvg(rawSvg: string): string {
  return sanitizeSvgMarkup(rawSvg, { allowMermaidStyle: false })
}

let mermaidSeq = 0
let mermaidQueue: Promise<unknown> = Promise.resolve()
const MERMAID_SVG_CACHE_LIMIT = 24
const mermaidSvgCache = new Map<string, string>()

function getCachedMermaidSvg(key: string): string | undefined {
  const hit = mermaidSvgCache.get(key)
  if (hit === undefined) return undefined
  mermaidSvgCache.delete(key)
  mermaidSvgCache.set(key, hit)
  return hit
}

function setCachedMermaidSvg(key: string, svg: string) {
  mermaidSvgCache.delete(key)
  mermaidSvgCache.set(key, svg)
  if (mermaidSvgCache.size > MERMAID_SVG_CACHE_LIMIT) {
    const oldest = mermaidSvgCache.keys().next().value
    if (oldest !== undefined) mermaidSvgCache.delete(oldest)
  }
}

function renderMermaidSerialized(code: string, dark: boolean): Promise<string> {
  const cacheKey = `${dark ? '1' : '0'}:${code}`
  const cached = getCachedMermaidSvg(cacheKey)
  if (cached !== undefined) return Promise.resolve(cached)
  const run = async () => {
    const hit = getCachedMermaidSvg(cacheKey)
    if (hit !== undefined) return hit
    const safeCode = stripUnsafeMermaidDirectives(code)
    const { default: mermaid } = await import('mermaid')
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      maxTextSize: 50_000,
      maxEdges: 500,
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'themeCSS'],
      imageLabels: false,
      suppressErrorRendering: true,
      theme: dark ? 'dark' : 'default',
    })
    const id = `idk_mmd_${++mermaidSeq}`
    try {
      const rendered = await mermaid.render(id, safeCode)
      const sanitized = sanitizeSvgMarkup(rendered.svg, { allowMermaidStyle: true })
      if (sanitized.trim()) setCachedMermaidSvg(cacheKey, sanitized)
      return sanitized
    } finally {
      document.getElementById(id)?.remove()
      document.getElementById('d' + id)?.remove()
    }
  }
  const task = mermaidQueue.then(run, run)
  mermaidQueue = task.catch(() => {})
  return task
}

function useRenderedDiagram(diagram: DiagramData | undefined, dark: boolean) {
  const [svg, setSvg] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const diagramKind = diagram?.kind
  const diagramCode = diagram?.code
  useEffect(() => {
    let cancelled = false
    const code = diagramCode?.trim() ?? ''
    if (!diagramKind || !code) {
      setSvg('')
      setError('')
      setLoading(false)
      return
    }
    if (diagramKind === 'svg') {
      const sanitized = sanitizeDiagramSvg(code)
      if (!sanitized.trim()) {
        setSvg('')
        setError('안전한 SVG 요소가 포함되지 않았습니다.')
      } else {
        setSvg(sanitized)
        setError('')
      }
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    void renderMermaidSerialized(code, dark)
      .then((sanitized) => {
        if (cancelled) return
        if (!sanitized.trim()) {
          setSvg('')
          setError('렌더링된 다이어그램이 비어 있습니다.')
        } else {
          setSvg(sanitized)
          setError('')
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setSvg('')
        const msg = err instanceof Error ? err.message : 'Mermaid 구문을 해석하지 못했습니다.'
        setError(clean(msg, 280))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [diagramKind, diagramCode, dark])

  return { svg, error, loading }
}

async function exportSanitizedSvgAsPng(sanitizedSvg: string, filename: string, dark: boolean) {
  const parser = new DOMParser()
  const doc = parser.parseFromString(sanitizedSvg, 'image/svg+xml')
  const svgEl = doc.querySelector('svg')
  if (!svgEl) throw new Error('내보낼 SVG가 없습니다.')
  if (!svgEl.getAttribute('xmlns')) svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg')

  let width = parseFloat(svgEl.getAttribute('width') ?? '')
  let height = parseFloat(svgEl.getAttribute('height') ?? '')
  const viewBox = svgEl.getAttribute('viewBox')
  if ((!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) && viewBox) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3])) {
      width = parts[2]
      height = parts[3]
    }
  }
  if (!Number.isFinite(width) || width <= 0) width = 960
  if (!Number.isFinite(height) || height <= 0) height = 640
  width = Math.min(4096, Math.max(64, Math.ceil(width)))
  height = Math.min(4096, Math.max(64, Math.ceil(height)))
  svgEl.setAttribute('width', String(width))
  svgEl.setAttribute('height', String(height))

  const serialized = new XMLSerializer().serializeToString(svgEl)
  const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(svgBlob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('SVG 이미지를 변환하지 못했습니다.'))
      image.src = url
    })
    const scale = 2
    const canvas = document.createElement('canvas')
    canvas.width = Math.min(4096, width * scale)
    canvas.height = Math.min(4096, height * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('캔버스를 초기화하지 못했습니다.')
    ctx.fillStyle = dark ? '#191920' : '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!pngBlob) throw new Error('PNG 파일을 생성하지 못했습니다.')
    const bytes = new Uint8Array(await pngBlob.arrayBuffer())
    saveFile(`${filename}.png`, bytes, 'image/png')
  } finally {
    URL.revokeObjectURL(url)
  }
}

const toolBtn = (active = false) =>
  classNames(
    'inline-flex items-center justify-center gap-1 min-h-7.5 px-2 @max-[360px]:px-1.5 rounded-xs border border-transparent text-xs font-medium transition-colors shrink-0',
    active ? 'bg-accent-soft text-link font-semibold' : 'text-muted hover:bg-surface-hover hover:text-ink',
  )

function DiagramCodeEditor({
  artifact,
  initial,
  dark,
  close,
  onSave,
}: {
  artifact: Artifact
  initial: DiagramData
  dark: boolean
  close: () => void
  onSave?: (next: DiagramData) => void
}) {
  const [kind, setKind] = useState<DiagramData['kind']>(initial.kind)
  const [code, setCode] = useState(initial.code)
  const [debounced, setDebounced] = useState<DiagramData>(initial)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced({ kind, code }), 220)
    return () => window.clearTimeout(timer)
  }, [kind, code])

  const { svg, error, loading } = useRenderedDiagram(debounced, dark)
  const dirty = kind !== initial.kind || code !== initial.code
  useLeaveWarning(dirty)

  function commit() {
    if (!onSave || !code.trim()) return
    onSave({ kind, code })
    close()
  }

  async function requestClose() {
    if (
      !dirty ||
      (await askConfirm({
        title: '다이어그램 편집 닫기',
        message: '수정 중인 다이어그램 코드를 저장하지 않고 닫을까요?',
        confirmLabel: '저장하지 않고 닫기',
        danger: true,
      }))
    ) {
      close()
    }
  }

  return (
    <Modal
      title="다이어그램 코드 편집"
      description={
        onSave
          ? '코드를 수정하고 실시간 미리보기를 확인하세요. Ctrl/⌘+S로 새 버전을 저장합니다.'
          : '다이어그램 원문 코드와 실시간 렌더링 결과를 확인할 수 있습니다.'
      }
      wide
      contentClassName="w-[min(1060px,95vw)]"
      close={() => void requestClose()}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: container listens for Ctrl/Cmd+S shortcut bubbling from nested editor controls */}
      <div
        className="flex flex-col gap-3.5 min-w-0"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            commit()
          }
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={ui.segTrack} role="group" aria-label="다이어그램 형식">
            <button
              type="button"
              className={ui.segItem}
              aria-pressed={kind === 'mermaid'}
              onClick={() => setKind('mermaid')}
            >
              Mermaid
            </button>
            <button
              type="button"
              className={ui.segItem}
              aria-pressed={kind === 'svg'}
              onClick={() => setKind('svg')}
            >
              SVG
            </button>
          </div>
          {onSave && (
            <span className="hidden sm:inline-flex items-center gap-1 text-xs text-muted">
              저장 단축키
              <kbd className="rounded-xs border border-line bg-soft px-1.5 py-0.5 font-mono text-[11px] text-body">
                Ctrl/⌘+S
              </kbd>
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 min-w-0">
          <label className="flex flex-col gap-1.5 text-xs font-semibold text-ink min-w-0">
            코드 ({kind === 'mermaid' ? 'Mermaid' : 'SVG'})
            <textarea
              rows={15}
              maxLength={200_000}
              spellCheck={false}
              aria-label="다이어그램 코드"
              className={
                ui.input + ' min-h-[320px] font-mono text-[13px] font-normal leading-relaxed resize-y'
              }
              value={code}
              readOnly={!onSave}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <div className="flex flex-col gap-1.5 min-w-0">
            <span className="text-xs font-semibold text-ink">실시간 미리보기</span>
            <div className="relative flex min-h-[320px] max-h-[420px] flex-1 flex-col items-center justify-center overflow-auto rounded-md border border-line bg-surface p-4">
              {loading && (
                <div className="flex items-center gap-2 text-xs text-muted" role="status">
                  <LoaderCircle size={15} className="spin text-accent" />
                  렌더링 중…
                </div>
              )}
              {!loading && error && (
                <div
                  role="alert"
                  className="flex w-full items-start gap-2 rounded-md border border-error/30 bg-error-bg px-3 py-2.5 text-xs text-error"
                >
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 break-words">{error}</span>
                </div>
              )}
              {!loading && !error && svg && (
                <iframe
                  data-testid="diagram-frame"
                  title="다이어그램 실시간 미리보기"
                  sandbox=""
                  referrerPolicy="no-referrer"
                  srcDoc={buildIsolatedSvgDoc(svg, kind === 'mermaid' && dark)}
                  className="pointer-events-none block h-[300px] w-full border-0"
                />
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted">
            {onSave ? `원래 버전(${artifact.title})은 탐색 지도에 남습니다.` : '읽기 전용 보기'}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className={btn('ghost', 'sm')} onClick={() => void requestClose()}>
              닫기
            </button>
            {onSave && (
              <button type="button" className={btn('primary', 'sm')} disabled={!code.trim()} onClick={commit}>
                새 버전으로 저장
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}

export default function DiagramView({
  artifact,
  state,
  pin,
  onChange,
}: {
  artifact: Artifact
  state: Workspace
  pin: (value: Omit<Constraint, 'id'>) => void
  onChange?: (next: Artifact) => void
}) {
  const app = useApp()
  const dark = useDark()
  const diagram = artifact.diagram
  const { svg, error, loading } = useRenderedDiagram(diagram, dark)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [exportingPng, setExportingPng] = useState(false)
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)

  useEffect(() => {
    void artifact
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [artifact])

  if (!diagram || !diagram.code.trim()) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
        <AlertTriangle size={20} className="text-caution" />
        다이어그램 코드가 비어 있습니다.
      </div>
    )
  }

  const pinValue = clean(diagram.code.trim(), 16000)
  const isPinned = state.pins.some((p) => p.value === pinValue && !p.element)

  function stepZoom(delta: number) {
    setZoom((prev) => Math.max(0.25, Math.min(4, Math.round((prev + delta) * 100) / 100)))
  }

  function resetView() {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }

  async function savePng() {
    if (!svg || exportingPng) return
    setExportingPng(true)
    try {
      await exportSanitizedSvgAsPng(svg, artifact.title || 'diagram', diagram?.kind === 'mermaid' && dark)
    } catch (e) {
      app.notify(e instanceof Error ? e.message : 'PNG로 저장하지 못했습니다.')
    } finally {
      setExportingPng(false)
    }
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
          <span className="min-w-9 text-center text-[11px] font-semibold text-body tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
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
            className={toolBtn(false)}
            aria-label="초기화"
            title="확대·이동 초기화"
            disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
            onClick={resetView}
          >
            <RotateCcw size={13} />
            <span className="@max-[460px]:hidden">초기화</span>
          </button>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            className={toolBtn(editorOpen)}
            aria-label="코드 편집"
            title="코드 편집"
            onClick={() => setEditorOpen(true)}
          >
            <Code2 size={14} />
            <span className="@max-[420px]:hidden">코드 편집</span>
          </button>
          <button
            type="button"
            className={toolBtn(isPinned)}
            aria-pressed={isPinned}
            aria-label="요소 고정"
            title="다이어그램 구조 고정"
            onClick={() => pin({ label: '다이어그램 구조', value: pinValue })}
          >
            <Pin size={13} />
            <span className="@max-[480px]:hidden">요소 고정</span>
          </button>
          <button
            type="button"
            className={toolBtn(false)}
            aria-label="SVG 저장"
            title="SVG 저장"
            disabled={!svg}
            onClick={() =>
              svg && saveFile(`${artifact.title || 'diagram'}.svg`, svg, 'image/svg+xml;charset=utf-8')
            }
          >
            <Download size={13} />
            <span className="@max-[540px]:hidden">SVG 저장</span>
          </button>
          <button
            type="button"
            className={toolBtn(false)}
            aria-label="PNG 저장"
            title="PNG 저장"
            disabled={!svg || exportingPng}
            onClick={() => void savePng()}
          >
            <ImageDown size={13} />
            <span className="@max-[590px]:hidden">PNG 저장</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-error/25 bg-error-bg px-3 py-2 text-xs text-error"
        >
          <span className="flex min-w-0 flex-1 items-start gap-1.5">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span className="min-w-0 break-words">다이어그램 구문 오류: {error}</span>
          </span>
          <button
            type="button"
            className="shrink-0 rounded-xs border border-error/30 bg-panel px-2 py-1 text-[11px] font-semibold text-error hover:bg-surface-hover"
            onClick={() => setEditorOpen(true)}
          >
            코드 편집으로 수정
          </button>
        </div>
      )}

      <div
        className={classNames(
          'relative flex flex-1 min-h-[200px] items-center justify-center overflow-hidden bg-surface select-none',
          !error && svg && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        )}
        onPointerDown={(e) => {
          if (error || !svg) return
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
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted" role="status">
            <LoaderCircle size={18} className="spin text-accent" />
            다이어그램을 그리는 중…
          </div>
        ) : error ? (
          <pre className="m-3 max-h-full w-full overflow-auto rounded-md border border-line bg-soft p-3 font-mono text-xs leading-relaxed text-body select-text whitespace-pre-wrap break-words [scrollbar-width:thin]">
            {diagram.code}
          </pre>
        ) : (
          <div
            className={classNames(
              'flex h-full w-full items-center justify-center p-2',
              !dragging && 'transition-transform duration-100 ease-out',
            )}
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
          >
            <iframe
              data-testid="diagram-frame"
              title="다이어그램 미리보기"
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={buildIsolatedSvgDoc(svg, diagram.kind === 'mermaid' && dark)}
              className="pointer-events-none block h-full w-full border-0"
            />
          </div>
        )}
      </div>

      {artifact.markdown.trim() && (
        <details className="flex-none border-t border-line bg-panel px-3 py-2 text-xs">
          <summary className="cursor-pointer font-semibold text-muted hover:text-ink">
            다이어그램 설명 보기
          </summary>
          <div className="paper !m-0 !mt-2 !w-full max-h-[160px] max-w-none overflow-auto !p-0 !text-xs [scrollbar-width:thin]">
            <Prose text={artifact.markdown} />
          </div>
        </details>
      )}

      {editorOpen && (
        <DiagramCodeEditor
          artifact={artifact}
          initial={diagram}
          dark={dark}
          close={() => setEditorOpen(false)}
          onSave={onChange ? (nextDiagram) => onChange({ ...artifact, diagram: nextDiagram }) : undefined}
        />
      )}
    </div>
  )
}
