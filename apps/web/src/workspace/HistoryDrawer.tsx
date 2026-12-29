import { memo } from 'react'
import { FolderGit2, X } from 'lucide-react'
import { actions, formats, type Round } from '@idk/contracts'
import { classNames, clean, relative } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'

type Props = {
  rounds: Round[]
  activeId?: string
  hasSource: boolean
  hasActiveRound: boolean
  onClose: () => void
  onOpenSource: () => void
  onSelectRound: (roundId: string) => void
}

export const HistoryDrawer = memo(function HistoryDrawer({
  rounds,
  activeId,
  hasSource,
  hasActiveRound,
  onClose,
  onOpenSource,
  onSelectRound,
}: Props) {
  return (
    <>
      <button
        type="button"
        className="absolute inset-0 z-8 bg-ink/15 dark:bg-black/45"
        aria-label="이력 닫기"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="탐색 이력"
        className="history absolute inset-y-0 left-0 z-9 flex flex-col gap-1.5 w-[min(310px,88vw)] min-w-0 min-h-0 overflow-auto overscroll-contain [scrollbar-width:thin] bg-panel border-r border-line p-3.5 shadow-pop"
      >
        <div className="flex items-center justify-between gap-2 pb-1">
          <h2 className="text-[15px] font-semibold text-ink">탐색 이력</h2>
          <button
            type="button"
            className={ui.iconBtnSm}
            aria-label="이력 접기"
            title="이력 접기"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
        <button type="button" className={btn('secondary', 'sm', 'w-full my-1')} onClick={onOpenSource}>
          <FolderGit2 size={15} />
          {hasSource ? '소스 변경' : '소스 연결'}
        </button>
        {rounds
          .map((r, i) => (
            <button
              type="button"
              className={classNames(
                'w-full text-left px-3 py-2.5 rounded-md border transition-colors',
                r.id === activeId
                  ? 'bg-accent-soft border-accent-edge/60 text-ink'
                  : 'bg-transparent border-transparent hover:bg-surface-hover text-ink',
              )}
              key={r.id}
              onClick={() => onSelectRound(r.id)}
            >
              <small className="block text-xs text-muted">
                {i + 1} · {actions[r.action]}　{formats[r.format]}
              </small>
              <strong className="block my-1 text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                {clean(r.change || r.goal || '남긴 요소로 탐색', 62)}
              </strong>
              <small className="block text-xs text-muted">
                {r.candidates.length}개 후보 · {relative(r.createdAt)}
              </small>
            </button>
          ))
          .reverse()}
        {!hasActiveRound && (
          <p className="text-[13px] text-muted leading-relaxed">
            탐색을 시작하면 이전 결과를 여기서 다시 열 수 있습니다.
          </p>
        )}
      </div>
    </>
  )
})
