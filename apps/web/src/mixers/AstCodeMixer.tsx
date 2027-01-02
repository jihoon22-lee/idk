import { useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckSquare, FileCode2, Square } from 'lucide-react'
import type { Artifact, AstMixPlan, AstUnit } from '@idk/contracts/lite'
import { AstConflictError, composeAstCode, extractAstUnits, type AstConflict } from '@idk/engine/ast-mix'
import { classNames } from '../common.tsx'
import { useApp } from '../state.tsx'
import { btn } from '../ui/primitives.tsx'
import { MixerShell } from './MixerShell.tsx'

type SourceCode = { id: string; label: string; artifact: Artifact }

export default function AstCodeMixer({
  candidates,
  roundId,
  headerExtra,
  close,
  review,
}: {
  candidates: SourceCode[]
  roundId: string
  headerExtra?: ReactNode
  close: () => void
  review: () => void
}) {
  const app = useApp()
  const allPaths = useMemo(() => {
    const set = new Set<string>()
    for (const c of candidates) {
      for (const path of Object.keys(c.artifact.files)) set.add(path)
    }
    return [...set].sort()
  }, [candidates])

  const [activePath, setActivePath] = useState(allPaths[0] ?? '')
  const [title, setTitle] = useState('AST 구조 코드 조합')
  const [selectedIdsByPath, setSelectedIdsByPath] = useState<Record<string, string[]>>({})
  const [resolutions, setResolutions] = useState<Record<string, 'left' | 'right' | 'both'>>({})
  const [conflicts, setConflicts] = useState<AstConflict[]>([])
  const [saving, setSaving] = useState(false)

  const unitsByCandidate = useMemo(() => {
    const path = activePath || allPaths[0] || ''
    if (!path) return []
    return candidates.map((c) => {
      const src = c.artifact.files[path] ?? ''
      return {
        candidate: c,
        units: src ? extractAstUnits(c.id, path, src) : ([] as AstUnit[]),
      }
    })
  }, [activePath, allPaths, candidates])

  const selectedSet = useMemo(
    () => new Set(selectedIdsByPath[activePath] ?? []),
    [selectedIdsByPath, activePath],
  )

  const totalSelected = useMemo(
    () => Object.values(selectedIdsByPath).reduce((sum, list) => sum + list.length, 0),
    [selectedIdsByPath],
  )

  function toggleUnit(path: string, unitId: string) {
    setConflicts([])
    setSelectedIdsByPath((prev) => {
      const curr = prev[path] ?? []
      const next = curr.includes(unitId) ? curr.filter((x) => x !== unitId) : [...curr, unitId]
      return { ...prev, [path]: next }
    })
  }

  function save() {
    if (saving || totalSelected === 0) return
    const files: AstMixPlan['files'] = Object.entries(selectedIdsByPath)
      .filter(([, ids]) => ids.length > 0)
      .map(([path, selectedUnitIds]) => {
        const fileResolutions: Record<string, 'left' | 'right' | 'both'> = {}
        for (const [k, v] of Object.entries(resolutions)) {
          if (k.startsWith(`${path}:`)) fileResolutions[k] = v
        }
        return {
          path,
          strategy: 'unit_pick' as const,
          selectedUnitIds,
          ...(Object.keys(fileResolutions).length ? { conflictResolutions: fileResolutions } : {}),
        }
      })
    setSaving(true)
    app.safe(async () => {
      try {
        await app.update((s) => composeAstCode(s, app.jobs, roundId, { title, files }))
        setConflicts([])
        app.notify('모델 호출 없이 AST 구조 단위를 조합했습니다.')
        close()
      } catch (err) {
        if (err instanceof AstConflictError) {
          setConflicts(err.conflicts)
          return
        }
        throw err
      } finally {
        setSaving(false)
      }
    })
  }

  return (
    <MixerShell
      title="AST 구조 코드 조합"
      description="모델 호출 없이 함수·컴포넌트·훅·CSS 블록 단위로 코드를 골라 병합합니다. import는 자동 합집합·중복 제거됩니다."
      onClose={close}
      headerExtra={headerExtra}
      onReview={review}
      onSave={save}
      saving={saving}
      saveDisabled={totalSelected === 0 || !title.trim()}
      statusLeft={
        <span>
          선택한 구조 단위 <b className="tabular-nums text-ink">{totalSelected}</b>개
        </span>
      }
      statusRight={
        conflicts.length > 0 ? (
          <span className="text-caution">충돌 {conflicts.length}건의 해결 방식을 선택하세요.</span>
        ) : undefined
      }
      toolbar={
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="AST 조합 결과 제목"
            className="flex-1 min-w-[180px] rounded-sm border border-edge bg-surface px-2.5 py-1.5 text-sm text-ink"
          />
          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="조합할 파일 선택">
            {allPaths.map((p) => (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={activePath === p}
                className={btn(
                  activePath === p ? 'primary' : 'ghost',
                  'sm',
                  '!min-h-7 !px-2 !text-xs font-mono',
                )}
                onClick={() => setActivePath(p)}
              >
                <FileCode2 size={12} />
                {p}
              </button>
            ))}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3 min-h-0 flex-1 overflow-auto">
        {conflicts.length > 0 && (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-md border border-caution/40 bg-caution-bg p-3 text-xs"
          >
            <div className="flex items-center gap-1.5 font-semibold text-caution">
              <AlertTriangle size={14} />
              동일 심볼 충돌 감지
            </div>
            {conflicts.map((conflict) => {
              const choice = resolutions[conflict.key]
              return (
                <div key={conflict.key} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-ink">{conflict.name}</span>
                  <div className="flex items-center gap-1">
                    {(['left', 'right', 'both'] as const).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        aria-pressed={choice === opt}
                        className={btn(
                          choice === opt ? 'primary' : 'secondary',
                          'sm',
                          '!min-h-6 !px-2 !text-[11px]',
                        )}
                        onClick={() => setResolutions((prev) => ({ ...prev, [conflict.key]: opt }))}
                      >
                        {opt === 'left' ? '앞 후보 유지' : opt === 'right' ? '뒤 후보 유지' : '둘 다 포함'}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 max-[680px]:grid-cols-1">
          {unitsByCandidate.map(({ candidate, units }) => (
            <section
              key={candidate.id}
              className="flex flex-col gap-1.5 rounded-md border border-line bg-soft p-2.5"
            >
              <header className="flex items-center justify-between px-1 text-xs font-semibold text-ink">
                <span>{candidate.label}</span>
                <span className="text-muted tabular-nums">{units.length}개 단위</span>
              </header>
              {units.length === 0 ? (
                <p className="p-2 text-xs text-muted">추출된 구조 단위가 없습니다.</p>
              ) : (
                units.map((u) => {
                  const picked = selectedSet.has(u.id)
                  return (
                    <button
                      key={u.id}
                      type="button"
                      aria-pressed={picked}
                      onClick={() => toggleUnit(activePath, u.id)}
                      className={classNames(
                        'flex items-start gap-2 rounded-sm border px-2.5 py-2 text-left text-xs transition-colors',
                        picked
                          ? 'border-accent-edge bg-accent-soft text-ink'
                          : 'border-line bg-panel text-body hover:bg-surface-hover',
                      )}
                    >
                      {picked ? (
                        <CheckSquare size={14} className="mt-0.5 shrink-0 text-accent" />
                      ) : (
                        <Square size={14} className="mt-0.5 shrink-0 text-muted" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded-xs bg-inset px-1.5 py-0.5 font-mono text-[10px] text-muted">
                            {u.kind}
                          </span>
                          <strong className="truncate font-mono text-ink">{u.name}</strong>
                          <span className="ml-auto shrink-0 text-[10px] text-muted tabular-nums">
                            L{u.startLine}–{u.endLine}
                          </span>
                        </div>
                      </div>
                    </button>
                  )
                })
              )}
            </section>
          ))}
        </div>
      </div>
    </MixerShell>
  )
}
