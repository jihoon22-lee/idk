import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  FileCheck2,
  Plus,
  Scale,
  Sparkles,
  Table2,
  Trash2,
  Zap,
} from 'lucide-react'
import type { Artifact, Chart } from '@idk/contracts'
import { composeTable } from '@idk/engine/composition'
import { Modal, IconButton, useLeaveWarning, useNarrow, clean, failText, classNames } from '../common.tsx'
import { askConfirm } from '../ConfirmDialog.tsx'
import { useApp } from '../state.tsx'
import { btn, ui } from '../ui/primitives.tsx'

export type TableMixerCandidate = {
  id: string
  label: string
  roundLabel?: string
  artifact: Artifact
}

type Props = {
  candidates: TableMixerCandidate[]
  roundId: string
  headerExtra?: ReactNode
  close: () => void
  review: () => void
}

type CriterionColumn = {
  id: string
  name: string
  weight: number
  exclusiveCandidateId?: string
}

type PickedRow = {
  key: string
  candidateId: string
  candidateLabel: string
  roundLabel?: string
  item: string
  values: Record<string, string>
}

function parseNumeric(raw: string): number {
  const s = raw.trim()
  if (!s) return Number.NaN
  const accounting = /^\(\s*(?:[₩$€£¥]\s*)?(\d[\d,]*(?:\.\d+)?)\s*(?:%|원|[₩$€£¥])?\s*\)$/.exec(s)
  if (accounting) return -Number(accounting[1].replace(/,/g, ''))
  const m = /^([+-])?\s*(?:[₩$€£¥]\s*)?([+-])?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:%|원|[₩$€£¥]|KRW|USD|EUR)?$/i.exec(
    s,
  )
  if (!m || (m[1] && m[2])) return Number.NaN
  const sign = m[1] === '-' || m[2] === '-' ? -1 : 1
  return sign * Number(m[3].replace(/,/g, ''))
}

export default function TableMixer({ candidates, roundId, headerExtra, close, review }: Props) {
  const app = useApp()
  const tableCandidates = useMemo(() => candidates.filter((c) => Boolean(c.artifact.table)), [candidates])
  const originalTitle = clean(app.project!.title, 100) + ' · 표 조합'
  const [title, setTitle] = useState(originalTitle)
  const [sourceIdx, setSourceIdx] = useState(0)
  const [itemHeader, setItemHeader] = useState(() => tableCandidates[0]?.artifact.table?.columns[0] ?? '항목')
  const [useWeights, setUseWeights] = useState(() =>
    tableCandidates.some((c) => Boolean(c.artifact.table?.weights?.length)),
  )
  const seq = useRef(0)

  // Discover all criteria columns available across all table candidates.
  const catalogColumns = useMemo(() => {
    const map = new Map<
      string,
      { name: string; defaultWeight: number; candidateIds: string[]; labels: string[] }
    >()
    for (const c of tableCandidates) {
      const t = c.artifact.table!
      t.columns.slice(1).forEach((col, i) => {
        const name = col.trim()
        if (!name) return
        const existing = map.get(name)
        const w = t.weights?.[i]
        if (!existing) {
          map.set(name, {
            name,
            defaultWeight: typeof w === 'number' && Number.isFinite(w) ? w : 1,
            candidateIds: [c.id],
            labels: [c.label],
          })
        } else {
          if (!existing.candidateIds.includes(c.id)) {
            existing.candidateIds.push(c.id)
            existing.labels.push(c.label)
          }
        }
      })
    }
    return [...map.values()]
  }, [tableCandidates])

  const [selectedCols, setSelectedCols] = useState<CriterionColumn[]>(() =>
    catalogColumns.slice(0, 23).map((col) => ({
      id: 'col-' + ++seq.current,
      name: col.name,
      weight: col.defaultWeight,
      exclusiveCandidateId: col.candidateIds.length === 1 ? col.candidateIds[0] : undefined,
    })),
  )
  const [newColName, setNewColName] = useState('')
  const [pickedRows, setPickedRows] = useState<PickedRow[]>([])
  const [mobileTab, setMobileTab] = useState<'sources' | 'result'>('sources')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const compact = useNarrow('(max-width:780px)')

  const dirty = pickedRows.length > 0 || title !== originalTitle
  useLeaveWarning(dirty)

  const safeIdx = Math.min(sourceIdx, Math.max(0, tableCandidates.length - 1))
  const currentSource = tableCandidates[safeIdx]
  const pickedRowKeys = useMemo(() => new Set(pickedRows.map((r) => r.key)), [pickedRows])
  const selectedColNames = useMemo(() => new Set(selectedCols.map((c) => c.name)), [selectedCols])

  const validCandidateIds = useMemo(() => new Set(tableCandidates.map((c) => c.id)), [tableCandidates])

  const parentIds = useMemo(() => {
    const ids = new Set<string>()
    for (const row of pickedRows) {
      if (row.candidateId) ids.add(row.candidateId)
    }
    for (const col of selectedCols) {
      if (col.exclusiveCandidateId && validCandidateIds.has(col.exclusiveCandidateId)) {
        ids.add(col.exclusiveCandidateId)
      }
    }
    return [...ids]
  }, [pickedRows, selectedCols, validCandidateIds])

  const weightedScores = useMemo(() => {
    if (!useWeights || !selectedCols.length) return []
    return pickedRows.map((row) => {
      let sum = 0
      let totalW = 0
      let found = false
      for (const col of selectedCols) {
        const val = parseNumeric(row.values[col.name] ?? '')
        if (Number.isFinite(val)) {
          sum += val * col.weight
          totalW += col.weight
          found = true
        }
      }
      return found && totalW > 0 ? sum / totalW : Number.NaN
    })
  }, [useWeights, selectedCols, pickedRows])

  const canSave =
    !!title.trim() &&
    !!itemHeader.trim() &&
    selectedCols.length >= 1 &&
    selectedCols.length <= 23 &&
    selectedCols.every((c) => !!c.name.trim()) &&
    pickedRows.length >= 1 &&
    pickedRows.length <= 1000 &&
    parentIds.length >= 2 &&
    !busy

  function toggleCatalogColumn(col: (typeof catalogColumns)[number]) {
    if (busy) return
    setError('')
    if (selectedColNames.has(col.name)) {
      if (selectedCols.length <= 1) return
      setSelectedCols((prev) => prev.filter((c) => c.name !== col.name))
    } else {
      if (selectedCols.length >= 23) return
      setSelectedCols((prev) => [
        ...prev,
        {
          id: 'col-' + ++seq.current,
          name: col.name,
          weight: col.defaultWeight,
          exclusiveCandidateId: col.candidateIds.length === 1 ? col.candidateIds[0] : undefined,
        },
      ])
    }
  }

  function addCustomColumn() {
    const cleanName = newColName.trim()
    if (!cleanName || selectedCols.length >= 23 || selectedColNames.has(cleanName)) return
    setSelectedCols((prev) => [...prev, { id: 'col-' + ++seq.current, name: cleanName, weight: 1 }])
    setNewColName('')
    setError('')
  }

  function moveColumn(i: number, delta: number) {
    const next = selectedCols.slice()
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setSelectedCols(next)
  }

  function addRowFromCandidate(c: TableMixerCandidate, rowIndex: number) {
    const table = c.artifact.table
    if (!table || busy) return
    const key = `${c.id}/${rowIndex}`
    if (pickedRowKeys.has(key)) return
    const rawRow = table.rows[rowIndex]
    if (!rawRow) return
    const values: Record<string, string> = {}
    table.columns.slice(1).forEach((colName, idx) => {
      values[colName.trim()] = rawRow[idx + 1] ?? ''
    })
    setPickedRows((prev) => [
      ...prev,
      {
        key,
        candidateId: c.id,
        candidateLabel: c.label,
        roundLabel: c.roundLabel,
        item: rawRow[0] ?? '',
        values,
      },
    ])
    setError('')
  }

  function addAllRowsFromCandidate(c: TableMixerCandidate) {
    const table = c.artifact.table
    if (!table || busy) return
    const toAdd: PickedRow[] = []
    table.rows.forEach((rawRow, rowIndex) => {
      const key = `${c.id}/${rowIndex}`
      if (pickedRowKeys.has(key)) return
      const values: Record<string, string> = {}
      table.columns.slice(1).forEach((colName, idx) => {
        values[colName.trim()] = rawRow[idx + 1] ?? ''
      })
      toAdd.push({
        key,
        candidateId: c.id,
        candidateLabel: c.label,
        roundLabel: c.roundLabel,
        item: rawRow[0] ?? '',
        values,
      })
    })
    if (toAdd.length) {
      setPickedRows((prev) => [...prev, ...toAdd].slice(0, 1000))
      setError('')
    }
  }

  function moveRow(i: number, delta: number) {
    const next = pickedRows.slice()
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setPickedRows(next)
  }

  async function requestClose() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: '표 조합 닫기',
        message: '조합 중인 표를 저장하지 않고 닫을까요?',
        confirmLabel: '저장하지 않고 닫기',
        danger: true,
      }))
    ) {
      close()
    }
  }

  async function requestReview() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: 'AI 조합 검토로 전환',
        message: '직접 조합 중인 표를 닫고 AI 조합을 검토할까요?',
        confirmLabel: '전환하기',
      }))
    ) {
      review()
    }
  }

  async function save() {
    if (!canSave) return
    setBusy(true)
    setError('')
    try {
      const chart: Chart = {
        columns: [itemHeader.trim(), ...selectedCols.map((c) => c.name.trim())],
        rows: pickedRows.map((row) => [row.item, ...selectedCols.map((col) => row.values[col.name] ?? '')]),
        ...(useWeights ? { weights: selectedCols.map((c) => c.weight) } : {}),
      }
      await app.update((s) => composeTable(s, app.jobs, roundId, title, chart, parentIds))
      app.notify('새 표 조합을 만들었습니다. 사용한 원문은 탐색 지도에서 다시 열 수 있습니다.')
      close()
    } catch (e) {
      setError(failText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="표 · 비교 매트릭스 조합"
      wide
      close={() => void requestClose()}
      description="여러 후보의 비교 기준 열과 대안 행을 골라 하나의 표로 합칩니다."
      contentClassName="w-[min(1100px,95vw)] h-[min(830px,92dvh)]"
      bodyClassName="flex flex-1 flex-col pb-2.5 max-[730px]:px-3.5"
      descriptionClassName="[@media(max-height:500px)]:hidden"
      footer={
        <div className="flex-none border-t border-line px-3 py-2.5 min-[731px]:px-6 min-[731px]:pt-3.5 min-[731px]:pb-5">
          {error && (
            <p role="alert" className="mb-2 text-[13px] font-medium break-words text-error">
              {error}
            </p>
          )}
          <div className="flex min-w-0 items-center justify-between gap-2.5">
            <button
              type="button"
              className="ghost small max-[730px]:gap-1 max-[730px]:px-2"
              disabled={busy}
              onClick={() => void requestReview()}
            >
              <Sparkles size={15} />
              AI 조합 검토
            </button>
            <button
              type="button"
              className="primary max-[730px]:gap-1 max-[730px]:px-3 max-[730px]:text-[13px]"
              disabled={!canSave}
              onClick={() => void save()}
            >
              <FileCheck2 size={16} />새 표 만들기
            </button>
          </div>
        </div>
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-none flex-wrap items-end gap-2.5">
          <label className="field flex-1 min-w-[200px]">
            새 표 제목
            <input
              maxLength={240}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                setError('')
              }}
              disabled={busy}
            />
          </label>
          <span className={classNames(ui.pillBase, ui.pillGood, 'h-9 self-end px-3')}>
            <Zap size={13} />
            모델 호출 없음 · 즉시 조합
          </span>
        </div>

        {headerExtra}

        {/* Criteria Columns & Weights Bar */}
        <div className="flex flex-none flex-col gap-2 rounded-lg border border-line bg-soft p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-xs font-semibold text-ink">
              기준 열 선택 ({selectedCols.length} / 23)
            </strong>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 cursor-pointer accent-accent"
                checked={useWeights}
                disabled={busy}
                onChange={(e) => setUseWeights(e.target.checked)}
              />
              <Scale size={13} className="text-accent" />
              의사결정 가중치 사용
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {catalogColumns.map((col) => {
              const active = selectedColNames.has(col.name)
              return (
                <button
                  key={col.name}
                  type="button"
                  aria-pressed={active}
                  disabled={busy}
                  className={classNames(
                    'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors',
                    active
                      ? 'border-accent bg-accent-soft text-link'
                      : 'border-edge bg-panel text-muted hover:border-edge-strong hover:text-ink',
                  )}
                  onClick={() => toggleCatalogColumn(col)}
                >
                  {active ? <Check size={11} /> : <Plus size={11} />}
                  <span>{col.name}</span>
                  <small className="text-[10px] opacity-75">{col.labels.join('·')}</small>
                </button>
              )
            })}
            <form
              className="inline-flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault()
                addCustomColumn()
              }}
            >
              <input
                type="text"
                aria-label="새 기준 열 추가"
                placeholder="새 기준 추가"
                maxLength={120}
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                className="h-7 w-28 rounded-sm border border-edge bg-panel px-2 text-xs text-ink"
              />
              <button
                type="submit"
                className={btn('secondary', 'sm', '!min-h-7 !px-2 !text-xs')}
                disabled={!newColName.trim() || selectedCols.length >= 23}
              >
                <Plus size={12} />
                추가
              </button>
            </form>
          </div>

          {useWeights && selectedCols.length > 0 && (
            <div className="grid grid-cols-1 gap-2 border-t border-line pt-2 sm:grid-cols-2 lg:grid-cols-3">
              {selectedCols.map((col, idx) => (
                <div
                  key={col.id}
                  className="flex items-center gap-2 rounded-sm border border-line bg-panel px-2.5 py-1.5 text-xs"
                >
                  <span className="min-w-0 flex-1 truncate font-medium text-ink" title={col.name}>
                    {col.name}
                  </span>
                  <input
                    type="range"
                    aria-label={`${col.name} 가중치`}
                    min={0}
                    max={10}
                    step={1}
                    value={col.weight}
                    className="w-20 cursor-pointer accent-accent"
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      setSelectedCols((prev) => prev.map((c, j) => (j === idx ? { ...c, weight: val } : c)))
                    }}
                  />
                  <b className="w-4 text-right tabular-nums text-link">{col.weight}</b>
                </div>
              ))}
            </div>
          )}
        </div>

        {compact && (
          <div className="seg flex-none">
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'sources'}
              onClick={() => setMobileTab('sources')}
            >
              원문 행 선택
            </button>
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'result'}
              onClick={() => setMobileTab('result')}
            >
              조합 표 ({pickedRows.length})
            </button>
          </div>
        )}

        <div className="grid min-h-[220px] flex-1 grid-cols-1 gap-3 min-[781px]:grid-cols-[minmax(260px,340px)_minmax(0,1fr)]">
          {(!compact || mobileTab === 'sources') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="원문 표에서 행 고르기"
            >
              <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-line p-2.5">
                {tableCandidates.map((c, i) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={i === safeIdx}
                    title={c.roundLabel ? `${c.roundLabel} · ${c.artifact.title}` : c.artifact.title}
                    className="inline-flex h-7 min-w-7 items-center justify-center rounded-sm border border-line bg-panel px-2 text-xs font-bold text-body transition-colors hover:border-edge-strong aria-pressed:border-transparent aria-pressed:bg-accent aria-pressed:text-surface"
                    onClick={() => setSourceIdx(i)}
                  >
                    {c.label}
                  </button>
                ))}
                {currentSource && (
                  <button
                    type="button"
                    className="ml-auto text-xs font-semibold text-link hover:underline"
                    disabled={busy}
                    onClick={() => addAllRowsFromCandidate(currentSource)}
                  >
                    전체 행 추가
                  </button>
                )}
              </div>
              <div className="min-h-0 flex-1 space-y-2 overflow-auto overscroll-contain p-2.5 [scrollbar-width:thin]">
                {currentSource?.artifact.table?.rows.map((row, rIdx) => {
                  const key = `${currentSource.id}/${rIdx}`
                  const added = pickedRowKeys.has(key)
                  const cols = currentSource.artifact.table!.columns
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={busy || added}
                      className={classNames(
                        'flex w-full min-w-0 items-start justify-between gap-2 rounded-md border p-2.5 text-left transition-colors',
                        added
                          ? 'cursor-default border-accent-edge/60 bg-accent-soft text-muted disabled:opacity-100'
                          : 'border-line bg-panel text-ink hover:border-accent hover:shadow-card',
                      )}
                      onClick={() => addRowFromCandidate(currentSource, rIdx)}
                    >
                      <div className="min-w-0 flex-1">
                        <strong className="block truncate text-[13px] font-semibold text-ink">
                          {row[0] || `행 ${rIdx + 1}`}
                        </strong>
                        <p className="mt-1 line-clamp-2 text-[11px] text-muted">
                          {cols
                            .slice(1)
                            .map((col, idx) => `${col}: ${row[idx + 1] ?? '—'}`)
                            .join(' · ')}
                        </p>
                      </div>
                      <span
                        className={classNames(
                          'grid h-6 w-6 shrink-0 place-items-center rounded-xs text-xs font-bold text-link',
                          added ? 'bg-panel' : 'bg-accent-soft',
                        )}
                      >
                        {added ? <Check size={13} /> : <Plus size={14} />}
                      </span>
                    </button>
                  )
                })}
                {!currentSource && (
                  <p className="p-4 text-center text-xs text-muted">표 데이터가 있는 원문이 없습니다.</p>
                )}
              </div>
            </section>
          )}

          {(!compact || mobileTab === 'result') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel"
              aria-label="조합한 표 미리보기"
            >
              {!pickedRows.length ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                  <Table2 size={24} className="text-accent" />
                  <strong className="text-sm font-semibold text-ink">여기에 조합된 표가 만들어집니다</strong>
                  <span className="text-xs text-muted">
                    왼쪽 원문에서 비교할 대안 행을 추가하고 셀 값을 자유롭게 다듬으세요.
                  </span>
                </div>
              ) : (
                <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-3 [scrollbar-width:thin]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-line bg-soft">
                        <th className="min-w-[120px] p-2">
                          <input
                            type="text"
                            aria-label="첫 번째 열 이름"
                            value={itemHeader}
                            maxLength={120}
                            onChange={(e) => setItemHeader(e.target.value)}
                            className="w-full rounded-xs border border-edge bg-panel px-2 py-1 text-xs font-semibold text-ink"
                          />
                        </th>
                        {selectedCols.map((col, cIdx) => (
                          <th key={col.id} className="min-w-[115px] p-2 align-top">
                            <div className="flex items-center gap-1">
                              <span className="truncate font-semibold text-ink">{col.name}</span>
                              {useWeights && (
                                <span className="rounded-xs bg-accent-soft px-1 text-[10px] font-bold text-link">
                                  ×{col.weight}
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex items-center gap-0.5">
                              <IconButton
                                label={`${col.name} 왼쪽으로`}
                                className="!h-6 !w-6 !min-h-6 !min-w-6"
                                disabled={cIdx === 0 || busy}
                                onClick={() => moveColumn(cIdx, -1)}
                              >
                                <ArrowLeft size={11} />
                              </IconButton>
                              <IconButton
                                label={`${col.name} 오른쪽으로`}
                                className="!h-6 !w-6 !min-h-6 !min-w-6"
                                disabled={cIdx === selectedCols.length - 1 || busy}
                                onClick={() => moveColumn(cIdx, 1)}
                              >
                                <ArrowRight size={11} />
                              </IconButton>
                              {selectedCols.length > 1 && (
                                <IconButton
                                  label={`${col.name} 열 제거`}
                                  className="!h-6 !w-6 !min-h-6 !min-w-6"
                                  disabled={busy}
                                  onClick={() =>
                                    setSelectedCols((prev) => prev.filter((c) => c.id !== col.id))
                                  }
                                >
                                  <Trash2 size={11} />
                                </IconButton>
                              )}
                            </div>
                          </th>
                        ))}
                        {useWeights && (
                          <th className="w-[76px] p-2 text-right font-semibold text-link">가중 평균</th>
                        )}
                        <th className="w-[88px] p-2 text-right font-semibold text-muted">순서</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pickedRows.map((row, rIdx) => {
                        const score = weightedScores[rIdx]
                        return (
                          <tr key={row.key} className="border-b border-line/70 align-middle">
                            <td className="p-1.5">
                              <div className="mb-0.5 text-[10px] font-medium text-muted">
                                {row.roundLabel ? `${row.roundLabel} · ` : ''}원문 {row.candidateLabel}
                              </div>
                              <input
                                type="text"
                                aria-label={`${rIdx + 1}행 ${itemHeader}`}
                                value={row.item}
                                maxLength={1000}
                                onChange={(e) => {
                                  const val = e.target.value
                                  setPickedRows((prev) =>
                                    prev.map((r, j) => (j === rIdx ? { ...r, item: val } : r)),
                                  )
                                }}
                                className="w-full rounded-xs border border-edge bg-surface px-2 py-1 text-xs font-medium text-ink"
                              />
                            </td>
                            {selectedCols.map((col) => (
                              <td key={col.id} className="p-1.5">
                                <input
                                  type="text"
                                  aria-label={`${row.item || rIdx + 1 + '행'} ${col.name}`}
                                  value={row.values[col.name] ?? ''}
                                  maxLength={1000}
                                  placeholder="—"
                                  onChange={(e) => {
                                    const val = e.target.value
                                    setPickedRows((prev) =>
                                      prev.map((r, j) =>
                                        j === rIdx ? { ...r, values: { ...r.values, [col.name]: val } } : r,
                                      ),
                                    )
                                  }}
                                  className="w-full rounded-xs border border-edge bg-surface px-2 py-1 text-xs text-ink"
                                />
                              </td>
                            ))}
                            {useWeights && (
                              <td className="p-2 text-right font-semibold tabular-nums text-link">
                                {Number.isFinite(score) ? score.toFixed(2) : '—'}
                              </td>
                            )}
                            <td className="p-1.5 text-right">
                              <div className="inline-flex items-center gap-0.5">
                                <IconButton
                                  label={`${rIdx + 1}번 행 위로`}
                                  className="!h-7 !w-7 !min-h-7 !min-w-7"
                                  disabled={rIdx === 0 || busy}
                                  onClick={() => moveRow(rIdx, -1)}
                                >
                                  <ArrowUp size={13} />
                                </IconButton>
                                <IconButton
                                  label={`${rIdx + 1}번 행 아래로`}
                                  className="!h-7 !w-7 !min-h-7 !min-w-7"
                                  disabled={rIdx === pickedRows.length - 1 || busy}
                                  onClick={() => moveRow(rIdx, 1)}
                                >
                                  <ArrowDown size={13} />
                                </IconButton>
                                <IconButton
                                  label={`${rIdx + 1}번 행 빼기`}
                                  className="!h-7 !w-7 !min-h-7 !min-w-7"
                                  disabled={busy}
                                  onClick={() =>
                                    setPickedRows((prev) => prev.filter((r) => r.key !== row.key))
                                  }
                                >
                                  <Trash2 size={13} />
                                </IconButton>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>

        <div
          className="flex min-w-0 flex-none flex-wrap items-center justify-between gap-2 text-xs text-muted"
          role="status"
        >
          <span>
            {parentIds.length < 2
              ? '두 개 이상의 원문에서 항목을 골라 주세요.'
              : `원문 ${parentIds.length}개 · ${selectedCols.length + 1}열 · ${pickedRows.length}행`}
          </span>
          <span>{useWeights ? '의사결정 표로 저장' : '데이터 표로 저장'}</span>
        </div>
      </div>
    </Modal>
  )
}
