import { Check, Sparkles, Upload, X } from 'lucide-react'
import type { PreferenceHypothesis } from '@idk/contracts/lite'
import { classNames } from './common.tsx'
import { btn, ui } from './ui/primitives.tsx'

/**
 * Transparent Preference Hypothesis Card.
 * Strictly distinguishes AI guesses from user decisions — hypotheses are NEVER injected
 * into prompts unless the user explicitly clicks [이 회차만 적용] or [장기 선호로 승격].
 */
export default function HypothesisCard({
  hypothesis,
  onResolve,
  busy = false,
}: {
  hypothesis: PreferenceHypothesis
  onResolve: (id: string, status: 'accepted_round' | 'promoted_long_term' | 'dismissed') => void
  busy?: boolean
}) {
  const confidenceLabel =
    hypothesis.evidence.confidence === 'high'
      ? '높음'
      : hypothesis.evidence.confidence === 'medium'
        ? '중간'
        : '낮음'

  return (
    <article
      aria-label="AI 추정 선호 가설"
      className="flex flex-col gap-2.5 rounded-md border border-caution/35 bg-caution-bg/40 p-3.5 text-xs"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-caution">
          <Sparkles size={14} />
          AI 가설 · 사용자 확정 아님
        </span>
        <span className={classNames(ui.pillBase, ui.pillNeutral)}>신뢰도 {confidenceLabel}</span>
      </header>
      <p className="text-[13px] font-medium leading-relaxed text-ink">{hypothesis.statement}</p>
      {(hypothesis.evidence.noteQuotes.length > 0 || hypothesis.evidence.pairAnswerIndices.length > 0) && (
        <div className="rounded-sm border border-line bg-panel/80 px-2.5 py-2 text-[11px] text-body">
          <strong className="font-semibold text-muted">추적 근거</strong>
          {hypothesis.evidence.pairAnswerIndices.length > 0 && (
            <span className="ml-2 tabular-nums text-muted">
              비교 #{hypothesis.evidence.pairAnswerIndices.map((i) => i + 1).join(', #')}
            </span>
          )}
          {hypothesis.evidence.noteQuotes.length > 0 && (
            <ul className="mt-1 list-disc pl-4 space-y-0.5">
              {hypothesis.evidence.noteQuotes.slice(0, 3).map((q, i) => (
                <li key={i}>“{q}”</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {hypothesis.status === 'pending' ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            type="button"
            className={btn('secondary', 'sm', '!min-h-7 !text-xs')}
            disabled={busy}
            onClick={() => onResolve(hypothesis.id, 'accepted_round')}
          >
            <Check size={13} />이 회차만 적용
          </button>
          <button
            type="button"
            className={btn('primary', 'sm', '!min-h-7 !text-xs')}
            disabled={busy}
            onClick={() => onResolve(hypothesis.id, 'promoted_long_term')}
          >
            <Upload size={13} />
            장기 선호로 승격
          </button>
          <button
            type="button"
            className={btn('ghost', 'sm', '!min-h-7 !text-xs text-muted')}
            disabled={busy}
            onClick={() => onResolve(hypothesis.id, 'dismissed')}
          >
            <X size={13} />
            무시
          </button>
        </div>
      ) : (
        <p className="text-[11px] font-semibold text-muted">
          처리됨:{' '}
          {hypothesis.status === 'accepted_round'
            ? '이 회차만 적용'
            : hypothesis.status === 'promoted_long_term'
              ? '장기 선호로 승격됨'
              : '무시됨'}
        </p>
      )}
    </article>
  )
}
