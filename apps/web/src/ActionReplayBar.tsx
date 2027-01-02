import { Circle, Play, RotateCcw, Square } from 'lucide-react'
import type { ReplayStep } from '@idk/contracts/lite'
import { classNames } from './common.tsx'
import { btn } from './ui/primitives.tsx'

export type ReplayStepResult = { id: string; ok: boolean }

/**
 * Synchronized Action Replay control bar.
 * Records safe user interactions (password & cc-* fields are stripped inside preview.ts)
 * and replays them deterministically across sibling candidate previews.
 */
export default function ActionReplayBar({
  recording,
  steps,
  results,
  onToggleRecord,
  onReplay,
  onClear,
}: {
  recording: boolean
  steps: ReplayStep[]
  results?: ReplayStepResult[]
  onToggleRecord: () => void
  onReplay: () => void
  onClear: () => void
}) {
  const resultMap = new Map((results ?? []).map((r) => [r.id, r.ok]))

  return (
    <div
      role="region"
      aria-label="액션 리플레이"
      className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-soft px-3 py-1.5 text-xs"
    >
      <button
        type="button"
        aria-pressed={recording}
        className={btn(recording ? 'danger' : 'secondary', 'sm', '!min-h-7 !px-2.5 !text-xs')}
        onClick={onToggleRecord}
      >
        {recording ? <Square size={12} /> : <Circle size={12} className="fill-error text-error" />}
        {recording ? '녹화 중지' : '조작 녹화'}
      </button>
      <button
        type="button"
        className={btn('primary', 'sm', '!min-h-7 !px-2.5 !text-xs')}
        disabled={recording || steps.length === 0}
        onClick={onReplay}
      >
        <Play size={12} />
        다른 후보에도 재생
      </button>
      {steps.length > 0 && (
        <button
          type="button"
          className={btn('ghost', 'sm', '!min-h-7 !px-2 !text-xs text-muted')}
          aria-label="녹화 초기화"
          onClick={onClear}
        >
          <RotateCcw size={12} />
          초기화
        </button>
      )}
      <span className="text-muted tabular-nums">{steps.length} / 100 스텝</span>
      {steps.length > 0 && (
        <div role="group" className="flex items-center gap-1" aria-label="스텝별 재생 결과">
          {steps.slice(0, 20).map((s) => {
            const ok = resultMap.get(s.id)
            return (
              <span
                key={s.id}
                title={`${s.kind}${s.selector ? ` · ${s.selector}` : ''}`}
                className={classNames(
                  'inline-block h-2 w-2 rounded-full',
                  ok === true ? 'bg-good' : ok === false ? 'bg-error' : 'bg-muted/50',
                )}
              />
            )
          })}
        </div>
      )}
      <span className="ml-auto text-[11px] text-muted">비밀번호·결제 필드는 기록하지 않습니다.</span>
    </div>
  )
}
