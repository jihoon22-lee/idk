import type { ComponentProps, ReactNode } from 'react'

/**
 * Shared Tailwind v4 design-system class recipes and primitive components for idk v0.3.0.
 */
export const ui = {
  // Buttons
  btnBase:
    'inline-flex items-center justify-center gap-1.5 rounded-sm font-semibold whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-150 select-none',
  btnMd: 'min-h-9 px-3.5 text-sm',
  btnSm: 'min-h-8 px-2.5 text-[13px]',
  btnPrimary:
    'bg-solid text-white border border-transparent hover:bg-solid-hover shadow-xs disabled:opacity-50',
  btnSecondary:
    'bg-panel text-ink border border-edge hover:bg-surface-hover hover:border-edge-strong disabled:opacity-50',
  btnGhost:
    'bg-transparent text-body border border-transparent hover:bg-surface-hover hover:text-ink disabled:opacity-50',
  btnDanger:
    'bg-error-bg text-error border border-error/25 hover:bg-error-solid hover:text-white disabled:opacity-50',
  btnDark:
    'bg-dark-btn text-dark-btn-ink border border-transparent hover:bg-dark-btn-hover disabled:opacity-50',
  iconBtn:
    'inline-grid place-items-center min-h-9 min-w-9 rounded-sm border border-transparent bg-transparent text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-link',
  iconBtnSm:
    'inline-grid place-items-center min-h-8 min-w-8 rounded-sm border border-transparent bg-transparent text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-link',

  // Segmented controls
  segTrack: 'inline-flex items-center gap-0.5 rounded-md bg-inset p-[3px] border border-line/60',
  segItem:
    'inline-flex items-center justify-center gap-1.5 min-h-8 rounded-sm px-2.5 text-[13px] font-medium text-muted transition-colors duration-150 hover:text-ink aria-pressed:bg-panel aria-pressed:text-ink aria-pressed:font-semibold aria-pressed:shadow-xs dark:aria-pressed:bg-surface-hover',

  // Inputs & Fields (16px on small viewports prevents iOS Safari zoom)
  input:
    'w-full rounded-sm border border-control-edge/65 bg-panel px-3 py-2 text-base sm:text-sm text-ink placeholder:text-muted/80 transition-colors duration-150 hover:border-control-edge focus:border-accent',
  select:
    'rounded-sm border border-control-edge/65 bg-panel px-2.5 py-1.5 text-base sm:text-[13px] text-ink transition-colors duration-150 hover:border-control-edge focus:border-accent',

  // Semantic Pills / Badges
  pillBase:
    'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap',
  pillNeutral: 'bg-inset text-body',
  pillGood: 'bg-good-bg text-good',
  pillCaution: 'bg-caution-bg text-caution',
  pillError: 'bg-error-bg text-error',
  pillAccent: 'bg-accent-soft text-link',

  // Alerts & Surfaces
  card: 'rounded-lg border border-line bg-panel shadow-card',
  notice: 'flex items-start gap-2 rounded-md border border-line bg-soft px-3.5 py-2.5 text-[13px] text-body',
  noticeError:
    'flex items-start gap-2 rounded-md border border-error/30 bg-error-bg px-3.5 py-2.5 text-[13px] text-error',
  noticeCaution:
    'flex items-start gap-2 rounded-md border border-caution/30 bg-caution-bg px-3.5 py-2.5 text-[13px] text-caution',
  noticeGood:
    'flex items-start gap-2 rounded-md border border-good/30 bg-good-bg px-3.5 py-2.5 text-[13px] text-good',
  formError: 'mt-1.5 text-[13px] font-medium text-error',
} as const

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dark'
export type ButtonSize = 'md' | 'sm'
export type BadgeTone = 'neutral' | 'good' | 'caution' | 'error' | 'accent'

export function btn(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', extra = ''): string {
  const v =
    variant === 'primary'
      ? ui.btnPrimary
      : variant === 'ghost'
        ? ui.btnGhost
        : variant === 'danger'
          ? ui.btnDanger
          : variant === 'dark'
            ? ui.btnDark
            : ui.btnSecondary
  const s = size === 'sm' ? ui.btnSm : ui.btnMd
  return `${ui.btnBase} ${s} ${v}${extra ? ' ' + extra : ''}`
}

/** Respect OS reduced-motion preference before smooth programmatic scrolls. */
export function scrollBehavior(): ScrollBehavior {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return 'auto'
  }
  return 'smooth'
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  type = 'button',
  ...rest
}: ComponentProps<'button'> & {
  variant?: ButtonVariant
  size?: ButtonSize
}) {
  return <button type={type} className={btn(variant, size, className)} {...rest} />
}

export function Badge({
  tone = 'neutral',
  className = '',
  children,
}: {
  tone?: BadgeTone
  className?: string
  children: ReactNode
}) {
  const toneCls =
    tone === 'good'
      ? ui.pillGood
      : tone === 'caution'
        ? ui.pillCaution
        : tone === 'error'
          ? ui.pillError
          : tone === 'accent'
            ? ui.pillAccent
            : ui.pillNeutral
  return <span className={`${ui.pillBase} ${toneCls}${className ? ' ' + className : ''}`}>{children}</span>
}

export function Notice({
  tone = 'neutral',
  role,
  className = '',
  children,
}: {
  tone?: 'neutral' | 'good' | 'caution' | 'error'
  role?: ComponentProps<'div'>['role']
  className?: string
  children: ReactNode
}) {
  const cls =
    tone === 'good'
      ? ui.noticeGood
      : tone === 'caution'
        ? ui.noticeCaution
        : tone === 'error'
          ? ui.noticeError
          : ui.notice
  return (
    <div role={role} className={`${cls}${className ? ' ' + className : ''}`}>
      {children}
    </div>
  )
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  className = '',
  children,
}: {
  label: string
  htmlFor?: string
  hint?: string
  error?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className={`flex flex-1 min-w-0 flex-col gap-1.5 text-[13px] font-semibold text-ink ${className}`}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && !error && <small className="font-normal text-xs text-muted">{hint}</small>}
      {error && <span className={ui.formError}>{error}</span>}
    </div>
  )
}

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
}: {
  label: string
  value: T
  options: readonly { value: T; label: string; icon?: ReactNode; disabled?: boolean }[]
  onChange: (next: T) => void
  className?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`${ui.segTrack}${className ? ' ' + className : ''}`}>
      {options.map((opt) => {
        const checked = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={checked}
            disabled={opt.disabled}
            tabIndex={checked ? 0 : -1}
            className={`${ui.segItem} aria-checked:bg-panel aria-checked:text-ink aria-checked:font-semibold aria-checked:shadow-xs dark:aria-checked:bg-surface-hover`}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
              e.preventDefault()
              const enabled = options.filter((o) => !o.disabled)
              if (enabled.length < 2) return
              const cur = enabled.findIndex((o) => o.value === opt.value)
              const delta = e.key === 'ArrowRight' ? 1 : -1
              const nextOpt = enabled[(cur + delta + enabled.length) % enabled.length]
              if (nextOpt) {
                onChange(nextOpt.value)
                const buttons =
                  e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
                if (buttons) {
                  const target = Array.from(buttons).find((_, bIdx) => enabled[bIdx]?.value === nextOpt.value)
                  target?.focus()
                }
              }
            }}
          >
            {opt.icon}
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
