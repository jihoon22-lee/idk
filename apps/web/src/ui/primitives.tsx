/**
 * Shared Tailwind v4 design-system class recipes for idk v0.2.0.
 * Consolidates formerly duplicated button, badge, segment, field, and alert styles
 * from style.css and build/build.css into one consistent token-backed vocabulary.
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
    'bg-error-bg text-error border border-error/25 hover:bg-error hover:text-white disabled:opacity-50',
  btnDark:
    'bg-dark-btn text-dark-btn-ink border border-transparent hover:bg-dark-btn-hover disabled:opacity-50',
  iconBtn:
    'inline-grid place-items-center min-h-9 min-w-9 rounded-sm border border-transparent bg-transparent text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-link',
  iconBtnSm:
    'inline-grid place-items-center min-h-8 min-w-8 rounded-sm border border-transparent bg-transparent text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-link',

  // Segmented controls (unifies .seg and .bld-segment with crisp dark-mode contrast)
  segTrack: 'inline-flex items-center gap-0.5 rounded-md bg-inset p-[3px] border border-line/60',
  segItem:
    'inline-flex items-center justify-center gap-1.5 min-h-8 rounded-sm px-2.5 text-[13px] font-medium text-muted transition-colors duration-150 hover:text-ink aria-pressed:bg-panel aria-pressed:text-ink aria-pressed:font-semibold aria-pressed:shadow-xs dark:aria-pressed:bg-surface-hover',

  // Inputs & Fields (16px on small viewports prevents iOS Safari zoom)
  input:
    'w-full rounded-sm border border-edge bg-panel px-3 py-2 text-base sm:text-sm text-ink placeholder:text-muted/80 transition-colors duration-150 hover:border-edge-strong focus:border-accent',
  select:
    'rounded-sm border border-edge bg-panel px-2.5 py-1.5 text-base sm:text-[13px] text-ink transition-colors duration-150 hover:border-edge-strong focus:border-accent',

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

export function btn(
  variant: 'primary' | 'secondary' | 'ghost' | 'danger' | 'dark' = 'secondary',
  size: 'md' | 'sm' = 'md',
  extra = '',
): string {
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
