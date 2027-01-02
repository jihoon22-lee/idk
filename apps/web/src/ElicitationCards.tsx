import { useState } from 'react'
import { Check, SkipForward, Sparkles } from 'lucide-react'
import type { ElicitationForm } from '@idk/contracts/lite'
import { classNames } from './common.tsx'
import { btn } from './ui/primitives.tsx'

/**
 * Opt-in visual elicitation pre-round cards (2–3 choices per question).
 * Selections apply strictly to the current round — never silently promoted to long-term preferences.
 */
export default function ElicitationCards({
  form,
  onSubmit,
  onSkip,
  disabled = false,
}: {
  form: ElicitationForm
  onSubmit: (selections: Record<string, string[]>) => void
  onSkip: () => void
  disabled?: boolean
}) {
  const [selections, setSelections] = useState<Record<string, string[]>>({})

  function toggleOption(questionId: string, optionId: string, kind: 'single' | 'multi') {
    setSelections((prev) => {
      const current = prev[questionId] ?? []
      if (kind === 'single') {
        return { ...prev, [questionId]: current.includes(optionId) ? [] : [optionId] }
      }
      return {
        ...prev,
        [questionId]: current.includes(optionId)
          ? current.filter((x) => x !== optionId)
          : [...current, optionId],
      }
    })
  }

  const answeredCount = form.questions.filter((q) => (selections[q.id]?.length ?? 0) > 0).length

  return (
    <section
      aria-label="사전 선택 질문"
      className="flex flex-col gap-4 rounded-lg border border-accent-edge bg-panel p-4 shadow-card"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles size={16} className="text-accent shrink-0" />
          <div>
            <h3 className="text-sm font-bold text-ink">방향을 좁히기 위한 짧은 선택</h3>
            <p className="text-xs text-muted">이번 회차에만 반영되며 장기 선호로 자동 저장되지 않습니다.</p>
          </div>
        </div>
        <button type="button" className={btn('ghost', 'sm')} disabled={disabled} onClick={onSkip}>
          <SkipForward size={14} />
          건너뛰고 바로 생성
        </button>
      </header>
      <div className="flex flex-col gap-4">
        {form.questions.map((q) => {
          const picked = selections[q.id] ?? []
          return (
            <fieldset key={q.id} className="flex flex-col gap-2 border-0 p-0 m-0">
              <legend className="text-[13px] font-semibold text-ink mb-1">{q.prompt}</legend>
              <div
                className={classNames(
                  'grid gap-2.5',
                  q.options.length === 2 ? 'grid-cols-2' : 'grid-cols-3',
                  'max-[640px]:grid-cols-1',
                )}
              >
                {q.options.map((opt) => {
                  const selected = picked.includes(opt.id)
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={selected}
                      disabled={disabled}
                      onClick={() => toggleOption(q.id, opt.id, q.kind)}
                      className={classNames(
                        'relative flex flex-col gap-1.5 rounded-md border p-3 text-left transition-colors',
                        selected
                          ? 'border-accent bg-accent-soft text-ink shadow-card'
                          : 'border-line bg-soft text-body hover:border-edge-strong hover:bg-surface-hover',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <strong className="text-[13px] font-semibold text-ink">{opt.title}</strong>
                        <span
                          className={classNames(
                            'grid h-4 w-4 shrink-0 place-items-center rounded-full border',
                            selected ? 'border-accent bg-accent text-white' : 'border-edge bg-panel',
                          )}
                        >
                          {selected && <Check size={10} />}
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-body">{opt.summary}</p>
                      {opt.tradeoff && <span className="text-[11px] text-muted">참고: {opt.tradeoff}</span>}
                    </button>
                  )
                })}
              </div>
            </fieldset>
          )
        })}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
        <span className="text-xs text-muted tabular-nums">
          {answeredCount} / {form.questions.length}개 응답됨
        </span>
        <button
          type="button"
          className={btn('primary', 'sm')}
          disabled={disabled || answeredCount === 0}
          onClick={() => onSubmit(selections)}
        >
          선택 반영해 계속
        </button>
      </div>
    </section>
  )
}
