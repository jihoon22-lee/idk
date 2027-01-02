import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, CheckSquare, Square } from 'lucide-react'
import { composeApp, type AppNodePiece, type BindConflictStrategy } from '@idk/engine/composition'
import type { A2UINode, Artifact } from '@idk/contracts/lite'
import { useApp } from '../state.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import { MixerShell } from './MixerShell.tsx'

type SourceApp = { id: string; label: string; artifact: Artifact }

type PickableNode = {
  key: string
  candidateId: string
  candidateLabel: string
  node: A2UINode
}

function collectTopLevelNodes(candidates: SourceApp[]): PickableNode[] {
  const out: PickableNode[] = []
  for (const c of candidates) {
    if (c.artifact.app?.mode !== 'a2ui') continue
    const roots = c.artifact.app.nodes
    const entries =
      roots.length === 1 && roots[0]?.children?.length && ['Surface', 'Column'].includes(roots[0].type)
        ? roots[0].children
        : roots
    for (const node of entries) {
      out.push({
        key: `${c.id}:${node.id}`,
        candidateId: c.id,
        candidateLabel: c.label,
        node,
      })
    }
  }
  return out
}

export default function AppMixer({
  candidates,
  roundId,
  headerExtra,
  close,
  review,
}: {
  candidates: SourceApp[]
  roundId: string
  headerExtra?: ReactNode
  close: () => void
  review: () => void
}) {
  const app = useApp()
  const pool = useMemo(() => collectTopLevelNodes(candidates), [candidates])
  const [title, setTitle] = useState('앱 컴포넌트 조합')
  const [conflictStrategy, setConflictStrategy] = useState<BindConflictStrategy>('prefer_left')
  const [pickedKeys, setPickedKeys] = useState<string[]>(() => pool.slice(0, 6).map((item) => item.key))
  const [saving, setSaving] = useState(false)

  const byKey = useMemo(() => new Map(pool.map((item) => [item.key, item])), [pool])
  const orderedPicked = pickedKeys.flatMap((key) => {
    const item = byKey.get(key)
    return item ? [item] : []
  })
  const uniqueParents = new Set(orderedPicked.map((item) => item.candidateId)).size

  function toggle(key: string) {
    setPickedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }

  function move(key: string, dir: -1 | 1) {
    setPickedKeys((prev) => {
      const idx = prev.indexOf(key)
      const nextIdx = idx + dir
      if (idx === -1 || nextIdx < 0 || nextIdx >= prev.length) return prev
      const copy = [...prev]
      const [moved] = copy.splice(idx, 1)
      copy.splice(nextIdx, 0, moved!)
      return copy
    })
  }

  function save() {
    if (uniqueParents < 2 || !orderedPicked.length || saving) return
    setSaving(true)
    const pieces: AppNodePiece[] = orderedPicked.map((item) => ({
      candidateId: item.candidateId,
      node: item.node,
    }))
    app.safe(async () => {
      try {
        await app.update((s) => composeApp(s, app.jobs, roundId, title, pieces, conflictStrategy))
        app.notify('모델 호출 없이 선언적 앱(A2UI) 컴포넌트를 조합했습니다.')
        close()
      } finally {
        setSaving(false)
      }
    })
  }

  return (
    <MixerShell
      title="앱 컴포넌트 조합 (A2UI)"
      description="모델 호출 없이 서로 다른 후보의 컴포넌트를 골라 새 앱으로 합칩니다."
      onClose={close}
      headerExtra={headerExtra}
      onReview={review}
      onSave={save}
      saving={saving}
      saveDisabled={uniqueParents < 2 || !orderedPicked.length || !title.trim()}
      statusLeft={
        <span>
          선택됨 <b className="tabular-nums text-ink">{orderedPicked.length}</b>개 · 출처{' '}
          <b className="tabular-nums text-ink">{uniqueParents}</b>개
        </span>
      }
      statusRight={
        uniqueParents < 2 ? (
          <span className="text-caution">두 개 이상의 후보에서 컴포넌트를 선택하세요.</span>
        ) : undefined
      }
      toolbar={
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="조합 결과 제목"
            placeholder="결과 제목"
            className="flex-1 min-w-[180px] rounded-sm border border-edge bg-surface px-2.5 py-1.5 text-sm text-ink"
          />
          <label className="flex items-center gap-1.5 text-xs font-medium text-body">
            <span>바인딩 충돌</span>
            <select
              className={ui.select + ' !min-h-8 text-xs'}
              value={conflictStrategy}
              onChange={(e) => setConflictStrategy(e.target.value as BindConflictStrategy)}
            >
              <option value="prefer_left">먼저 선택한 값 유지</option>
              <option value="prefer_right">나중 값으로 덮어쓰기</option>
              <option value="namespace">이름공간 분리 (s1/s2)</option>
            </select>
          </label>
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-3 min-h-0 flex-1 max-[680px]:grid-cols-1 overflow-auto">
        <div className="flex flex-col gap-1.5 rounded-md border border-line bg-soft p-2.5 overflow-auto">
          <h4 className="text-xs font-semibold text-muted px-1">후보 컴포넌트</h4>
          {pool.map((item) => {
            const active = pickedKeys.includes(item.key)
            const labelText =
              typeof item.node.props?.title === 'string'
                ? item.node.props.title
                : typeof item.node.props?.label === 'string'
                  ? item.node.props.label
                  : item.node.id
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                className={
                  'flex items-center gap-2 rounded-sm border px-2.5 py-2 text-left text-xs transition-colors ' +
                  (active
                    ? 'border-accent-edge bg-accent-soft text-ink'
                    : 'border-line bg-panel text-body hover:bg-surface-hover')
                }
                onClick={() => toggle(item.key)}
              >
                {active ? (
                  <CheckSquare size={14} className="text-accent shrink-0" />
                ) : (
                  <Square size={14} className="text-muted shrink-0" />
                )}
                <span className="truncate font-semibold">{labelText}</span>
                <span className="ml-auto shrink-0 rounded-xs bg-inset px-1.5 py-0.5 text-[10px] font-medium text-muted">
                  {item.candidateLabel} · {item.node.type}
                </span>
              </button>
            )
          })}
        </div>
        <div className="flex flex-col gap-1.5 rounded-md border border-line bg-panel p-2.5 overflow-auto">
          <h4 className="text-xs font-semibold text-muted px-1">조합 순서</h4>
          {orderedPicked.length === 0 ? (
            <p className="p-3 text-xs text-muted">왼쪽에서 포함할 컴포넌트를 선택하세요.</p>
          ) : (
            orderedPicked.map((item, idx) => (
              <div
                key={item.key}
                className="flex items-center gap-2 rounded-sm border border-line bg-soft px-2.5 py-1.5 text-xs"
              >
                <span className="tabular-nums text-muted w-4">{idx + 1}</span>
                <span className="flex-1 min-w-0 truncate font-medium text-ink">
                  {item.node.type} · {item.node.id}
                </span>
                <span className="text-[10px] text-muted shrink-0">{item.candidateLabel}</span>
                <button
                  type="button"
                  className={btn('ghost', 'sm', '!min-h-6 !px-1')}
                  aria-label="위로 이동"
                  disabled={idx === 0}
                  onClick={() => move(item.key, -1)}
                >
                  <ArrowUp size={12} />
                </button>
                <button
                  type="button"
                  className={btn('ghost', 'sm', '!min-h-6 !px-1')}
                  aria-label="아래로 이동"
                  disabled={idx === orderedPicked.length - 1}
                  onClick={() => move(item.key, 1)}
                >
                  <ArrowDown size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </MixerShell>
  )
}
