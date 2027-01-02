import { useMemo, useState } from 'react'
import { Grid3X3, Hand, Plus, Sparkles } from 'lucide-react'
import type { Artifact, MapElitesCellCoord, MapElitesSpace } from '@idk/contracts/lite'
import {
  cellKey,
  defaultMapElitesSpace,
  draftPromptForEmptyCell,
  mapCandidatesToCells,
  moveCandidatePlacement,
  syncMapElitesPlacements,
} from '@idk/engine/map-elites'
import { classNames, clean } from './common.tsx'
import { ui } from './ui/primitives.tsx'

export type MapElitesItem = {
  id: string
  roundId: string
  title: string
  artifact: Artifact
  rating?: number
  checksPassed?: number
}

/**
 * 2D Quality-Diversity (MAP-Elites) exploration coordinate grid alongside Graph.tsx DAG.
 * - Auto-estimated heuristic coordinates are explicitly badged "자동 추정".
 * - Drag/move overrides mark origin='manual' and are never overwritten.
 * - Clicking an empty cell drafts a hypothesis prompt (NEVER auto-runs a paid request).
 */
export default function MapElitesView({
  space: initialSpace,
  items,
  blind,
  onChangeSpace,
  onOpenCandidate,
  onDraftEmptyCell,
}: {
  space?: MapElitesSpace
  items: MapElitesItem[]
  blind: boolean
  onChangeSpace: (next: MapElitesSpace) => void
  onOpenCandidate: (roundId: string, candidateId: string) => void
  onDraftEmptyCell: (draftPrompt: string, coord: MapElitesCellCoord) => void
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [hoveredCell, setHoveredCell] = useState<string | null>(null)

  const space = useMemo(() => {
    const base = initialSpace ?? defaultMapElitesSpace()
    return syncMapElitesPlacements(
      base,
      items.map((i) => ({ id: i.id, artifact: i.artifact })),
    )
  }, [initialSpace, items])

  const cells = useMemo(() => mapCandidatesToCells(space, items, blind), [space, items, blind])
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])

  const gridSize = space.gridSize
  const coords = Array.from({ length: gridSize }, (_, i) => i)

  function handleDrop(x: number, y: number) {
    if (!draggingId) return
    const xVal = ((x + 0.5) / gridSize) * 100
    const yVal = ((y + 0.5) / gridSize) * 100
    onChangeSpace(moveCandidatePlacement(space, draggingId, xVal, yVal))
    setDraggingId(null)
    setHoveredCell(null)
  }

  return (
    <section
      aria-label="MAP-Elites 탐색 공간"
      className="flex flex-1 min-h-0 min-w-0 flex-col gap-3 bg-backdrop p-4 overflow-auto"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Grid3X3 size={16} className="text-accent shrink-0" />
          <div>
            <h2 className="text-sm font-bold text-ink">2D 탐색 공간 (MAP-Elites)</h2>
            <p className="text-xs text-muted">
              카드를 끌어 수동 고정할 수 있으며, 빈 칸을 누르면 해당 방향의 초안을 작성기에 채웁니다.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className={classNames(ui.pillBase, ui.pillNeutral)}>
            <Sparkles size={11} />
            자동 추정 (비용 0)
          </span>
          <span className={classNames(ui.pillBase, ui.pillAccent)}>
            <Hand size={11} />
            수동 고정
          </span>
        </div>
      </header>

      <div className="flex flex-1 min-h-[380px] gap-2">
        <div className="flex flex-col items-center justify-between py-2 text-[11px] font-semibold text-muted select-none">
          <span>{space.yAxis.highLabel}</span>
          <span className="[writing-mode:vertical-rl] rotate-180">{space.yAxis.label}</span>
          <span>{space.yAxis.lowLabel}</span>
        </div>

        <div className="flex flex-1 min-w-0 flex-col gap-2">
          <div
            className="grid flex-1 gap-2"
            style={{
              gridTemplateColumns: `repeat(${gridSize}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${gridSize}, minmax(84px, 1fr))`,
            }}
          >
            {[...coords].reverse().flatMap((y) =>
              coords.map((x) => {
                const key = cellKey({ x, y })
                const entries = cells.get(key) ?? []
                const top = entries[0]
                const isOver = hoveredCell === key
                return (
                  <div
                    key={key}
                    role="group"
                    aria-label={`탐색 셀 ${x + 1}, ${y + 1}`}
                    data-cell={key}
                    onDragOver={(e) => {
                      e.preventDefault()
                      if (hoveredCell !== key) setHoveredCell(key)
                    }}
                    onDragLeave={() => {
                      if (hoveredCell === key) setHoveredCell(null)
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      handleDrop(x, y)
                    }}
                    className={classNames(
                      'flex flex-col gap-1.5 rounded-md border p-2 transition-colors',
                      isOver
                        ? 'border-accent bg-accent-soft/70'
                        : top
                          ? 'border-edge bg-panel shadow-card'
                          : 'border-dashed border-line bg-surface/60 hover:border-accent-edge hover:bg-soft',
                    )}
                  >
                    {top ? (
                      <>
                        <button
                          type="button"
                          draggable
                          onDragStart={() => setDraggingId(top.id)}
                          onDragEnd={() => {
                            setDraggingId(null)
                            setHoveredCell(null)
                          }}
                          onClick={() => {
                            const found = itemById.get(top.id)
                            if (found) onOpenCandidate(found.roundId, found.id)
                          }}
                          className="flex flex-col gap-1 text-left min-w-0 flex-1"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span
                              className={classNames(
                                'rounded-xs px-1.5 py-0.5 text-[10px] font-semibold',
                                top.origin === 'manual' ? 'bg-accent-soft text-link' : 'bg-inset text-muted',
                              )}
                            >
                              {top.origin === 'manual' ? '수동' : '자동 추정'}
                            </span>
                            {top.score !== undefined && !blind && (
                              <span className="tabular-nums text-[10px] font-semibold text-good">
                                {top.score.toFixed(1)}
                              </span>
                            )}
                          </div>
                          <strong className="line-clamp-2 text-xs font-semibold text-ink break-words">
                            {clean(top.title, 42)}
                          </strong>
                        </button>
                        {entries.length > 1 && (
                          <span className="text-[10px] text-muted tabular-nums">
                            +{entries.length - 1}개 후보
                          </span>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        aria-label={`빈 셀 (${x + 1}, ${y + 1}) 가설 초안 작성`}
                        onClick={() => onDraftEmptyCell(draftPromptForEmptyCell(space, { x, y }), { x, y })}
                        className="flex flex-1 flex-col items-center justify-center gap-1 rounded-sm text-[11px] text-muted hover:text-link"
                      >
                        <Plus size={14} />
                        <span className="max-[900px]:hidden">탐색 초안</span>
                      </button>
                    )}
                  </div>
                )
              }),
            )}
          </div>
          <div className="flex items-center justify-between px-1 text-[11px] font-semibold text-muted select-none">
            <span>{space.xAxis.lowLabel}</span>
            <span>{space.xAxis.label}</span>
            <span>{space.xAxis.highLabel}</span>
          </div>
        </div>
      </div>
    </section>
  )
}
