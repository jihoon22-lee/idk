import { memo } from 'react'
import { FolderGit2, X } from 'lucide-react'
import { actions, formats, type Round } from '@idk/contracts'
import { clean, IconButton, relative } from '../common.tsx'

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
      <button className="history-overlay" aria-label="이력 닫기" onClick={onClose} />
      <aside className="history">
        <div className="row">
          <h2>탐색 이력</h2>
          <IconButton label="이력 접기" onClick={onClose}>
            <X />
          </IconButton>
        </div>
        <button className="secondary small" onClick={onOpenSource}>
          <FolderGit2 size={15} />
          {hasSource ? '소스 변경' : '소스 연결'}
        </button>
        {rounds
          .map((r, i) => (
            <button
              className={r.id === activeId ? 'here' : ''}
              key={r.id}
              onClick={() => onSelectRound(r.id)}
            >
              <small>
                {i + 1} · {actions[r.action]}　{formats[r.format]}
              </small>
              <strong>{clean(r.change || r.goal || '남긴 요소로 탐색', 62)}</strong>
              <small>
                {r.candidates.length}개 후보 · {relative(r.createdAt)}
              </small>
            </button>
          ))
          .reverse()}
        {!hasActiveRound && <p className="sub">탐색을 시작하면 이전 결과를 여기서 다시 열 수 있습니다.</p>}
      </aside>
    </>
  )
})
