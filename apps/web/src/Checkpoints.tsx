import { useEffect, useState } from 'react'
import {
  BookmarkPlus,
  History,
  RotateCcw,
  Trash2,
  Layers,
  Save,
  LoaderCircle,
  ArrowRight,
} from 'lucide-react'
import type { Checkpoint, Project } from '@idk/contracts'
import { isActive } from '@idk/contracts'
import { useApp } from './state.tsx'
import { Empty, IconButton, Modal, classNames, clean, failText } from './common.tsx'
import { Skeleton } from './ui/Skeleton.tsx'
import { checkpoints, removePoint, savePoint } from './api.ts'

const kinds = { manual: '직접 저장', automatic: '복원 전', recovery: '복구 사본' }

type CheckpointExtended = Checkpoint & {
  candidates?: number
  pins?: number
  decisions?: number
}

type RestoreDiff = {
  rounds: { current: number; target: number; delta: number }
  candidates?: { current: number; target: number; delta: number }
  pins?: { current: number; target: number; delta: number }
  decisions?: { current: number; target: number; delta: number }
  currentCandidates: number
  currentPins: number
  currentDecisions: number
  setAsideRounds: { index: number; label: string }[]
  diverged: boolean
}

function buildRestoreDiff(p: Project, item: CheckpointExtended): RestoreDiff {
  const s = p.state
  const currRounds = s.rounds.length
  const currCandidates = s.rounds.reduce((sum, r) => sum + r.candidates.length, 0)
  const currPins = s.pins.length
  const currDecisions = s.decisions.length

  const rounds = { current: currRounds, target: item.rounds, delta: item.rounds - currRounds }

  // Prefer explicit snapshot counts if provided by server metadata.
  if (
    typeof item.candidates === 'number' &&
    typeof item.pins === 'number' &&
    typeof item.decisions === 'number'
  ) {
    return {
      rounds,
      candidates: {
        current: currCandidates,
        target: item.candidates,
        delta: item.candidates - currCandidates,
      },
      pins: { current: currPins, target: item.pins, delta: item.pins - currPins },
      decisions: { current: currDecisions, target: item.decisions, delta: item.decisions - currDecisions },
      currentCandidates: currCandidates,
      currentPins: currPins,
      currentDecisions: currDecisions,
      setAsideRounds: [],
      diverged: item.rounds > currRounds,
    }
  }

  if (item.rounds === 0) {
    return {
      rounds,
      candidates: { current: currCandidates, target: 0, delta: -currCandidates },
      pins: { current: currPins, target: 0, delta: -currPins },
      decisions: { current: currDecisions, target: 0, delta: -currDecisions },
      currentCandidates: currCandidates,
      currentPins: currPins,
      currentDecisions: currDecisions,
      setAsideRounds: s.rounds.map((r, i) => ({
        index: i + 1,
        label: clean(r.change || r.goal || '탐색', 42),
      })),
      diverged: false,
    }
  }

  // When the checkpoint is an ancestor along the current append-only round history,
  // derive exact candidate/pin/decision counts from that prefix.
  const canMatchPrefix =
    item.kind !== 'recovery' &&
    item.rounds <= currRounds &&
    (s.rounds[item.rounds - 1]?.createdAt ?? '') <= item.createdAt

  if (canMatchPrefix) {
    const prefix = s.rounds.slice(0, item.rounds)
    const targetCandidates = prefix.reduce((sum, r) => sum + r.candidates.length, 0)
    const lastRound = prefix.at(-1)
    const targetPins = lastRound ? lastRound.pins.length : 0
    const targetDecisions = lastRound ? lastRound.decisions.length : 0
    return {
      rounds,
      candidates: {
        current: currCandidates,
        target: targetCandidates,
        delta: targetCandidates - currCandidates,
      },
      pins: { current: currPins, target: targetPins, delta: targetPins - currPins },
      decisions: {
        current: currDecisions,
        target: targetDecisions,
        delta: targetDecisions - currDecisions,
      },
      currentCandidates: currCandidates,
      currentPins: currPins,
      currentDecisions: currDecisions,
      setAsideRounds: s.rounds.slice(item.rounds).map((r, idx) => ({
        index: item.rounds + idx + 1,
        label: clean(r.change || r.goal || '탐색', 42),
      })),
      diverged: false,
    }
  }

  return {
    rounds,
    currentCandidates: currCandidates,
    currentPins: currPins,
    currentDecisions: currDecisions,
    setAsideRounds: [],
    diverged: true,
  }
}

function DeltaPill({ delta }: { delta: number }) {
  if (delta === 0)
    return (
      <span className="rounded-xs bg-inset px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-muted">
        변화 없음
      </span>
    )
  const positive = delta > 0
  return (
    <span
      className={classNames(
        'rounded-xs px-1.5 py-0.5 text-[11px] font-semibold tabular-nums',
        positive ? 'bg-good-bg text-good' : 'bg-caution-bg text-caution',
      )}
    >
      {positive ? `+${delta}` : delta}
    </span>
  )
}

function RestorePreview({ p, item }: { p: Project; item: CheckpointExtended }) {
  const diff = buildRestoreDiff(p, item)
  const rows: {
    label: string
    unit: string
    stat?: { current: number; target: number; delta: number }
    fallbackCurrent: number
  }[] = [
    { label: '탐색', unit: '회', stat: diff.rounds, fallbackCurrent: diff.rounds.current },
    { label: '후보', unit: '개', stat: diff.candidates, fallbackCurrent: diff.currentCandidates },
    { label: '고정 조건', unit: '개', stat: diff.pins, fallbackCurrent: diff.currentPins },
    { label: '확정 결정', unit: '개', stat: diff.decisions, fallbackCurrent: diff.currentDecisions },
  ]

  return (
    <div className="mb-2.5 rounded-sm border border-line bg-panel p-2.5 text-xs">
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-line pb-1.5">
        <strong className="font-semibold text-ink">복원 전 비교 요약</strong>
        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted tabular-nums">
          v{p.revision}
          <ArrowRight size={11} />v{item.revision}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {rows.map((row) => (
          <div
            key={row.label}
            className="flex items-center justify-between gap-1.5 rounded-xs bg-soft px-2 py-1.5"
          >
            <div className="min-w-0">
              <span className="block text-[11px] text-muted">{row.label}</span>
              {row.stat ? (
                <span className="inline-flex items-center gap-1 font-semibold tabular-nums text-ink">
                  {row.stat.current}
                  {row.unit}
                  <ArrowRight size={10} className="text-muted" />
                  {row.stat.target}
                  {row.unit}
                </span>
              ) : (
                <span className="font-medium tabular-nums text-body">
                  현재 {row.fallbackCurrent}
                  {row.unit}
                </span>
              )}
            </div>
            {row.stat ? (
              <DeltaPill delta={row.stat.delta} />
            ) : (
              <span className="rounded-xs bg-inset px-1.5 py-0.5 text-[10px] font-medium text-muted">
                다른 분기
              </span>
            )}
          </div>
        ))}
      </div>
      {diff.setAsideRounds.length > 0 && (
        <div className="mt-2 border-t border-line pt-2 text-[11px] text-muted">
          <span className="font-semibold text-body">
            이후 탐색 {diff.setAsideRounds.length}회(‘복원 전’ 지점에 자동 보관):
          </span>
          <ul className="mt-1 space-y-0.5 pl-3 list-disc">
            {diff.setAsideRounds.slice(0, 3).map((r) => (
              <li key={r.index} className="truncate">
                {r.index}차 · {r.label}
              </li>
            ))}
            {diff.setAsideRounds.length > 3 && <li>외 {diff.setAsideRounds.length - 3}회</li>}
          </ul>
        </div>
      )}
      {diff.diverged && (
        <p className="mt-2 text-[11px] text-muted">
          현재 작업과 분기가 다른 저장 지점입니다. 복원 시 현재 상태는 ‘복원 전’ 지점으로 자동 보관됩니다.
        </p>
      )}
    </div>
  )
}

function CheckpointsSkeleton() {
  return (
    <div className="grid gap-3 pt-1" role="status" aria-label="저장 지점을 불러오는 중">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3 border-t border-line pt-3.5">
          <Skeleton className="h-8 w-8 rounded-[10px]" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3 w-48" />
          </div>
          <Skeleton className="h-8 w-14" />
        </div>
      ))}
    </div>
  )
}

export default function Checkpoints() {
  const app = useApp()
  const p = app.project!
  const [list, refresh] = useState<CheckpointExtended[]>()
  const [name, setName] = useState('')
  const [selected, pick] = useState<{ op: 'restore' | 'delete'; point: CheckpointExtended }>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const canWrite = !app.saving && !app.unsaved && !busy
  const running = app.jobs.some(isActive)
  useEffect(() => {
    let active = true
    void checkpoints(p.id)
      .then((r) => {
        if (active) refresh(r.items)
      })
      .catch((e) => {
        if (active) fail(failText(e))
      })
    return () => {
      active = false
    }
  }, [p.id])
  async function run(action: () => Promise<void>) {
    if (busy) return
    wait(true)
    fail('')
    try {
      await action()
    } catch (e) {
      fail(failText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="저장 지점"
      description="탐색과 결정을 원하는 시점에 묶어 두세요. 모델을 다시 호출하거나 원본 코드를 바꾸지 않습니다."
      close={() => {
        if (!busy) app.show(undefined)
      }}
    >
      <div className="grid min-w-0 gap-3">
        <form
          className="flex items-end gap-2.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (!canWrite || !name.trim()) return
            void run(async () => {
              const item = await savePoint(p, name.trim())
              refresh((items) => [item, ...(items ?? [])])
              setName('')
            })
          }}
        >
          <label className="field min-w-0 flex-1">
            지금 상태 저장
            <input
              required
              value={name}
              maxLength={90}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: 첫 화면 확정 전"
            />
          </label>
          <button
            type="submit"
            className="primary"
            disabled={!list || !name.trim() || !canWrite || list.length >= 32}
          >
            <BookmarkPlus size={16} />
            저장
          </button>
        </form>
        <div className="flex justify-between text-[11px] tabular-nums text-muted min-[441px]:text-xs">
          <span>
            현재 버전 {p.revision} · 탐색 {p.state.rounds.length}회
          </span>
          <span>{list?.length ?? 0} / 32</span>
        </div>
        {running && <p className="notice">진행 중인 실행이 끝나면 복원할 수 있습니다.</p>}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {!list && !error ? (
          <CheckpointsSkeleton />
        ) : list?.length === 0 ? (
          <Empty
            icon={<History />}
            title="아직 저장 지점이 없습니다."
            description="다른 방향을 시도하기 전에 현재 상태를 남겨 두세요."
          />
        ) : null}
        {list?.map((item) => (
          <div key={item.id} className="checkpoint-item min-w-0 border-t border-line pt-3.5 pb-0.5">
            <div className="flex items-center gap-1.5 min-[441px]:gap-2.5">
              <span
                className={classNames(
                  'hidden h-8 w-8 flex-none place-items-center rounded-[10px] min-[441px]:grid',
                  item.kind === 'recovery'
                    ? 'bg-caution-bg text-caution'
                    : item.kind === 'automatic'
                      ? 'bg-good-bg text-good'
                      : 'bg-accent-soft text-link',
                )}
              >
                {item.kind === 'automatic' ? (
                  <History size={17} />
                ) : item.kind === 'recovery' ? (
                  <Save size={17} />
                ) : (
                  <Layers size={17} />
                )}
              </span>
              <div className="min-w-0 flex-1 text-sm break-words">
                <strong className="font-semibold text-ink">{item.name}</strong>
                <small className="mt-0.5 flex justify-between text-xs leading-normal text-muted">
                  {kinds[item.kind]} · {item.rounds}회 ·{' '}
                  {new Date(item.createdAt).toLocaleString('ko-KR', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                </small>
              </div>
              <button
                type="button"
                className="secondary small shrink-0"
                disabled={!canWrite || running}
                onClick={() => pick({ point: item, op: 'restore' })}
              >
                복원
              </button>
              <IconButton
                label={item.name + ' 저장 지점 삭제'}
                className="shrink-0"
                disabled={busy}
                onClick={() => pick({ point: item, op: 'delete' })}
              >
                <Trash2 size={16} />
              </IconButton>
            </div>
            {selected?.point.id === item.id && (
              <div className="mt-2.5 animate-[idk-fade_140ms_ease-out] rounded-md border border-line bg-soft px-3.5 py-3 text-[13px] leading-relaxed text-body">
                {selected.op === 'restore' && <RestorePreview p={p} item={item} />}
                <p>
                  {selected.op === 'restore'
                    ? '현재 상태를 자동으로 보관하고 선택한 시점으로 돌아갑니다. 실행 내역과 첨부 보관함은 유지됩니다.'
                    : '이 저장 지점을 영구 삭제합니다. 현재 프로젝트와 다른 지점은 유지됩니다.'}
                </p>
                <div className="row end mt-2.5">
                  <button
                    type="button"
                    className="ghost small"
                    disabled={busy}
                    onClick={() => pick(undefined)}
                  >
                    취소
                  </button>
                  <button
                    className={classNames('primary small', selected.op === 'delete' && 'danger-fill')}
                    type="button"
                    disabled={busy || (selected.op === 'restore' && (running || !canWrite))}
                    onClick={() =>
                      void run(async () => {
                        if (selected.op === 'delete') {
                          await removePoint(p.id, item.id)
                          refresh((rows) => rows?.filter((v) => v.id !== item.id))
                        } else await app.restorePoint(item.id)
                        pick(undefined)
                      })
                    }
                  >
                    {busy ? (
                      <LoaderCircle className="spin" size={14} />
                    ) : selected.op === 'restore' ? (
                      <RotateCcw size={14} />
                    ) : null}
                    {selected.op === 'restore' ? '이 시점으로 복원' : '영구 삭제'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
        {list && list.length >= 32 && (
          <p className="notice">
            저장 지점이 최대 개수(32개)에 도달했습니다. 복원 시에는 오래된 자동 사본을 정리하거나 복원 전 자동
            사본을 보존하며, 새 수동 지점을 추가하려면 기존 지점을 정리하세요.
          </p>
        )}
      </div>
    </Modal>
  )
}
