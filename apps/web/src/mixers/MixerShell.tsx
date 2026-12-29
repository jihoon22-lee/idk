import type { ReactNode } from 'react'
import { Modal } from '../common.tsx'
import { btn } from '../ui/primitives.tsx'

/**
 * Unified modal shell for all deterministic multimodal mixers.
 * Keeps title, description, cross-round slot, status bar, and primary actions consistent.
 */
export function MixerShell({
  title,
  description,
  onClose,
  headerExtra,
  toolbar,
  statusLeft,
  statusRight,
  onReview,
  reviewLabel = 'AI로 다시 다듬기',
  onSave,
  saveLabel = '새 버전으로 저장',
  saveDisabled = false,
  saving = false,
  children,
}: {
  title: string
  description?: string
  onClose: () => void
  headerExtra?: ReactNode
  toolbar?: ReactNode
  statusLeft?: ReactNode
  statusRight?: ReactNode
  onReview?: () => void
  reviewLabel?: string
  onSave: () => void
  saveLabel?: string
  saveDisabled?: boolean
  saving?: boolean
  children: ReactNode
}) {
  return (
    <Modal
      title={title}
      description={description}
      wide
      close={onClose}
      contentClassName="w-[min(1180px,96vw)] h-[min(860px,92dvh)]"
      bodyClassName="flex flex-1 min-h-0 flex-col gap-3 pb-5"
    >
      {headerExtra}
      {toolbar}
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted" role="status">
          {statusLeft}
          {statusRight}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {onReview && (
            <button type="button" className={btn('ghost', 'sm')} disabled={saving} onClick={onReview}>
              {reviewLabel}
            </button>
          )}
          <button
            type="button"
            className={btn('primary', 'sm')}
            disabled={saveDisabled || saving}
            onClick={onSave}
          >
            {saving ? '저장 중…' : saveLabel}
          </button>
        </div>
      </div>
    </Modal>
  )
}
