import { useState } from 'react'
import { AlertTriangle, CheckCircle2, HelpCircle, Wrench, XCircle } from 'lucide-react'
import type { PinStatus } from '@idk/contracts/lite'
import { classNames } from '../common.tsx'

const statusMeta: Record<PinStatus['status'], { label: string; cls: string; Icon: typeof CheckCircle2 }> = {
  verified: { label: '확인됨', cls: 'bg-good-bg text-good', Icon: CheckCircle2 },
  repaired: { label: '자동 복원', cls: 'bg-accent-soft text-link', Icon: Wrench },
  unverified: { label: '직접 확인', cls: 'bg-caution-bg text-caution', Icon: HelpCircle },
  violated: { label: '누락됨', cls: 'bg-error-bg text-error', Icon: XCircle },
}

export function PinStatusBadge({ statuses, compact = false }: { statuses?: PinStatus[]; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!statuses?.length) return null

  const verified = statuses.filter((s) => s.status === 'verified').length
  const repaired = statuses.filter((s) => s.status === 'repaired').length
  const unverified = statuses.filter((s) => s.status === 'unverified').length
  const violated = statuses.filter((s) => s.status === 'violated').length

  const summary =
    violated > 0
      ? `고정 ${violated}건 확인 필요`
      : repaired > 0
        ? `고정 자동 복원 ${repaired}건`
        : unverified > 0
          ? `고정 ${verified}/${statuses.length} · 직접 확인 ${unverified}`
          : `고정 ${verified}/${statuses.length} 확인`

  const toneCls =
    violated > 0
      ? 'bg-error-bg text-error border-error/25'
      : unverified > 0
        ? 'bg-caution-bg text-caution border-caution/25'
        : repaired > 0
          ? 'bg-accent-soft text-link border-accent-edge/60'
          : 'bg-good-bg text-good border-good/25'

  const SummaryIcon =
    violated > 0 ? XCircle : unverified > 0 ? AlertTriangle : repaired > 0 ? Wrench : CheckCircle2

  if (!compact) {
    return (
      <div className="rounded-sm border border-line bg-soft p-2.5 text-xs">
        <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-ink">
          <SummaryIcon size={13} />
          <span>{summary}</span>
        </div>
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {statuses.map((item) => {
            const meta = statusMeta[item.status]
            const ItemIcon = meta.Icon
            return (
              <li key={item.id} className="flex items-start justify-between gap-2 text-body">
                <span className="min-w-0 flex-1 break-words">
                  <strong className="font-semibold text-ink">{item.label}</strong>
                  {item.detail ? <span className="ml-1 text-muted">· {item.detail}</span> : null}
                </span>
                <span
                  className={classNames(
                    'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold',
                    meta.cls,
                  )}
                >
                  <ItemIcon size={11} />
                  {meta.label}
                </span>
              </li>
            )
          })}
        </ul>
      </div>
    )
  }

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-expanded={open}
        aria-label={summary}
        title={summary}
        className={classNames(
          'inline-flex min-h-6 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-opacity hover:opacity-90',
          toneCls,
        )}
        onClick={() => setOpen((v) => !v)}
      >
        <SummaryIcon size={12} />
        <span className="@max-[420px]:hidden">{summary}</span>
      </button>
      {open && (
        <div
          role="region"
          aria-label="고정 조건 검증 상세"
          className="absolute right-0 top-full z-[var(--z-pop)] mt-1.5 w-[min(300px,80vw)] rounded-md border border-edge bg-panel p-2.5 text-xs shadow-pop"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-line pb-1.5">
            <strong className="font-semibold text-ink">{summary}</strong>
            <button
              type="button"
              className="text-[11px] font-medium text-muted hover:text-ink"
              onClick={() => setOpen(false)}
            >
              닫기
            </button>
          </div>
          <ul className="m-0 flex max-h-48 list-none flex-col gap-1.5 overflow-auto p-0 [scrollbar-width:thin]">
            {statuses.map((item) => {
              const meta = statusMeta[item.status]
              const ItemIcon = meta.Icon
              return (
                <li key={item.id} className="flex items-start justify-between gap-2 text-body">
                  <span className="min-w-0 flex-1 break-words">
                    <strong className="font-semibold text-ink">{item.label}</strong>
                    {item.detail ? <span className="block text-[11px] text-muted">{item.detail}</span> : null}
                  </span>
                  <span
                    className={classNames(
                      'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
                      meta.cls,
                    )}
                  >
                    <ItemIcon size={10} />
                    {meta.label}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
