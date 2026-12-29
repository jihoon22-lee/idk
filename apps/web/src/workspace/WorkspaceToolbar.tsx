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
  Redo2,
  RotateCcw,
  Scale,
  Shuffle,
  Undo2,
  Workflow,
} from 'lucide-react'
import { classNames, Menu } from '../common.tsx'
import type { Request } from '../Composer.tsx'
import type { WorkspaceView } from '../state/types.ts'
import { btn, ui } from '../ui/primitives.tsx'

export const viewNames = { compare: '비교', pairs: '둘씩 고르기', map: '탐색 지도', build: '개발' }
export type View = WorkspaceView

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
    <div className="discovery-actions flex items-center gap-1 min-w-0 flex-none max-[780px]:bg-backdrop max-[780px]:px-3.5 max-[780px]:pt-1 max-[780px]:pb-2 max-[780px]:justify-center empty:hidden">
      {hasRound && (
        <>
          <button
            type="button"
            title="다른 방향으로 새로 탐색"
            className={btn(
              'ghost',
              'sm',
              classNames('px-2 lg:px-2.5', allRejected && 'text-link hover:text-link'),
            )}
            onClick={() => onGenerate({ action: 'other' })}
          >
            <Shuffle size={15} />
            다른 거
          </button>
          <Menu
            align="end"
            trigger={
              <button
                type="button"
                aria-label="다시 탐색하는 방법"
                title="다시 탐색하는 방법"
                className={ui.iconBtnSm + ' -ml-1'}
              >
                <ChevronDown size={16} />
              </button>
            }
            options={[
              {
                label: '이것만 유지',
                icon: <Pin size={16} />,
                detail: '고른 요소만 다음 탐색에 남깁니다.',
                run: () => onGenerate({ action: 'keep' }),
              },
              {
                label: '전제부터 다시',
                icon: <Lightbulb size={16} />,
                detail: '문제 자체를 다르게 정의합니다.',
                run: () => onGenerate({ action: 'rethink' }),
              },
              {
                label: '처음부터 다시',
                icon: <RotateCcw size={16} />,
                detail: '새 목표로 시작하고 이력은 보존합니다.',
                run: () => onGenerate({ action: 'reset', format: 'idea' }),
              },
            ]}
          />
          {pinnedCount >= 2 && (
            <button
              type="button"
              className={btn('primary', 'sm', 'primary ml-1 max-[780px]:ml-auto')}
              onClick={() => onGenerate({ action: 'mix' })}
            >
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
  canUndo?: boolean
  canRedo?: boolean
  onUndo?: () => void
  onRedo?: () => void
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
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onToggleHistory,
  onSelectView,
  onReveal,
  onToggleAside,
  onGenerate,
}: Props) {
  return (
    <div className="studio-tools flex items-center justify-between flex-none min-w-0 gap-2 max-[420px]:gap-1 px-3 lg:px-4.5 py-2 max-[780px]:px-2 max-[780px]:py-1.5 bg-surface border-b border-line">
      <div className="flex items-center gap-2 max-[780px]:gap-1 min-w-0">
        <button
          type="button"
          aria-label="탐색 이력"
          title="탐색 이력"
          aria-pressed={history}
          className={ui.iconBtnSm}
          onClick={onToggleHistory}
        >
          <History size={17} />
        </button>
        <div className={ui.segTrack}>
          {viewItems.map(([v, Icon]) => (
            <button
              key={v}
              type="button"
              className={classNames(
                ui.segItem,
                'px-2 lg:px-2.5 text-xs lg:text-[13px] max-[520px]:px-2 max-[420px]:px-1.5',
              )}
              aria-label={viewNames[v]}
              aria-pressed={v === view}
              disabled={(v === 'map' && !hasRound) || (v === 'pairs' && !canPair)}
              title={v === 'pairs' ? '결과가 두 개 이상일 때 모델을 가리고 비교합니다.' : viewNames[v]}
              onClick={() => onSelectView(v)}
            >
              <Icon size={15} className="shrink-0" />
              <span className={classNames(v !== view && 'max-[520px]:hidden', 'max-[420px]:hidden')}>
                {viewNames[v]}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-1.5 max-[420px]:gap-1 min-w-0">
        {(canUndo || canRedo) && (
          <div
            className="flex items-center gap-0.5 shrink-0"
            role="group"
            aria-label="실행 취소 및 다시 실행"
          >
            <button
              type="button"
              aria-label="실행 취소"
              title="실행 취소"
              disabled={!canUndo}
              className={ui.iconBtnSm + ' max-[420px]:min-w-7 max-[420px]:w-7'}
              onClick={onUndo}
            >
              <Undo2 size={15} />
            </button>
            <button
              type="button"
              aria-label="다시 실행"
              title="다시 실행"
              disabled={!canRedo}
              className={ui.iconBtnSm + ' max-[420px]:min-w-7 max-[420px]:w-7'}
              onClick={onRedo}
            >
              <Redo2 size={15} />
            </button>
          </div>
        )}
        {!mobile && view !== 'pairs' && (
          <DiscoveryActions
            hasRound={hasRound}
            allRejected={allRejected}
            pinnedCount={pinnedCount}
            onGenerate={onGenerate}
          />
        )}
        {blind && view !== 'pairs' && (
          <button
            type="button"
            className={btn('ghost', 'sm', 'px-2 lg:px-2.5')}
            title="모델 공개"
            aria-label="모델 공개"
            onClick={onReveal}
          >
            <Eye size={15} />
            {!mobile && <span className="max-[960px]:hidden">모델 공개</span>}
          </button>
        )}
        <button
          type="button"
          aria-label="의견과 고정"
          title="의견과 고정"
          className={btn(
            'ghost',
            'sm',
            classNames(
              'px-2 lg:px-2.5',
              aside && 'bg-accent-soft text-link hover:bg-accent-soft hover:text-link',
            ),
          )}
          aria-pressed={aside}
          onClick={onToggleAside}
        >
          <MessageCircle size={16} />
          {!mobile && <span>의견과 고정</span>}
          {!!pinCount && (
            <b className="rounded-xs bg-inset px-1.5 py-0.5 text-[11px] font-semibold text-body tabular-nums">
              {pinCount}
            </b>
          )}
        </button>
      </div>
    </div>
  )
})
