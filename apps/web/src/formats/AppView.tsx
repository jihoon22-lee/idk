import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Layers, Pin, ShieldCheck } from 'lucide-react'
import type { Artifact, Constraint, McpAppManifest, Workspace } from '@idk/contracts/lite'
import { btn, ui } from '../ui/primitives.tsx'
import { A2UIRenderer } from './a2ui/A2UIRenderer.tsx'

function McpAppFrame({
  manifest,
  html,
  onAction,
}: {
  manifest: McpAppManifest
  html: string
  onAction?: (name: string, payload: Record<string, unknown>) => void
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const [height, setHeight] = useState(manifest.preferredHeight ?? 420)
  const [error, setError] = useState('')
  const actionRef = useRef(onAction)
  actionRef.current = onAction

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.source !== frameRef.current?.contentWindow || e.origin !== 'null') return
      const data = e.data
      if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') return
      if (data.method === 'ui/shell-ready') {
        setReady(true)
        return
      }
      if (data.method === 'ui/resize' && typeof data.params?.height === 'number') {
        setHeight(Math.max(120, Math.min(4000, Math.round(data.params.height))))
        return
      }
      if (data.method === 'ui/error' && typeof data.params?.message === 'string') {
        setError(data.params.message.slice(0, 400))
        return
      }
      if (data.method === 'ui/action' && typeof data.params?.name === 'string') {
        actionRef.current?.(data.params.name, (data.params.payload as Record<string, unknown>) ?? {})
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  useEffect(() => {
    if (!ready || !frameRef.current?.contentWindow) return
    frameRef.current.contentWindow.postMessage(
      {
        type: 'mcp:load',
        html,
        declaredActions: manifest.declaredActions.map((a) => a.name),
      },
      '*',
    )
    frameRef.current.contentWindow.postMessage(
      {
        jsonrpc: '2.0',
        method: 'ui/initialize',
        params: { capabilities: manifest.capabilities, state: 'default' },
      },
      '*',
    )
  }, [ready, html, manifest])

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-auto">
      {error && (
        <div role="alert" className={ui.noticeError + ' m-2 text-xs'}>
          <AlertTriangle size={14} className="shrink-0" />
          <span className="truncate">{error}</span>
        </div>
      )}
      <iframe
        ref={frameRef}
        title="MCP 앱 미리보기"
        src="/api/mcp-app-shell"
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        style={{ height, width: '100%', border: 0, display: 'block' }}
      />
    </div>
  )
}

export default function AppView({
  artifact,
  pin,
}: {
  artifact: Artifact
  state: Workspace
  pin: (value: Omit<Constraint, 'id'>) => void
}) {
  const [picking, setPicking] = useState(false)
  const [actionLog, setActionLog] = useState('')
  const appData = artifact.app

  if (!appData) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">
        표시할 인터랙티브 앱 데이터가 없습니다.
      </div>
    )
  }

  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0 bg-panel">
      <div className="flex flex-none items-center justify-between gap-2 border-b border-line bg-soft px-3 py-1.5 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-body">
          {appData.mode === 'a2ui' ? (
            <>
              <ShieldCheck size={14} className="text-good" />
              선언적 앱 (A2UI · 스크립트 없음)
            </>
          ) : (
            <>
              <Layers size={14} className="text-accent" />
              MCP App (격리 샌드박스)
            </>
          )}
        </span>
        {appData.mode === 'a2ui' && (
          <button
            type="button"
            className={btn(
              'ghost',
              'sm',
              '!min-h-7 !px-2 !text-xs aria-pressed:bg-accent-soft aria-pressed:text-link',
            )}
            aria-pressed={picking}
            onClick={() => setPicking((v) => !v)}
          >
            <Pin size={13} />
            {picking ? '고정 취소' : '컴포넌트 고정'}
          </button>
        )}
      </div>
      {appData.mode === 'a2ui' ? (
        <A2UIRenderer
          doc={appData}
          picking={picking}
          onPinNode={(p) => {
            setPicking(false)
            pin(p)
          }}
          onAction={(name) => setActionLog(name)}
        />
      ) : (
        <McpAppFrame
          manifest={appData}
          html={artifact.files[appData.entryHtml] ?? ''}
          onAction={(name) => setActionLog(name)}
        />
      )}
      {actionLog && (
        <div className="flex-none border-t border-line bg-soft/60 px-3 py-1 text-[11px] text-muted">
          액션 이벤트: <span className="font-mono text-ink">{actionLog}</span>
        </div>
      )}
    </div>
  )
}
