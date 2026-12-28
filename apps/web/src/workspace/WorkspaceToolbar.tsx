import { memo } from 'react'
import {
  ChevronDown,
  CodeXml,
  Columns2,
  Eye,
  History,
  Lightbulb,
  Merge,
  MessageCircle,
  Pin,
  RotateCcw,
  Scale,
  Shuffle,
  Workflow,
} from 'lucide-react'
import { classNames, IconButton, Menu } from '../common.tsx'
import type { Request } from '../Composer.tsx'

export const viewNames = { compare: '비교', pairs: '둘씩 고르기', map: '탐색 지도', build: '개발' }
export type View = keyof typeof viewNames

const viewItems = [
  ['compare', Columns2],
  ['pairs', Scale],
  ['map', Workflow],
  ['build', CodeXml],
] as const

export const DiscoveryActions = memo(function DiscoveryActions({
  hasRound,
  allRejected,
  pinnedCount,
  onGenerate,
}: {
  hasRound: boolean
  allRejected: boolean
  pinnedCount: number
  onGenerate: (request: Request) => void
}) {
  return (
    <div className="discovery-actions">
      {hasRound && (
        <>
          <button
            className={classNames('ghost', 'small', allRejected && 'again')}
            onClick={() => onGenerate({ action: 'other' })}
          >
            <Shuffle size={15} />
            다른 거
          </button>
          <Menu
            align="end"
            trigger={
              <button aria-label="다시 탐색하는 방법" className="icon-btn">
                <ChevronDown />
              </button>
            }
            options={[
              {
                label: '이것만 유지',
                icon: <Pin />,
                detail: '고른 요소만 다음 탐색에 남깁니다.',
                run: () => onGenerate({ action: 'keep' }),
              },
              {
                label: '전제부터 다시',
                icon: <Lightbulb />,
                detail: '문제 자체를 다르게 정의합니다.',
                run: () => onGenerate({ action: 'rethink' }),
              },
              {
                label: '처음부터 다시',
                icon: <RotateCcw />,
                detail: '새 목표로 시작하고 이력은 보존합니다.',
                run: () => onGenerate({ action: 'reset', format: 'idea' }),
              },
            ]}
          />
          {pinnedCount >= 2 && (
            <button className="primary small" onClick={() => onGenerate({ action: 'mix' })}>
              <Merge size={15} />
              조합 <span>{pinnedCount}</span>
            </button>
          )}
        </>
      )}
    </div>
  )
})

type Props = {
  view: View
  history: boolean
  aside: boolean
  mobile: boolean
  blind: boolean
  hasRound: boolean
  canPair: boolean
  allRejected: boolean
  pinnedCount: number
  pinCount: number
  onToggleHistory: () => void
  onSelectView: (v: View) => void
  onReveal: () => void
  onToggleAside: () => void
  onGenerate: (request: Request) => void
}

export const WorkspaceToolbar = memo(function WorkspaceToolbar({
  view,
  history,
  aside,
  mobile,
  blind,
  hasRound,
  canPair,
  allRejected,
  pinnedCount,
  pinCount,
  onToggleHistory,
  onSelectView,
  onReveal,
  onToggleAside,
  onGenerate,
}: Props) {
  return (
    <div className="studio-tools">
      <div className="inline">
        <IconButton
          label="탐색 이력"
          aria-pressed={history}
          className={history ? 'active' : ''}
          onClick={onToggleHistory}
        >
          <History />
        </IconButton>
        <div className="seg">
          {viewItems.map(([v, Icon]) => (
            <button
              key={v}
              aria-label={viewNames[v]}
              aria-pressed={v === view}
              disabled={(v === 'map' && !hasRound) || (v === 'pairs' && !canPair)}
              title={v === 'pairs' ? '결과가 두 개 이상일 때 모델을 가리고 비교합니다.' : viewNames[v]}
              onClick={() => onSelectView(v)}
            >
              <Icon size={15} />
              <span>{viewNames[v]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="inline">
        {!mobile && view !== 'pairs' && (
          <DiscoveryActions
            hasRound={hasRound}
            allRejected={allRejected}
            pinnedCount={pinnedCount}
            onGenerate={onGenerate}
          />
        )}
        {blind && view !== 'pairs' && (
          <button className="ghost small" onClick={onReveal}>
            <Eye size={15} />
            {!mobile && '모델 공개'}
          </button>
        )}
        <button
          aria-label="의견과 고정"
          className={classNames('ghost small', aside && 'active')}
          aria-pressed={aside}
          onClick={onToggleAside}
        >
          <MessageCircle size={16} />
          {!mobile ? '의견과 고정' : ''}
          {!!pinCount && <b>{pinCount}</b>}
        </button>
      </div>
    </div>
  )
})
