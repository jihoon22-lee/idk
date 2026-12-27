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
import { IconButton } from './common.tsx'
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
    <div className="preview-frame" ref={parent}>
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
    <div className="preview">
      <div className="preview-tools">
        <div className="inline">
          {(
            [
              [0, Maximize2, '맞춤'],
              [1440, Monitor, '데스크톱 1440'],
              [768, Tablet, '태블릿 768'],
              [390, Smartphone, '모바일 390'],
            ] as const
          ).map(([n, I, label]) => (
            <IconButton
              label={label}
              key={n}
              className={width === n ? 'active' : ''}
              onClick={() => setWidth(n)}
            >
              <I size={15} />
            </IconButton>
          ))}
        </div>
        <div className="inline">
          <select
            className="flat-select preview-state"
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
          <IconButton label="미리보기 다시 열기" onClick={() => startOver((v) => v + 1)}>
            <RefreshCw size={14} />
          </IconButton>
          <IconButton
            label="화면 요소 고정"
            className={pick === 'pin' ? 'active' : ''}
            aria-pressed={pick === 'pin'}
            onClick={() => picking(pick === 'pin' ? undefined : 'pin')}
          >
            <MousePointer2 size={16} />
          </IconButton>
          {onEdit && (
            <IconButton
              label="화면 일부 수정"
              className={pick === 'edit' ? 'active' : ''}
              aria-pressed={pick === 'edit'}
              onClick={() => picking(pick === 'edit' ? undefined : 'edit')}
            >
              <Pencil size={15} />
            </IconButton>
          )}
          {expand && (
            <IconButton label={full ? '비교 화면으로' : '크게 보기'} onClick={expand}>
              {full ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          )}
        </div>
      </div>
      {pick && (
        <p className="pick-hint">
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
