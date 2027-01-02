import { useEffect, useRef, useState } from 'react'
import { Box, Power } from 'lucide-react'
import { btn, ui } from './ui/primitives.tsx'

// Track at most 1 active WebContainer preview instance at a time (LRU teardown).
let activeTeardown: (() => void) | null = null

/**
 * Opt-in WebContainers preview host (loads ONLY inside isolated COOP/COEP /api/webcontainer-shell).
 * Main origin headers stay untouched so OpenRouter OAuth popups continue working.
 */
export default function WebContainerPreview({ files }: { files: Record<string, string> }) {
  const [mounted, setMounted] = useState(false)
  const [status, setStatus] = useState('대기 중')
  const frameRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    if (!mounted) return
    const stop = () => {
      setMounted(false)
      setStatus('종료됨')
    }
    if (activeTeardown && activeTeardown !== stop) activeTeardown()
    activeTeardown = stop
    return () => {
      if (activeTeardown === stop) activeTeardown = null
    }
  }, [mounted])

  useEffect(() => {
    if (!mounted) return
    function onMsg(e: MessageEvent) {
      if (e.source !== frameRef.current?.contentWindow) return
      if (e.data?.type === 'wc:shell-ready') {
        const safeFiles = Object.fromEntries(
          Object.entries(files).filter(
            ([k]) => !k.startsWith('/') && !k.includes('..') && !k.startsWith('.env'),
          ),
        )
        frameRef.current?.contentWindow?.postMessage({ type: 'wc:mount', files: safeFiles }, '*')
        setStatus('마운트 요청 전송됨')
      } else if (e.data?.type === 'wc:ready') {
        setStatus(`가상 파일 ${String(e.data.count ?? 0)}개 마운트됨`)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [mounted, files])

  if (!mounted) {
    return (
      <div className="flex flex-col items-start gap-2 rounded-md border border-line bg-soft p-4 text-xs">
        <div className="flex items-center gap-1.5 font-semibold text-ink">
          <Box size={14} className="text-accent" />
          브라우저 WebContainers 미리보기 (옵트인)
        </div>
        <p className="leading-relaxed text-body">
          전용 격리 셸(<code>/api/webcontainer-shell</code>)에서만 COOP/COEP를 적용해 실행합니다. 동시에 최대
          1개 인스턴스만 활성화됩니다.
        </p>
        <button type="button" className={btn('secondary', 'sm')} onClick={() => setMounted(true)}>
          격리 셸 열기
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-col flex-1 min-h-[280px] overflow-hidden rounded-md border border-line bg-panel">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-soft px-3 py-1.5 text-xs">
        <span className={ui.pillNeutral + ' ' + ui.pillBase}>{status}</span>
        <button
          type="button"
          className={btn('ghost', 'sm', '!min-h-6 !px-2 !text-xs')}
          onClick={() => setMounted(false)}
        >
          <Power size={12} />
          종료
        </button>
      </div>
      <iframe
        ref={frameRef}
        title="WebContainers 격리 미리보기"
        src="/api/webcontainer-shell"
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        className="w-full flex-1 border-0 min-h-[240px]"
      />
    </div>
  )
}
