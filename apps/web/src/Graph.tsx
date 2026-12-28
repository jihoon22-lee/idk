import { useDark } from './Appearance.tsx'
import { useMemo, useRef, useState, useEffect } from 'react'
import {
  Background,
  Controls,
  ReactFlow,
  Position,
  MarkerType,
  type Node,
  type Edge,
  type ReactFlowInstance,
} from '@xyflow/react'
import { Search, ArrowUpRight, GitFork, Filter, ChevronUp, ChevronDown } from 'lucide-react'
import '@xyflow/react/dist/style.css'
import { actions, formats, type Job, type Workspace } from '@idk/contracts'
import { titleOf } from '@idk/engine'
import { clean } from './common.tsx'
import { btn, ui } from './ui/primitives.tsx'

function lineage(state: Workspace, jobs: Job[]) {
  const order = state.rounds.flatMap((r, i) =>
    r.candidates.map((c, j) => ({
      id: c.id,
      r,
      c,
      position: i + 1,
      letter: String.fromCharCode(65 + j),
      title: titleOf(c, jobs) ?? c.angle,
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

export default function Graph({
  state,
  jobs,
  go,
}: {
  state: Workspace
  jobs: Job[]
  go: (round: string, canId: string) => void
}) {
  const dark = useDark()
  const [query, search] = useState('')
  const [index, move] = useState(0)
  const [path, focus] = useState(false)
  const [mode, filter] = useState<'all' | 'picked' | 'review' | 'noted'>('all')
  const flow = useRef<ReactFlowInstance | null>(null)
  const { order, parents, children } = useMemo(() => lineage(state, jobs), [state.rounds, jobs])
  const needle = query.trim().toLowerCase()
  const matches = useMemo(
    () =>
      order.filter(({ title, r, c, position, letter }) => {
        if (mode === 'picked' && !c.selected) return false
        if (mode === 'review' && !r.review) return false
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
    [mode, order, needle, state.evaluations],
  )
  const start = matches.findIndex((v) => v.r.id === state.active)
  const offset = needle || mode !== 'all' ? 0 : Math.max(start, 0)
  const found = matches.length ? (offset + (index % matches.length) + matches.length) % matches.length : 0
  const target = matches[found]
  const seen = useMemo(
    () =>
      target
        ? new Set([...reachable(parents, target.id), ...reachable(children, target.id)])
        : new Set<string>(),
    [target, parents, children],
  )
  const narrowed = path && !!target
  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = [],
      edges: Edge[] = []
    const coords = new Map<string, number>(),
      cursors = new Map<number, number>()
    for (const { r, c, letter, position, title } of order) {
      if (narrowed && !seen.has(c.id)) continue
      const links = r.parents.filter((v) => coords.has(v))
      const depth = links.length ? Math.max(...links.map((id) => coords.get(id)!)) + 1 : 0
      const pos = cursors.get(depth) ?? 0
      coords.set(c.id, depth)
      cursors.set(depth, pos + 1)
      const selected = target?.id === c.id
      const meta = [c.rejected ? '제외' : c.selected ? '확정' : '', r.review ? '검토 필요' : '']
        .filter(Boolean)
        .join(' · ')
      const connected = seen.has(c.id) && !!links.length
      nodes.push({
        id: c.id,
        type: 'default',
        targetPosition: Position.Left,
        sourcePosition: Position.Right,
        position: { x: depth * 310, y: pos * 142 },
        ariaLabel: position + '차 ' + letter + ' · ' + title,
        data: {
          rid: r.id,
          label: (
            <>
              <small>
                <b>{letter}</b>
                {position}차 · {actions[r.action]}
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
          selected ? 'found' : '',
        ].join(' '),
      })
      for (const parent of links) {
        const on = connected && seen.has(parent)
        const color = on ? 'var(--idk-accent)' : 'var(--idk-edge-strong)'
        edges.push({
          id: parent + c.id,
          source: parent,
          target: c.id,
          type: 'bezier',
          style: { stroke: color, strokeWidth: on ? 2 : 1.25 },
          markerEnd: { type: MarkerType.ArrowClosed, color },
        })
      }
    }
    return { nodes, edges }
  }, [state.active, narrowed, order, seen, target])
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!narrowed && (needle || index || mode !== 'all') && target)
        void flow.current?.fitView({ nodes: [{ id: target.id }], maxZoom: 1.12, padding: 0.4 })
      else void flow.current?.fitView({ maxZoom: 1.06, padding: 0.23 })
    })
    return () => cancelAnimationFrame(frame)
  }, [target?.id, needle, index, narrowed, mode])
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
        <div className="graph-actions flex items-center gap-2 max-[780px]:w-full max-[780px]:gap-1.5 max-[780px]:justify-between">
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
              <option value="review">검토 필요</option>
              <option value="noted">기록 있음</option>
            </select>
          </label>
          <button
            type="button"
            className={btn(
              'ghost',
              'sm',
              'aria-pressed:bg-accent-soft aria-pressed:text-link max-[780px]:text-xs max-[780px]:px-2 max-[380px]:[&_svg]:hidden',
            )}
            disabled={!target}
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
      <div className="relative flex-1 min-h-0 overflow-hidden">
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
          onNodeClick={(_, node) => go(String(node.data.rid), node.id)}
        >
          <Background gap={18} color="var(--idk-edge-strong)" />
          <Controls showInteractive={false} />
        </ReactFlow>
        {!target && (
          <p
            role="status"
            className="absolute left-1/2 top-2.5 -translate-x-1/2 rounded-sm bg-dark-btn text-dark-btn-ink px-3 py-2 text-[13px] whitespace-nowrap shadow-pop"
          >
            조건에 맞는 후보가 없습니다.
          </p>
        )}
      </div>
      <div className="graph-status flex items-center justify-between gap-2 px-4 py-2 max-[780px]:px-3 max-[780px]:py-1.5 text-[13px] max-[780px]:text-xs text-muted bg-surface border-t border-line">
        <span className="truncate min-w-0">
          {target ? target.position + '차 ' + target.letter + ' · ' + target.title : '모든 경로 표시'}
        </span>
        <span className="shrink-0 tabular-nums">
          후보 {nodes.length} · 연결 {edges.length}
        </span>
      </div>
    </section>
  )
}
