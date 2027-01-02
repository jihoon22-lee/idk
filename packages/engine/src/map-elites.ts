import type { Artifact, CandidatePlacement, MapElitesCellCoord, MapElitesSpace } from '@idk/contracts/lite'

export function defaultMapElitesSpace(): MapElitesSpace {
  return {
    gridSize: 5,
    xAxis: {
      id: 'novelty',
      label: '탐색 성향',
      lowLabel: '보수적',
      highLabel: '실험적',
      source: 'heuristic',
      min: 0,
      max: 100,
    },
    yAxis: {
      id: 'density',
      label: '정보 밀도',
      lowLabel: '단순함',
      highLabel: '고밀도',
      source: 'heuristic',
      min: 0,
      max: 100,
    },
    placements: {},
    fitnessMetric: 'pair_rating',
  }
}

function clamp100(value: number): number {
  if (!Number.isFinite(value)) return 50
  return Math.max(0, Math.min(100, Math.round(value)))
}

function tokenSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length >= 2)
      .slice(0, 400),
  )
}

function jaccardDistance(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0
  let inter = 0
  for (const tok of a) if (b.has(tok)) inter++
  const union = a.size + b.size - inter
  return union > 0 ? 1 - inter / union : 0
}

function artifactTextSignature(a: Artifact): string {
  return [
    a.title,
    a.summary,
    a.markdown.slice(0, 8000),
    ...Object.values(a.files).map((f) => f.slice(0, 4000)),
  ].join('\n')
}

/**
 * Free heuristic initial coordinate estimation (0 LLM calls).
 * Always tagged origin='heuristic' so UI clearly badges it as auto-estimated.
 */
export function computeHeuristicPlacement(
  candidateId: string,
  artifact: Artifact,
  peers: readonly Artifact[] = [],
  nowIso = new Date().toISOString(),
): CandidatePlacement {
  const fullText = artifactTextSignature(artifact)
  const fileLines = Object.values(artifact.files).reduce((sum, f) => sum + f.split('\n').length, 0)
  const tableCells = artifact.table ? artifact.table.rows.length * artifact.table.columns.length : 0
  const nodeCount = artifact.app?.mode === 'a2ui' ? artifact.app.nodes.length : 0
  const rawDensity = Math.min(
    100,
    artifact.markdown.length / 40 + fileLines * 0.45 + tableCells * 1.2 + nodeCount * 4,
  )

  const selfTokens = tokenSet(fullText)
  let novelty = 35
  if (peers.length > 0) {
    const avgDist =
      peers.reduce((sum, p) => sum + jaccardDistance(selfTokens, tokenSet(artifactTextSignature(p))), 0) /
      peers.length
    novelty = 15 + avgDist * 85
  }

  return {
    candidateId,
    xValue: clamp100(novelty),
    yValue: clamp100(rawDensity),
    origin: 'heuristic',
    updatedAt: nowIso,
  }
}

/** Fill missing heuristic placements while strictly preserving all manual overrides. */
export function syncMapElitesPlacements(
  space: MapElitesSpace,
  items: readonly { id: string; artifact: Artifact }[],
  nowIso = new Date().toISOString(),
): MapElitesSpace {
  const next: Record<string, CandidatePlacement> = { ...space.placements }
  const allArtifacts = items.map((i) => i.artifact)
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    const existing = next[item.id]
    if (existing?.origin === 'manual') continue
    if (existing) continue
    const peers = allArtifacts.filter((_, idx) => idx !== i)
    next[item.id] = computeHeuristicPlacement(item.id, item.artifact, peers, nowIso)
  }
  return { ...space, placements: next }
}

/** Pin a candidate to an explicit coordinate (origin='manual', never overwritten by heuristics). */
export function moveCandidatePlacement(
  space: MapElitesSpace,
  candidateId: string,
  xValue: number,
  yValue: number,
  nowIso = new Date().toISOString(),
): MapElitesSpace {
  return {
    ...space,
    placements: {
      ...space.placements,
      [candidateId]: {
        candidateId,
        xValue: clamp100(xValue),
        yValue: clamp100(yValue),
        origin: 'manual',
        updatedAt: nowIso,
      },
    },
  }
}

export function coordForValue(value: number, gridSize: number): number {
  const idx = Math.floor((clamp100(value) / 100) * gridSize)
  return Math.max(0, Math.min(gridSize - 1, idx))
}

export function cellKey(coord: MapElitesCellCoord): string {
  return `${coord.x},${coord.y}`
}

/** Build a targeted draft prompt for an empty cell (NEVER auto-fires a paid generation!). */
export function draftPromptForEmptyCell(space: MapElitesSpace, coord: MapElitesCellCoord): string {
  const xRatio = (coord.x + 0.5) / space.gridSize
  const yRatio = (coord.y + 0.5) / space.gridSize
  const xDesc =
    xRatio < 0.35
      ? space.xAxis.lowLabel
      : xRatio > 0.65
        ? space.xAxis.highLabel
        : `${space.xAxis.lowLabel}·${space.xAxis.highLabel} 중간`
  const yDesc =
    yRatio < 0.35
      ? space.yAxis.lowLabel
      : yRatio > 0.65
        ? space.yAxis.highLabel
        : `${space.yAxis.lowLabel}·${space.yAxis.highLabel} 중간`
  return `[탐색 좌표 가설] ${space.xAxis.label}: ${xDesc} / ${space.yAxis.label}: ${yDesc} 영역의 새로운 후보를 제안하세요.`
}

/**
 * Group candidates into MAP-Elites grid cells.
 * When blind mode is active, pair ratings are intentionally masked so picking stays unbiased.
 */
export function mapCandidatesToCells(
  space: MapElitesSpace,
  items: readonly { id: string; title: string; rating?: number; checksPassed?: number }[],
  blind: boolean,
): Map<string, Array<{ id: string; title: string; origin: CandidatePlacement['origin']; score?: number }>> {
  const cells = new Map<
    string,
    Array<{ id: string; title: string; origin: CandidatePlacement['origin']; score?: number }>
  >()
  for (const item of items) {
    const p = space.placements[item.id]
    if (!p) continue
    const key = cellKey({
      x: coordForValue(p.xValue, space.gridSize),
      y: coordForValue(p.yValue, space.gridSize),
    })
    const score =
      blind || space.fitnessMetric === 'manual_only'
        ? undefined
        : space.fitnessMetric === 'checks_passed'
          ? item.checksPassed
          : item.rating
    const bucket = cells.get(key) ?? []
    bucket.push({
      id: item.id,
      title: item.title,
      origin: p.origin,
      ...(score !== undefined ? { score } : {}),
    })
    bucket.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))
    cells.set(key, bucket)
  }
  return cells
}
