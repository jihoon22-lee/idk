import { Background, Controls, ReactFlow, Position, MarkerType, type Node, type Edge } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { actions, type Job, type Workspace } from '@idk/contracts'
import { titleOf } from '@idk/engine'
import { clean } from './common.tsx'
export default function Graph({
  state,
  jobs,
  go,
}: {
  state: Workspace
  jobs: Job[]
  go: (round: string, canId: string) => void
}) {
  const nodes: Node[] = [],
    edges: Edge[] = []
  const coords = new Map<string, number>()
  const cursors = new Map<number, number>()
  for (const [i, r] of state.rounds.entries()) {
    const depth = r.parents.length ? Math.max(...r.parents.map((id) => (coords.get(id) ?? 0) + 1)) : 0
    for (const [j, c] of r.candidates.entries()) {
      const pos = cursors.get(depth) ?? 0
      coords.set(c.id, depth)
      cursors.set(depth, pos + 1)
      const title = titleOf(c, jobs)
      nodes.push({
        id: c.id,
        type: 'default',
        targetPosition: Position.Left,
        sourcePosition: Position.Right,
        position: { x: depth * 310, y: pos * 132 },
        data: {
          rid: r.id,
          label: (
            <>
              <small>
                {i + 1} · {actions[r.action]} / {String.fromCharCode(65 + j)}
                {c.selected ? ' · 확정' : ''}
                {r.review ? ' · 검토 필요' : ''}
              </small>
              <strong>{clean(title ?? c.angle, 24)}</strong>
            </>
          ),
        },
        className: [r.id === state.active ? 'here' : '', c.rejected ? 'dropped' : ''].join(' '),
      })
      for (const parent of r.parents)
        edges.push({
          id: parent + c.id,
          source: parent,
          target: c.id,
          type: 'bezier',
          markerEnd: { type: MarkerType.ArrowClosed },
        })
    }
  }
  return (
    <div className="graph">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onlyRenderVisibleElements={nodes.length > 70}
        nodesConnectable={false}
        nodesDraggable={false}
        edgesReconnectable={false}
        minZoom={0.1}
        maxZoom={1.6}
        fitView
        onNodeClick={(_, node) => go(String(node.data.rid), node.id)}
      >
        <Background gap={18} color="#cbc9d8" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  )
}
