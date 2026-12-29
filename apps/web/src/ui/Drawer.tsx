import type { ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { classNames } from '../common.tsx'

type Side = 'left' | 'right' | 'bottom'

const sideClasses: Record<Side, string> = {
  left: 'fixed inset-y-0 left-0 w-[min(310px,88vw)] border-r border-line',
  right: 'fixed inset-y-0 right-0 w-[min(370px,94vw)] border-l border-line',
  bottom: 'fixed inset-x-0 bottom-0 max-h-[85dvh] rounded-t-lg border-t border-line',
}

/**
 * Accessible slide-over Drawer powered by Radix Dialog.
 * Guarantees focus trap, background inertness, Escape handling, and return focus.
 */
export function Drawer({
  open,
  onClose,
  title,
  side = 'left',
  className = '',
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  side?: Side
  className?: string
  children: ReactNode
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[var(--z-drawer-backdrop)] bg-[var(--idk-scrim)] backdrop-blur-[2px] animate-[idk-fade_150ms_ease-out]" />
        <Dialog.Content
          aria-label={title}
          aria-describedby={undefined}
          className={classNames(
            'z-[var(--z-drawer)] flex min-h-0 min-w-0 flex-col bg-panel shadow-modal outline-none animate-[idk-fade_150ms_ease-out]',
            sideClasses[side],
            className,
          )}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/**
 * Accessible fullscreen Dialog (e.g. PresentationMode) layered strictly below ConfirmHost (--z-fullscreen: 60 < --z-confirm: 70).
 */
export function FullscreenDialog({
  open,
  onClose,
  title,
  className = '',
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  className?: string
  children: ReactNode
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[var(--z-fullscreen)] bg-backdrop/96 backdrop-blur-xs animate-[idk-fade_150ms_ease-out]" />
        <Dialog.Content
          aria-label={title}
          aria-describedby={undefined}
          className={classNames(
            'fixed inset-0 z-[var(--z-fullscreen)] flex flex-col bg-backdrop/96 p-4 backdrop-blur-xs outline-none sm:p-6',
            className,
          )}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
