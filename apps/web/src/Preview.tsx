import { useEffect, useRef, useState } from 'react'
import {
  Monitor,
  Tablet,
  Smartphone,
  RefreshCw,
  MousePointer2,
  Pin,
  Pencil,
  Maximize2,
  Minimize2,
} from 'lucide-react'
import { classNames } from './common.tsx'
import type { ElementPin } from '@idk/contracts'

type Props = {
  html: string
  onPick?: (value: ElementPin) => void
  width?: number
  state?: string
  pick?: boolean
  specific?: boolean
}
export function PreviewFrame({
  html,
  onPick,
  width = 0,
  state = 'default',
  pick = false,
  specific = false,
}: Props) {
  const parent = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const [size, resize] = useState({ width: 600, height: 480 })
  const [ready, update] = useState(0)
  const loaded = () => update(1)
  useEffect(() => {
    const el = parent.current!
    const obs = new ResizeObserver((e) => {
      const { width, height } = e[0].contentRect
      resize({ width, height })
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [])
  useEffect(() => {
    function msg(e: MessageEvent) {
      if (e.source !== frame.current?.contentWindow || e.origin !== 'null') return
      if (e.data?.type === 'idk:ready') loaded()
      if (
        pick &&
        onPick &&
        e.data?.type === 'idk:element' &&
        typeof e.data.selector === 'string' &&
        typeof e.data.html === 'string'
      ) {
        onPick({
          selector: e.data.selector.slice(0, 1200),
          html: e.data.html.slice(0, 15000),
          file: 'index.html',
        })
      }
    }
    window.addEventListener('message', msg)
    return () => window.removeEventListener('message', msg)
  }, [pick, onPick])
  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage({ type: 'idk:load', html }, '*')
  }, [html, ready])
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: 'idk:pick', active: pick, specific }, '*')
    frame.current?.contentWindow?.postMessage({ type: 'idk:state', state }, '*')
  }, [state, html, pick, specific, ready])
  const viewport = width || size.width
  const scale = Math.min(1, Math.max(0.01, size.width / Math.max(1, viewport)))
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
    'inline-grid place-items-center min-h-8 min-w-8 @max-[340px]:min-w-[26px] @max-[340px]:w-[26px] rounded-xs border border-transparent transition-colors shrink-0',
    active ? 'bg-accent-soft text-link' : 'text-muted hover:bg-surface-hover hover:text-ink',
  )

export default function Preview({
  html,
  onSelect,
  onEdit,
  expand,
  full = false,
}: {
  html: string
  onSelect: (el: ElementPin) => void
  onEdit?: (el: ElementPin) => void
  expand?: () => void
  full?: boolean
}) {
  const [width, setWidth] = useState(0)
  const [stage, setStage] = useState('default')
  const [pick, picking] = useState<'pin' | 'edit'>()
  const [iteration, startOver] = useState(0)
  return (
    <div className="@container flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden relative">
      <div className="preview-tools flex items-center justify-between flex-none min-w-0 gap-1.5 @max-[340px]:gap-0.5 px-2.5 py-1 @max-[340px]:px-1.5 bg-soft border-b border-line">
        <div className="flex items-center gap-0.5 min-w-0">
          {(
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
              onClick={() => setWidth(n)}
            >
              <I size={15} />
            </button>
          ))}
        </div>
        <div className="flex items-center gap-0.5 min-w-0">
          <select
            className="w-auto min-h-8 max-w-[82px] @max-[340px]:max-w-[66px] rounded-xs border border-transparent bg-transparent px-1.5 @max-[340px]:px-1 py-1 text-xs text-body cursor-pointer hover:bg-surface-hover hover:text-ink focus:border-accent"
            value={stage}
            aria-label="미리보기 상태"
            title="상태 전환을 지원하는 시안에 적용됩니다."
            onChange={(e) => setStage(e.target.value)}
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
      {pick && (
        <p className="pointer-events-none absolute top-12 left-1/2 -translate-x-1/2 z-3 inline-flex items-center gap-1.5 rounded-full bg-solid px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap shadow-pop">
          <Pin size={13} />
          {pick === 'edit' ? '수정할' : '고정할'} 요소를 클릭하세요.
        </p>
      )}
      <PreviewFrame
        key={iteration}
        html={html}
        width={width}
        state={stage}
        pick={!!pick}
        specific={pick === 'edit'}
        onPick={(el) => {
          picking(undefined)
          if (pick === 'edit') onEdit?.(el)
          else onSelect(el)
        }}
      />
    </div>
  )
}
