import { useEffect, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { classNames, IconButton } from './common.tsx'
import { useApp } from './state.tsx'
import type { ToastItem, ToastTone } from './state/types.ts'

const toneClasses: Record<ToastTone, string> = {
  info: 'bg-dark-btn text-dark-btn-ink border border-transparent dark:bg-panel dark:text-ink dark:border-edge-strong',
  good: 'bg-good-bg text-good border border-good/30',
  warn: 'bg-caution-bg text-caution border border-caution/30',
  error: 'bg-error-bg text-error border border-error/30',
}

const actionClasses: Record<ToastTone, string> = {
  info: 'bg-white/15 hover:bg-white/25 text-current dark:bg-accent-soft dark:text-link dark:hover:bg-accent-edge/40',
  good: 'bg-good/15 hover:bg-good/25 text-good',
  warn: 'bg-caution/15 hover:bg-caution/25 text-caution',
  error: 'bg-error/15 hover:bg-error/25 text-error',
}

function ToneIcon({ tone }: { tone: ToastTone }) {
  if (tone === 'good') return <CheckCircle2 size={16} className="shrink-0" aria-hidden="true" />
  if (tone === 'warn') return <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
  if (tone === 'error') return <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
  return <Info size={16} className="shrink-0 opacity-85" aria-hidden="true" />
}

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
  const [paused, setPaused] = useState(false)
  const remainingRef = useRef(item.duration)
  const startedAtRef = useRef(Date.now())

  useEffect(() => {
    remainingRef.current = item.duration
    startedAtRef.current = Date.now()
  }, [item.id, item.duration])

  useEffect(() => {
    if (paused) return
    startedAtRef.current = Date.now()
    const timer = window.setTimeout(() => onDismiss(item.id), remainingRef.current)
    return () => window.clearTimeout(timer)
  }, [item.id, onDismiss, paused])

  function pause() {
    if (paused) return
    remainingRef.current = Math.max(400, remainingRef.current - (Date.now() - startedAtRef.current))
    setPaused(true)
  }

  function resume() {
    if (!paused) return
    startedAtRef.current = Date.now()
    setPaused(false)
  }

  return (
    <div
      className={classNames(
        'toast pointer-events-auto flex items-center gap-2.5 rounded-[14px] py-2.5 pr-2 pl-3.5 text-sm font-medium shadow-pop animate-[idk-slide-up_180ms_ease-out]',
        toneClasses[item.tone],
      )}
      style={{
        position: 'relative',
        left: 'auto',
        top: 'auto',
        bottom: 'auto',
        transform: 'none',
        pointerEvents: 'auto',
      }}
      role="status"
      aria-live={item.tone === 'error' ? 'assertive' : 'polite'}
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocus={pause}
      onBlur={resume}
    >
      <ToneIcon tone={item.tone} />
      <span className="min-w-0 flex-1 break-words leading-snug">{item.message}</span>
      {item.action && (
        <button
          type="button"
          className={classNames(
            'shrink-0 rounded-xs px-2.5 py-1 text-xs font-semibold transition-colors',
            actionClasses[item.tone],
          )}
          onClick={() => {
            const action = item.action
            onDismiss(item.id)
            action?.run()
          }}
        >
          {item.action.label}
        </button>
      )}
      <IconButton
        label="알림 닫기"
        className="shrink-0 h-7 w-7 min-h-7 min-w-7"
        onClick={() => onDismiss(item.id)}
      >
        <X size={14} />
      </IconButton>
    </div>
  )
}

export function ToastStack() {
  const app = useApp()
  if (!app.toasts.length) return null
  return (
    <section
      className="pointer-events-none fixed bottom-6 left-1/2 z-[155] flex w-[min(94vw,640px)] -translate-x-1/2 flex-col items-center gap-2 max-[640px]:bottom-3.5 [.workspace:has(.pair-picker)_&]:top-2 [.workspace:has(.pair-picker)_&]:bottom-auto"
      aria-label="알림 목록"
    >
      {app.toasts.map((item) => (
        <ToastCard key={item.id} item={item} onDismiss={app.dismissToast} />
      ))}
    </section>
  )
}
