import { useDark } from './Appearance.tsx'
import { lazy, Suspense, useCallback, useMemo, useRef, useState, useEffect } from 'react'
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  Position,
  MarkerType,
  type Node,
  type Edge,
  type ReactFlowInstance,
} from '@xyflow/react'
import {
  Search,
  ArrowUpRight,
  GitFork,
  Filter,
  ChevronUp,
  ChevronDown,
  X,
  Pin,
  Columns2,
  CheckCheck,
  CheckSquare,
  AlertTriangle,
  Ban,
  MapPin,
  Merge,
  Scale,
  Square,
  Grid3X3,
} from 'lucide-react'
import '@xyflow/react/dist/style.css'
import {
  actions,
  formats,
  type Action,
  type Candidate,
  type Format,
  type Job,
  type Round,
  type Workspace,
} from '@idk/contracts'
import { contentOf, runFor, setFocus, titleOf, visibleTickets } from '@idk/engine'
import { Busy, clean } from './common.tsx'
import { useApp } from './state.tsx'
import { btn, ui } from './ui/primitives.tsx'

const Comparison = lazy(() => import('./Comparison.tsx'))
const MapElitesView = lazy(() => import('./MapElitesView.tsx'))

type GraphItem = {
  id: string
  r: Round
  c: Candidate
  position: number
  letter: string
  title: string
  orderIndex: number
}

function lineage(state: Workspace, jobs: Job[]) {
  let orderIndex = 0
  const order: GraphItem[] = state.rounds.flatMap((r, i) =>
    r.candidates.map((c, j) => ({
      id: c.id,
      r,
      c,
      position: i + 1,
      letter: String.fromCharCode(65 + j),
      title: titleOf(c, jobs) ?? c.angle,
      orderIndex: orderIndex++,
    })),
  )
  const parents = new Map(order.map((v) => [v.id, v.r.parents]))
  const children = new Map<string, string[]>()
  for (const item of order)
    for (const id of item.r.parents) {
      const list = children.get(id) ?? []
      list.push(item.id)
      children.set(id, list)
    }
  return { order, parents, children }
}

function reachable(edges: Map<string, string[]>, start: string) {
  const seen = new Set<string>()
  const pending = [start]
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    for (const next of edges.get(id) ?? []) pending.push(next)
  }
  return seen
}

function edgeActionLabel(action: Action): string {
  switch (action) {
    case 'branch':
      return '분기'
    case 'mix':
      return '조합'
    case 'edit':
    case 'refine':
    case 'implement':
    case 'repair':
      return '수정'
    case 'keep':
      return '유지'
    case 'other':
    case 'rethink':
    case 'reset':
      return '다시'
    default:
      return actions[action]
  }
}

const X_GAP = 330
const Y_GAP = 148

/**
 * Hierarchical layered layout with barycenter ordering to minimize edge crossings
 * and vertical alignment near each node's parent centroid.
 */
function computeHierarchicalLayout(items: GraphItem[]) {
  const visibleIds = new Set(items.map((item) => item.id))
  const depthMap = new Map<string, number>()
  const layerBuckets = new Map<number, GraphItem[]>()
  const visibleParents = new Map<string, string[]>()

  for (const item of items) {
    const links = item.r.parents.filter((p) => visibleIds.has(p) && depthMap.has(p))
    visibleParents.set(item.id, links)
    const depth = links.length ? Math.max(...links.map((id) => depthMap.get(id)!)) + 1 : 0
    depthMap.set(item.id, depth)
    const bucket = layerBuckets.get(depth) ?? []
    bucket.push(item)
    layerBuckets.set(depth, bucket)
  }

  const maxDepth = layerBuckets.size ? Math.max(...layerBuckets.keys()) : 0
  const yCoord = new Map<string, number>()
  const rankInLayer = new Map<string, number>()

  for (let depth = 0; depth <= maxDepth; depth++) {
    const layer = layerBuckets.get(depth)
    if (!layer || !layer.length) continue

    if (depth === 0) {
      layer.forEach((item, idx) => {
        rankInLayer.set(item.id, idx)
        yCoord.set(item.id, idx * Y_GAP)
      })
      continue
    }

    // Compute barycenter from parent Y coordinates (or fallback below existing nodes)
    const fallbackBase = (yCoord.size ? Math.max(...yCoord.values()) : 0) + Y_GAP
    const desired = new Map<string, number>()
    let orphanCount = 0
    for (const item of layer) {
      const links = visibleParents.get(item.id) ?? []
      if (links.length) {
        const avgY = links.reduce((sum, pid) => sum + (yCoord.get(pid) ?? 0), 0) / links.length
        desired.set(item.id, avgY)
      } else {
        desired.set(item.id, fallbackBase + orphanCount++ * Y_GAP)
      }
    }

    // Barycenter sort to minimize edge crossings, stable tie-break by creation order
    layer.sort((a, b) => {
      const da = desired.get(a.id) ?? 0
      const db = desired.get(b.id) ?? 0
      if (Math.abs(da - db) > 0.01) return da - db
      return a.orderIndex - b.orderIndex
    })

    // Assign Y positions near desired parent Y while maintaining >= Y_GAP spacing
    const placed: { id: string; y: number; targetY: number }[] = []
    for (const item of layer) {
      const targetY = desired.get(item.id) ?? 0
      const prev = placed.at(-1)
      const y = prev ? Math.max(targetY, prev.y + Y_GAP) : targetY
      placed.push({ id: item.id, y, targetY })
    }

    // Center contiguous pushed blocks around their collective target centroid
    let blockStart = 0
    while (blockStart < placed.length) {
      let blockEnd = blockStart
      while (blockEnd + 1 < placed.length && placed[blockEnd + 1].y - placed[blockEnd].y <= Y_GAP + 0.5) {
        blockEnd++
      }
      const count = blockEnd - blockStart + 1
      if (count > 1) {
        const avgTarget = placed.slice(blockStart, blockEnd + 1).reduce((s, p) => s + p.targetY, 0) / count
        const avgCurrent = (placed[blockStart].y + placed[blockEnd].y) / 2
        let shift = avgTarget - avgCurrent
        if (blockStart > 0) {
          const minAllowed = placed[blockStart - 1].y + Y_GAP - placed[blockStart].y
          shift = Math.max(shift, minAllowed)
        }
        if (blockEnd + 1 < placed.length) {
          const maxAllowed = placed[blockEnd + 1].y - Y_GAP - placed[blockEnd].y
          shift = Math.min(shift, maxAllowed)
        }
        for (let k = blockStart; k <= blockEnd; k++) placed[k].y += shift
      }
      blockStart = blockEnd + 1
    }

    placed.forEach((p, idx) => {
      rankInLayer.set(p.id, idx)
      yCoord.set(p.id, p.y)
    })
  }

  const minY = yCoord.size ? Math.min(...yCoord.values()) : 0
  const positions = new Map<string, { x: number; y: number }>()
  for (const item of items) {
    const depth = depthMap.get(item.id) ?? 0
    const y = Math.round((yCoord.get(item.id) ?? 0) - minY)
    positions.set(item.id, { x: depth * X_GAP, y })
  }

  return { positions, visibleParents }
}

export default function Graph({
  state,
  jobs,
  go,
  onPairSelected,
  onMixSelected,
}: {
  state: Workspace
  jobs: Job[]
  go: (round: string, canId: string) => void
  onPairSelected?: (ids: string[]) => void
  onMixSelected?: (ids: string[]) => void
}) {
  const app = useApp()
  const dark = useDark()
  const [query, search] = useState('')
  const [index, move] = useState(0)
  const [path, focus] = useState(false)
  const [mode, filter] = useState<'all' | 'picked' | 'review' | 'noted' | 'built' | 'useful'>('all')
  const [formatFilter, setFormatFilter] = useState<Format | 'all'>('all')
  const [inspectedId, setInspectedId] = useState<string | null>(null)
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [viewMode, setViewMode] = useState<'dag' | 'grid'>('dag')
  const [compareCandidate, setCompareCandidate] = useState<Candidate | null>(null)
  const [compareTarget, setCompareTarget] = useState<Candidate | null>(null)
  const flow = useRef<ReactFlowInstance | null>(null)
  const { order, parents, children } = useMemo(() => lineage(state, jobs), [state, jobs])
  const availableFormats = useMemo(() => [...new Set(order.map((item) => item.r.format))], [order])
  const passedBuildIds = useMemo(() => {
    const set = new Set<string>()
    for (const item of order) {
      if (!item.c.buildTicket) continue
      const buildJob = runFor(jobs, item.c.buildTicket)
      const checks = buildJob?.result?.build?.checks
      if (
        buildJob?.status === 'succeeded' &&
        checks?.length &&
        checks.every((chk) => chk.status !== 'failed' && chk.status !== 'unknown')
      ) {
        set.add(item.id)
      }
    }
    return set
  }, [order, jobs])
  const usefulIds = useMemo(() => {
    const set = new Set<string>()
    for (const ev of state.evaluations ?? []) {
      if (ev.useful) set.add(ev.candidateId)
    }
    return set
  }, [state.evaluations])
  const needle = query.trim().toLowerCase()
  const matches = useMemo(
    () =>
      order.filter(({ title, r, c, position, letter }) => {
        if (formatFilter !== 'all' && r.format !== formatFilter) return false
        if (mode === 'picked' && !c.selected) return false
        if (mode === 'review' && !r.review) return false
        if (mode === 'built' && !passedBuildIds.has(c.id)) return false
        if (mode === 'useful' && !usefulIds.has(c.id)) return false
        if (
          mode === 'noted' &&
          !(
            r.followUp ||
            r.pairReview?.answers.length ||
            c.notes ||
            state.evaluations?.some((x) => x.candidateId === c.id)
          )
        )
          return false
        return (
          !needle ||
          [
            title,
            position + '차 ' + letter,
            actions[r.action],
            formats[r.format],
            r.goal,
            r.change,
            c.notes,
            r.followUp?.note,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(needle)
        )
      }),
    [mode, formatFilter, order, needle, state.evaluations, passedBuildIds, usefulIds],
  )
  const validCheckedIds = useMemo(() => {
    const valid = new Set(order.filter((i) => !i.c.rejected).map((i) => i.id))
    return checkedIds.filter((id) => valid.has(id))
  }, [checkedIds, order])

  const toggleChecked = useCallback(
    (id: string) => {
      const item = order.find((x) => x.id === id)
      if (!item || item.c.rejected) return
      setCheckedIds((prev) =>
        prev.includes(id) ? prev.filter((x) => x !== id) : prev.length < 16 ? [...prev, id] : prev,
      )
    },
    [order],
  )
  const start = matches.findIndex((v) => v.r.id === state.active)
  const offset = needle || mode !== 'all' || formatFilter !== 'all' ? 0 : Math.max(start, 0)
  const found = matches.length ? (offset + (index % matches.length) + matches.length) % matches.length : 0
  const target = matches[found]
  const activeAnchorId = inspectedId ?? target?.id
  const seen = useMemo(
    () =>
      activeAnchorId
        ? new Set([...reachable(parents, activeAnchorId), ...reachable(children, activeAnchorId)])
        : new Set<string>(),
    [activeAnchorId, parents, children],
  )
  const narrowed = path && !!activeAnchorId
  const inspected = useMemo(
    () => (inspectedId ? (order.find((item) => item.id === inspectedId) ?? null) : null),
    [inspectedId, order],
  )
  const comparableCount = useMemo(
    () => order.filter((item) => !item.c.rejected && titleOf(item.c, jobs) !== undefined).length,
    [order, jobs],
  )

  const visibleItems = useMemo(
    () => (narrowed ? order.filter((item) => seen.has(item.id)) : order),
    [narrowed, order, seen],
  )
  const { positions, visibleParents } = useMemo(() => computeHierarchicalLayout(visibleItems), [visibleItems])
  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = []
    const edges: Edge[] = []

    for (const { r, c, letter, position, title } of visibleItems) {
      const links = visibleParents.get(c.id) ?? []
      const pos = positions.get(c.id) ?? { x: 0, y: 0 }
      const isFound = target?.id === c.id
      const isInspected = inspectedId === c.id
      const isChecked = validCheckedIds.includes(c.id)
      const meta = [
        c.rejected ? '제외' : c.selected ? '확정' : '',
        passedBuildIds.has(c.id) ? '빌드 통과' : '',
        r.review ? '검토 필요' : '',
      ]
        .filter(Boolean)
        .join(' · ')
      const connected = seen.has(c.id) && !!links.length

      nodes.push({
        id: c.id,
        type: 'default',
        targetPosition: Position.Left,
        sourcePosition: Position.Right,
        position: pos,
        selected: isInspected || isChecked,
        ariaLabel: position + '차 ' + letter + ' · ' + title,
        data: {
          rid: r.id,
          label: (
            <>
              <small className="flex items-center justify-between gap-1">
                <span>
                  <b>{letter}</b>
                  {position}차 · {actions[r.action]}
                </span>
                {!c.rejected && (
                  <button
                    type="button"
                    aria-label={`${position}차 ${letter} 다중 선택 ${isChecked ? '해제' : ''}`}
                    aria-pressed={isChecked}
                    className={
                      'inline-grid h-5 w-5 place-items-center rounded-xs transition-colors ' +
                      (isChecked
                        ? 'bg-accent text-white'
                        : 'text-muted hover:bg-surface-hover hover:text-ink')
                    }
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleChecked(c.id)
                    }}
                  >
                    {isChecked ? <CheckSquare size={12} /> : <Square size={12} />}
                  </button>
                )}
              </small>
              <strong title={title}>{clean(title, 30)}</strong>
              <span>
                {formats[r.format]}
                {meta ? ' · ' + meta : ''}
              </span>
            </>
          ),
        },
        className: [
          r.id === state.active ? 'here' : '',
          c.rejected ? 'dropped' : '',
          isFound || isInspected || isChecked ? 'found' : '',
        ]
          .filter(Boolean)
          .join(' '),
      })

      const label = edgeActionLabel(r.action)
      for (const parent of links) {
        const on = connected && seen.has(parent)
        const color = on ? 'var(--idk-accent)' : 'var(--idk-edge-strong)'
        edges.push({
          id: parent + '->' + c.id,
          source: parent,
          target: c.id,
          type: 'bezier',
          label,
          labelStyle: {
            fill: on ? 'var(--idk-link)' : 'var(--idk-muted)',
            fontSize: 11,
            fontWeight: 600,
          },
          labelBgStyle: {
            fill: 'var(--idk-panel)',
            stroke: on ? 'var(--idk-accent-edge)' : 'var(--idk-line)',
            strokeWidth: 1,
          },
          labelBgPadding: [6, 3],
          labelBgBorderRadius: 6,
          style: { stroke: color, strokeWidth: on ? 2 : 1.25 },
          markerEnd: { type: MarkerType.ArrowClosed, color },
        })
      }
    }
    return { nodes, edges }
  }, [
    state.active,
    visibleItems,
    positions,
    visibleParents,
    seen,
    target,
    inspectedId,
    validCheckedIds,
    passedBuildIds,
    toggleChecked,
  ])

  const targetId = target?.id
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!narrowed && (needle || index || mode !== 'all' || formatFilter !== 'all') && targetId)
        void flow.current?.fitView({ nodes: [{ id: targetId }], maxZoom: 1.12, padding: 0.4 })
      else void flow.current?.fitView({ maxZoom: 1.06, padding: 0.23 })
    })
    return () => cancelAnimationFrame(frame)
  }, [targetId, needle, index, narrowed, mode, formatFilter])

  useEffect(() => {
    if (!inspectedId) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('.modal,[role=menu]')) {
        e.preventDefault()
        e.stopPropagation()
        setInspectedId(null)
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [inspectedId])

  function branchFrom(item: GraphItem) {
    app.safe(async () => {
      if (item.r.id !== state.active) {
        const nextFocus = setFocus(state, item.r.id)
        await app.hydrate(visibleTickets(nextFocus))
        await app.update((prev) => ({ ...setFocus(prev, item.r.id), selection: [item.id] }))
      } else {
        await app.update({ selection: [item.id] })
      }
      go(item.r.id, item.id)
      app.notify(`${item.position}차 ${item.letter} 후보를 선택했습니다. 분기 요청을 이어가세요.`)
    })
  }

  const inspectedArtifact = inspected ? contentOf(inspected.c, jobs) : undefined
  const inspectedCandidatePins = inspected
    ? state.pins.filter((p) => p.candidateId === inspected.id).length
    : 0

  return (
    <section className="graph flex flex-col flex-1 min-w-0 min-h-0 h-full bg-backdrop" aria-label="탐색 지도">
      <div className="graph-bar flex items-center justify-between flex-wrap gap-2 px-4.5 py-2.5 max-[780px]:px-3 max-[780px]:py-2 bg-surface border-b border-line">
        <label className="flex items-center gap-1 flex-1 min-w-[200px] max-w-[min(450px,100%)] max-[780px]:flex-auto max-[780px]:w-full max-[780px]:min-w-0 h-9.5 rounded-md border border-edge bg-panel pl-2.5 pr-1 text-muted focus-within:border-accent transition-colors">
          <Search size={15} className="shrink-0" />
          <input
            type="search"
            className="flex-1 min-w-0 h-full bg-transparent pl-1 text-base sm:text-sm text-ink placeholder:text-muted/80"
            placeholder="지도에서 결과 찾기"
            aria-label="지도에서 결과 찾기"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              move(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault()
                if (e.key === 'Enter' && target) go(target.r.id, target.id)
                else move((v) => v + (e.key === 'ArrowUp' ? -1 : 1))
              }
            }}
          />
          <small className="tabular-nums whitespace-nowrap text-xs text-muted px-1" aria-live="polite">
            {target ? found + 1 : 0} / {matches.length}
          </small>
          <button
            type="button"
            className="inline-grid place-items-center h-7 w-7 rounded-xs text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-45"
            aria-label="이전 일치 항목"
            title="이전 일치 항목"
            disabled={matches.length < 2}
            onClick={() => move((v) => v - 1)}
          >
            <ChevronUp size={15} />
          </button>
          <button
            type="button"
            className="inline-grid place-items-center h-7 w-7 rounded-xs text-muted hover:bg-surface-hover hover:text-ink disabled:opacity-45"
            aria-label="다음 일치 항목"
            title="다음 일치 항목"
            disabled={matches.length < 2}
            onClick={() => move((v) => v + 1)}
          >
            <ChevronDown size={15} />
          </button>
        </label>
        <div className="graph-actions flex items-center flex-wrap gap-2 max-[780px]:w-full max-[780px]:gap-1.5 max-[780px]:justify-between">
          <label className="flex items-center gap-1.5 max-[780px]:gap-1 text-[13px] font-semibold text-body">
            <Filter size={14} className="text-muted shrink-0" />
            <select
              className={ui.select + ' min-w-[66px] min-h-8 py-1 text-[13px]'}
              aria-label="지도 필터"
              value={mode}
              onChange={(e) => {
                filter(e.target.value as typeof mode)
                move(0)
              }}
            >
              <option value="all">전체</option>
              <option value="picked">확정</option>
              <option value="built">빌드 통과</option>
              <option value="useful">유용 평가</option>
              <option value="review">검토 필요</option>
              <option value="noted">기록 있음</option>
            </select>
          </label>
          {availableFormats.length > 1 && (
            <select
              className={ui.select + ' min-w-[78px] min-h-8 py-1 text-[13px]'}
              aria-label="형식 필터"
              value={formatFilter}
              onChange={(e) => {
                setFormatFilter(e.target.value as Format | 'all')
                move(0)
              }}
            >
              <option value="all">전체 형식</option>
              {availableFormats.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {formats[fmt]}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className={btn(
              'ghost',
              'sm',
              'aria-pressed:bg-accent-soft aria-pressed:text-link max-[780px]:text-xs max-[780px]:px-2',
            )}
            aria-pressed={viewMode === 'grid'}
            onClick={() => setViewMode((v) => (v === 'dag' ? 'grid' : 'dag'))}
          >
            <Grid3X3 size={15} />
            {viewMode === 'grid' ? '지도(DAG)' : '2D 공간'}
          </button>
          <button
            type="button"
            className={btn(
              'ghost',
              'sm',
              'aria-pressed:bg-accent-soft aria-pressed:text-link max-[780px]:text-xs max-[780px]:px-2 max-[380px]:[&_svg]:hidden',
            )}
            disabled={!activeAnchorId}
            aria-pressed={narrowed}
            onClick={() => focus(!path)}
          >
            <GitFork size={15} />
            연결만
          </button>
          <button
            type="button"
            className={btn(
              'secondary',
              'sm',
              'max-[780px]:text-xs max-[780px]:px-2 max-[380px]:[&_svg]:hidden',
            )}
            disabled={!target}
            onClick={() => target && go(target.r.id, target.id)}
          >
            후보 열기
            <ArrowUpRight size={14} />
          </button>
        </div>
      </div>
      <div className="relative flex-1 min-h-0 overflow-hidden flex flex-col">
        {viewMode === 'grid' ? (
          <Suspense fallback={<Busy text="2D 탐색 공간을 여는 중…" />}>
            <MapElitesView
              space={state.mapElites}
              blind={state.rounds.some((r) => r.id === state.active && r.blind)}
              items={order
                .filter((i) => !i.c.rejected)
                .flatMap((i) => {
                  const a = contentOf(i.c, jobs)
                  return a ? [{ id: i.id, roundId: i.r.id, title: i.title, artifact: a }] : []
                })}
              onChangeSpace={(next) => {
                app.safe(() => app.update({ mapElites: next }))
              }}
              onOpenCandidate={go}
              onDraftEmptyCell={(prompt) => {
                app.safe(async () => {
                  await app.update({ draft: prompt })
                  go(state.active, '')
                  app.notify('빈 영역의 탐색 초안을 작성기에 채웠습니다.')
                })
              }}
            />
          </Suspense>
        ) : (
          <ReactFlow
            forceColorMode={dark ? 'dark' : 'light'}
            nodes={nodes}
            edges={edges}
            onlyRenderVisibleElements={nodes.length > 70}
            nodesConnectable={false}
            nodesDraggable={false}
            edgesReconnectable={false}
            minZoom={0.08}
            maxZoom={1.6}
            fitView
            fitViewOptions={{ maxZoom: 1.06, padding: 0.23 }}
            onInit={(f) => {
              flow.current = f
            }}
            onPaneClick={() => setInspectedId(null)}
            onNodeClick={(e, node) => {
              if (e.shiftKey || e.metaKey || e.ctrlKey) {
                toggleChecked(node.id)
                return
              }
              setInspectedId(node.id)
            }}
            onNodeDoubleClick={(_, node) => go(String(node.data.rid), node.id)}
          >
            <Background gap={18} color="var(--idk-edge-strong)" />
            <Controls position="top-left" showInteractive={false} />
            <MiniMap
              position="bottom-left"
              pannable
              zoomable
              nodeStrokeWidth={2}
              nodeColor={(node) => {
                const cls = node.className ?? ''
                if (cls.includes('found')) return 'var(--idk-accent)'
                if (cls.includes('here')) return 'var(--idk-solid)'
                if (cls.includes('dropped')) return 'var(--idk-muted)'
                return 'var(--idk-edge-strong)'
              }}
              maskColor={dark ? 'rgba(19, 19, 26, 0.72)' : 'rgba(245, 245, 248, 0.72)'}
              style={{
                backgroundColor: 'var(--idk-panel)',
                border: '1px solid var(--idk-line)',
                borderRadius: 10,
              }}
            />
          </ReactFlow>
        )}
        {viewMode === 'dag' && !target && (
          <p
            role="status"
            className="absolute left-1/2 top-2.5 -translate-x-1/2 rounded-sm bg-dark-btn text-dark-btn-ink px-3 py-2 text-[13px] whitespace-nowrap shadow-pop"
          >
            조건에 맞는 후보가 없습니다.
          </p>
        )}
        {inspected && (
          <aside
            aria-label="후보 상세 미리보기"
            className="absolute top-3 right-3 bottom-3 z-10 flex w-[min(320px,calc(100%-24px))] flex-col overflow-hidden rounded-lg border border-edge bg-panel shadow-pop animate-[idk-fade_140ms_ease-out] max-[640px]:inset-x-2 max-[640px]:top-auto max-[640px]:bottom-2 max-[640px]:w-auto max-[640px]:max-h-[60%]"
          >
            <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-muted">
                  <span className="inline-grid h-5 w-5 place-items-center rounded-xs bg-accent-soft text-[11px] font-bold text-link">
                    {inspected.letter}
                  </span>
                  <span>
                    {inspected.position}차 · {actions[inspected.r.action]}
                  </span>
                </div>
                <h3 className="mt-1.5 text-[15px] leading-snug font-bold text-ink break-words">
                  {inspected.title}
                </h3>
              </div>
              <button
                type="button"
                className={ui.iconBtnSm + ' shrink-0'}
                aria-label="상세 패널 닫기"
                onClick={() => setInspectedId(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 text-[13px] [scrollbar-width:thin]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`${ui.pillBase} ${ui.pillNeutral}`}>{formats[inspected.r.format]}</span>
                {inspected.r.id === state.active && (
                  <span className={`${ui.pillBase} ${ui.pillAccent}`}>
                    <MapPin size={12} />
                    현재 위치
                  </span>
                )}
                {inspected.c.selected && (
                  <span className={`${ui.pillBase} ${ui.pillGood}`}>
                    <CheckCheck size={12} />
                    확정
                  </span>
                )}
                {inspected.c.rejected && (
                  <span className={`${ui.pillBase} ${ui.pillError}`}>
                    <Ban size={12} />
                    제외됨
                  </span>
                )}
                {inspected.r.review && (
                  <span className={`${ui.pillBase} ${ui.pillCaution}`}>
                    <AlertTriangle size={12} />
                    검토 필요
                  </span>
                )}
              </div>
              <div>
                <p className="text-xs font-semibold text-muted">요약</p>
                <p className="mt-1 leading-relaxed text-body break-words">
                  {inspectedArtifact?.summary ||
                    inspected.r.change ||
                    inspected.r.goal ||
                    '요약 정보가 없습니다.'}
                </p>
              </div>
              {inspected.c.angle && inspected.c.angle !== inspected.title && (
                <div>
                  <p className="text-xs font-semibold text-muted">탐색 관점</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-body break-words">{inspected.c.angle}</p>
                </div>
              )}
              {inspected.c.notes && (
                <div className="rounded-sm border border-line bg-soft px-2.5 py-2">
                  <p className="text-[11px] font-semibold text-muted">메모</p>
                  <p className="mt-0.5 text-xs text-ink break-words">{inspected.c.notes}</p>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 rounded-sm border border-line bg-soft px-3 py-2 text-xs text-body">
                <span className="inline-flex items-center gap-1">
                  <Pin size={13} className="text-accent" />
                  고정 조건 <b className="tabular-nums text-ink">{inspected.r.pins.length}</b>개
                </span>
                {inspectedCandidatePins > 0 && (
                  <span className="text-link font-medium">· 이 후보 {inspectedCandidatePins}개</span>
                )}
                {inspected.r.decisions.length > 0 && (
                  <span className="text-muted">· 결정 {inspected.r.decisions.length}개</span>
                )}
              </div>
              <p className="text-[11px] text-muted">노드를 더블 클릭하면 바로 이동합니다.</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 border-t border-line bg-soft/60 px-3.5 py-2.5">
              <button
                type="button"
                className={btn('primary', 'sm', 'flex-1')}
                onClick={() => go(inspected.r.id, inspected.id)}
              >
                <ArrowUpRight size={14} />
                열기
              </button>
              <button
                type="button"
                className={btn('secondary', 'sm')}
                disabled={!!inspected.c.rejected}
                onClick={() => branchFrom(inspected)}
              >
                <GitFork size={14} />
                분기하기
              </button>
              <button
                type="button"
                className={btn('secondary', 'sm')}
                disabled={!!inspected.c.rejected}
                aria-pressed={validCheckedIds.includes(inspected.id)}
                onClick={() => toggleChecked(inspected.id)}
              >
                {validCheckedIds.includes(inspected.id) ? <CheckSquare size={14} /> : <Square size={14} />}
                {validCheckedIds.includes(inspected.id) ? '선택됨' : '다중 선택'}
              </button>
              <button
                type="button"
                className={btn('secondary', 'sm')}
                disabled={!!inspected.c.rejected || comparableCount < 2}
                title={comparableCount < 2 ? '비교할 다른 후보가 필요합니다.' : '다른 버전과 비교'}
                onClick={() => {
                  setCompareTarget(null)
                  setCompareCandidate(inspected.c)
                }}
              >
                <Columns2 size={14} />
                비교하기
              </button>
            </div>
          </aside>
        )}
        {validCheckedIds.length >= 2 && (
          <div
            role="toolbar"
            aria-label="선택한 후보 일괄 작업"
            className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 flex flex-wrap items-center justify-center gap-2 rounded-full border border-accent-edge bg-panel/95 px-3.5 py-2 shadow-pop backdrop-blur-sm max-w-[calc(100%-24px)]"
          >
            <span className="text-xs font-bold text-link tabular-nums px-1">
              {validCheckedIds.length}개 선택됨
            </span>
            {onPairSelected && (
              <button
                type="button"
                className={btn('primary', 'sm', 'min-h-8 rounded-full px-3 text-xs')}
                onClick={() => {
                  const ids = validCheckedIds.slice(0, 16)
                  setCheckedIds([])
                  onPairSelected(ids)
                }}
              >
                <Scale size={14} />
                둘씩 고르기
              </button>
            )}
            {onMixSelected && (
              <button
                type="button"
                className={btn('secondary', 'sm', 'min-h-8 rounded-full px-3 text-xs')}
                onClick={() => {
                  const ids = validCheckedIds.slice()
                  setCheckedIds([])
                  onMixSelected(ids)
                }}
              >
                <Merge size={14} />
                직접 조합
              </button>
            )}
            <button
              type="button"
              className={btn('secondary', 'sm', 'min-h-8 rounded-full px-3 text-xs')}
              onClick={() => {
                const first = order.find((item) => item.id === validCheckedIds[0])?.c ?? null
                const second = order.find((item) => item.id === validCheckedIds[1])?.c ?? null
                if (first) {
                  setCompareTarget(second)
                  setCompareCandidate(first)
                }
              }}
            >
              <Columns2 size={14} />
              버전 비교
            </button>
            <button
              type="button"
              className={btn('ghost', 'sm', 'min-h-8 rounded-full px-2 text-xs text-muted')}
              aria-label="다중 선택 해제"
              onClick={() => setCheckedIds([])}
            >
              <X size={14} />
              해제
            </button>
          </div>
        )}
      </div>
      <div className="graph-status flex items-center justify-between gap-2 px-4 py-2 max-[780px]:px-3 max-[780px]:py-1.5 text-[13px] max-[780px]:text-xs text-muted bg-surface border-t border-line">
        <span className="truncate min-w-0">
          {inspected
            ? inspected.position + '차 ' + inspected.letter + ' · ' + inspected.title
            : target
              ? target.position + '차 ' + target.letter + ' · ' + target.title
              : '모든 경로 표시'}
        </span>
        <div className="flex items-center gap-3 shrink-0">
          <span
            className="hidden sm:inline-flex items-center gap-2.5 text-[11px] text-muted"
            aria-hidden="true"
          >
            <span className="inline-flex items-center gap-1">
              <i className="h-2.5 w-2.5 rounded-full bg-solid" />
              현재
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="h-2.5 w-2.5 rounded-full bg-accent" />
              일치
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="h-2.5 w-2.5 rounded-full bg-muted opacity-65" />
              제외
            </span>
          </span>
          <span className="tabular-nums">
            후보 {nodes.length} · 연결 {edges.length}
          </span>
        </div>
      </div>
      {compareCandidate && (
        <Suspense fallback={<Busy />}>
          <Comparison
            base={compareCandidate}
            initialOtherId={compareTarget?.id}
            close={() => {
              setCompareCandidate(null)
              setCompareTarget(null)
            }}
            mix={(ids) => {
              setCompareCandidate(null)
              setCompareTarget(null)
              const first = order.find((item) => item.id === ids[0])
              app.safe(async () => {
                await app.update({ selection: ids })
                if (first) go(first.r.id, '')
                app.notify('비교한 두 후보를 선택했습니다. 조합을 시작해 보세요.')
              })
            }}
          />
        </Suspense>
      )}
    </section>
  )
}
