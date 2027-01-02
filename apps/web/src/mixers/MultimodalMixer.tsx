import { lazy, Suspense, useMemo, useState, type JSX } from 'react'
import { Layers, Plus, X } from 'lucide-react'
import type { Artifact, Format } from '@idk/contracts/lite'
import { Busy, Menu, clean } from '../common.tsx'
import type { SourceDocument } from '../DocumentMixer.tsx'
import { useApp } from '../state.tsx'
import { btn } from '../ui/primitives.tsx'

const DocumentMixer = lazy(() => import('../DocumentMixer.tsx'))
const AppMixer = lazy(() => import('./AppMixer.tsx'))
const AstCodeMixer = lazy(() => import('./AstCodeMixer.tsx'))
const CodeMixer = lazy(() => import('./CodeMixer.tsx'))
const DiagramMixer = lazy(() => import('./DiagramMixer.tsx'))
const HtmlSectionMixer = lazy(() => import('./HtmlSectionMixer.tsx'))
const SlideMixer = lazy(() => import('./SlideMixer.tsx'))
const TableMixer = lazy(() => import('./TableMixer.tsx'))

export type MultimodalMixerProps = {
  candidates: { id: string; label: string; roundLabel?: string; artifact: Artifact }[]
  allCandidates?: { id: string; label: string; roundLabel: string; format: Format; artifact: Artifact }[]
  roundId: string
  close: () => void
  review: () => void
}

type MixerKind = 'app' | 'slide' | 'diagram' | 'code' | 'html' | 'table' | 'document'

function detectMixerKind(list: MultimodalMixerProps['candidates']): MixerKind {
  if (list.some((c) => c.artifact.app?.mode === 'a2ui')) return 'app'
  if (list.some((c) => (c.artifact.slides?.length ?? 0) > 0)) return 'slide'
  if (list.some((c) => Boolean(c.artifact.diagram?.code.trim()))) return 'diagram'
  const hasFiles = list.some((c) => Object.keys(c.artifact.files).length > 0)
  if (hasFiles) {
    const hasMultiOrNonHtmlCode = list.some((c) => {
      const keys = Object.keys(c.artifact.files)
      if (!keys.length) return false
      return keys.length > 1 || !Object.hasOwn(c.artifact.files, 'index.html')
    })
    if (hasMultiOrNonHtmlCode) return 'code'
    if (list.some((c) => Object.hasOwn(c.artifact.files, 'index.html'))) return 'html'
  }
  if (list.some((c) => Boolean(c.artifact.table))) return 'table'
  return 'document'
}

function isCompatibleArtifact(artifact: Artifact, kind: MixerKind): boolean {
  if (kind === 'app') return artifact.app?.mode === 'a2ui'
  if (kind === 'slide') return (artifact.slides?.length ?? 0) > 0
  if (kind === 'diagram') return Boolean(artifact.diagram?.code.trim())
  if (kind === 'code') return Object.keys(artifact.files).length > 0
  if (kind === 'html') return Boolean(artifact.files['index.html'])
  if (kind === 'table') return Boolean(artifact.table)
  return (
    !artifact.table &&
    !artifact.diagram?.code.trim() &&
    Object.keys(artifact.files).length === 0 &&
    Boolean(artifact.summary.trim() || artifact.markdown.trim())
  )
}

export default function MultimodalMixer(props: MultimodalMixerProps): JSX.Element {
  const { candidates, allCandidates, roundId, close, review } = props
  const app = useApp()
  const [extraIds, setExtraIds] = useState<string[]>([])
  const [astMode, setAstMode] = useState(false)

  const kind = useMemo(() => detectMixerKind(candidates), [candidates])

  const baseIds = useMemo(() => new Set(candidates.map((c) => c.id)), [candidates])

  const compatiblePool = useMemo(() => {
    if (!allCandidates?.length) return []
    const seen = new Set(baseIds)
    const out: NonNullable<MultimodalMixerProps['allCandidates']> = []
    for (const item of allCandidates) {
      if (seen.has(item.id)) continue
      if (!isCompatibleArtifact(item.artifact, kind)) continue
      seen.add(item.id)
      out.push(item)
    }
    return out
  }, [allCandidates, baseIds, kind])

  const activeExtras = useMemo(() => {
    const byId = new Map(compatiblePool.map((item) => [item.id, item]))
    return extraIds.flatMap((id) => {
      const item = byId.get(id)
      return item ? [item] : []
    })
  }, [compatiblePool, extraIds])

  const mergedCandidates = useMemo(() => {
    const baseLabelCounts = new Map<string, number>()
    for (const c of candidates) baseLabelCounts.set(c.label, (baseLabelCounts.get(c.label) ?? 0) + 1)
    const normalizedBase = candidates.map((c) => ({
      ...c,
      label: (baseLabelCounts.get(c.label) ?? 0) > 1 && c.roundLabel ? `${c.roundLabel} ${c.label}` : c.label,
    }))
    const usedLabels = new Set(normalizedBase.map((c) => c.label))
    const extras = activeExtras.map((item) => {
      const uniqueLabel = usedLabels.has(item.label) ? `${item.roundLabel} ${item.label}` : item.label
      usedLabels.add(uniqueLabel)
      return {
        id: item.id,
        label: uniqueLabel,
        roundLabel: item.roundLabel,
        artifact: item.artifact,
      }
    })
    return [...normalizedBase, ...extras]
  }, [candidates, activeExtras])

  function toggleExtra(id: string) {
    setExtraIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const remainingCount = compatiblePool.length - activeExtras.length
  const crossRoundSlot =
    compatiblePool.length > 0 ? (
      <div className="flex flex-none flex-wrap items-center gap-1.5 rounded-md border border-line bg-soft/80 px-2.5 py-1.5 text-xs">
        <Menu
          label="다른 탐색의 호환 원문"
          trigger={
            <button type="button" className={btn('secondary', 'sm', '!min-h-7 !px-2.5 !text-xs')}>
              <Plus size={13} />
              다른 탐색 원문 추가
              {remainingCount > 0 && <span className="text-muted">({remainingCount})</span>}
            </button>
          }
          options={compatiblePool.map((item) => {
            const added = extraIds.includes(item.id)
            return {
              label: `${item.roundLabel} ${item.label} · ${clean(item.artifact.title, 34)}`,
              detail: clean(item.artifact.summary || item.artifact.markdown, 56) || undefined,
              selected: added,
              run: () => toggleExtra(item.id),
            }
          })}
        />
        {activeExtras.length > 0 ? (
          activeExtras.map((item) => (
            <span
              key={item.id}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-accent-edge bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-link"
            >
              <Layers size={11} className="shrink-0" />
              <span className="truncate">
                {item.roundLabel} {item.label} · {clean(item.artifact.title, 20)}
              </span>
              <button
                type="button"
                className="inline-grid h-6 w-6 min-h-6 min-w-6 shrink-0 place-items-center rounded-full hover:bg-accent/20"
                aria-label={`${item.roundLabel} ${item.label} 원문 빼기`}
                onClick={() => toggleExtra(item.id)}
              >
                <X size={12} />
              </button>
            </span>
          ))
        ) : (
          <span className="text-[11px] text-muted">다른 회차의 결과도 함께 조합할 수 있습니다.</span>
        )}
      </div>
    ) : undefined

  const fallback = <Busy text="조합기를 불러오는 중…" />

  if (kind === 'app') {
    return (
      <Suspense fallback={fallback}>
        <AppMixer
          candidates={mergedCandidates}
          roundId={roundId}
          headerExtra={crossRoundSlot}
          close={close}
          review={review}
        />
      </Suspense>
    )
  }

  if (kind === 'slide') {
    return (
      <Suspense fallback={fallback}>
        <SlideMixer
          candidates={mergedCandidates}
          roundId={roundId}
          headerExtra={crossRoundSlot}
          close={close}
          review={review}
        />
      </Suspense>
    )
  }

  if (kind === 'diagram') {
    return (
      <Suspense fallback={fallback}>
        <DiagramMixer
          candidates={mergedCandidates}
          roundId={roundId}
          headerExtra={crossRoundSlot}
          close={close}
          review={review}
        />
      </Suspense>
    )
  }

  if (kind === 'code') {
    const modeToggle = (
      <div className="flex flex-wrap items-center gap-2">
        {crossRoundSlot}
        <button
          type="button"
          className={btn(astMode ? 'primary' : 'secondary', 'sm', '!min-h-7 !px-2.5 !text-xs')}
          aria-pressed={astMode}
          onClick={() => setAstMode((v) => !v)}
        >
          {astMode ? '파일 단위 조합으로 전환' : 'AST 구조 단위 조합'}
        </button>
      </div>
    )
    return (
      <Suspense fallback={fallback}>
        {astMode ? (
          <AstCodeMixer
            candidates={mergedCandidates}
            roundId={roundId}
            headerExtra={modeToggle}
            close={close}
            review={review}
          />
        ) : (
          <CodeMixer
            candidates={mergedCandidates}
            roundId={roundId}
            headerExtra={modeToggle}
            close={close}
            review={review}
          />
        )}
      </Suspense>
    )
  }

  if (kind === 'html') {
    return (
      <Suspense fallback={fallback}>
        <HtmlSectionMixer
          candidates={mergedCandidates}
          roundId={roundId}
          headerExtra={crossRoundSlot}
          close={close}
          review={review}
        />
      </Suspense>
    )
  }

  if (kind === 'table') {
    return (
      <Suspense fallback={fallback}>
        <TableMixer
          candidates={mergedCandidates}
          roundId={roundId}
          headerExtra={crossRoundSlot}
          close={close}
          review={review}
        />
      </Suspense>
    )
  }

  const sources: SourceDocument[] = mergedCandidates.map((c) => ({
    id: c.id,
    letter: c.label,
    roundLabel: c.roundLabel,
    artifact: c.artifact,
  }))

  return (
    <Suspense fallback={fallback}>
      <DocumentMixer
        sources={sources}
        roundId={roundId}
        headerExtra={crossRoundSlot}
        close={close}
        review={review}
        saved={() => {
          app.notify('새 문서를 만들었습니다. 사용한 원문은 탐색 지도에서 다시 열 수 있습니다.')
          close()
        }}
      />
    </Suspense>
  )
}
