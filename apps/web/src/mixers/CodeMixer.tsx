import { useMemo, useState, type ReactNode } from 'react'
import { createTwoFilesPatch, parsePatch } from 'diff'
import {
  AlertTriangle,
  Check,
  Columns2,
  EyeOff,
  FileCode2,
  FileCheck2,
  List,
  Pin,
  Search,
  Sparkles,
  Zap,
} from 'lucide-react'
import type { Artifact } from '@idk/contracts'
import { composeCode, fileSizeLimit, type CodePiece } from '@idk/engine/composition'
import { Modal, useLeaveWarning, useNarrow, clean, failText, classNames } from '../common.tsx'
import { askConfirm } from '../ConfirmDialog.tsx'
import { useApp } from '../state.tsx'
import { ui } from '../ui/primitives.tsx'

export type CodeMixerCandidate = {
  id: string
  label: string
  roundLabel?: string
  artifact: Artifact
}

type Props = {
  candidates: CodeMixerCandidate[]
  roundId: string
  headerExtra?: ReactNode
  close: () => void
  review: () => void
}

type FileVersion = {
  candidateId: string
  label: string
  roundLabel?: string
  content: string
}

type UnifiedFile = {
  path: string
  versions: FileVersion[]
  hasConflict: boolean
  isIdentical: boolean
}

type DiffRow = {
  before?: { n: number; text: string }
  after?: { n: number; text: string }
  heading?: string
  same?: boolean
}

function parsePatchRows(patchText: string): { rows: DiffRow[]; added: number; removed: number } {
  const rows: DiffRow[] = []
  let added = 0
  let removed = 0
  let lines = 0
  try {
    const patches = parsePatch(patchText)
    for (const p of patches) {
      for (const hunk of p.hunks) {
        let left = hunk.oldStart
        let right = hunk.newStart
        rows.push({
          heading: `@@ −${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
        })
        let del: { n: number; text: string }[] = []
        let ins: { n: number; text: string }[] = []
        const flush = () => {
          const len = Math.max(del.length, ins.length)
          for (let i = 0; i < len; i++) rows.push({ before: del[i], after: ins[i] })
          del = []
          ins = []
        }
        for (const line of hunk.lines) {
          if (++lines > 12_000) return { rows: [], added, removed }
          if (line.startsWith('-')) {
            removed++
            del.push({ n: left++, text: line.slice(1) })
          } else if (line.startsWith('+')) {
            added++
            ins.push({ n: right++, text: line.slice(1) })
          } else if (line.startsWith(' ')) {
            flush()
            rows.push({
              before: { n: left++, text: line.slice(1) },
              after: { n: right++, text: line.slice(1) },
              same: true,
            })
          }
        }
        flush()
      }
    }
  } catch {
    return { rows: [], added: 0, removed: 0 }
  }
  return { rows, added, removed }
}

function formatSize(text: string): string {
  const bytes = new TextEncoder().encode(text).byteLength
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

export default function CodeMixer({ candidates, roundId, headerExtra, close, review }: Props) {
  const app = useApp()
  const originalTitle = clean(app.project!.title, 100) + ' · 코드 조합'
  const [title, setTitle] = useState(originalTitle)
  const [manualPicks, setManualPicks] = useState<Record<string, string | null>>({})
  const [selectedPath, setSelectedPath] = useState('')
  const [onlyConflicts, setOnlyConflicts] = useState(false)
  const [query, setQuery] = useState('')
  const [viewMode, setViewMode] = useState<'diff' | 'source'>('diff')
  const [splitDiff, setSplitDiff] = useState(false)
  const [compareAgainstId, setCompareAgainstId] = useState('')
  const [mobileTab, setMobileTab] = useState<'files' | 'inspect'>('files')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const compact = useNarrow('(max-width:780px)')

  const dirty = Object.keys(manualPicks).length > 0 || title !== originalTitle
  useLeaveWarning(dirty)

  const pins = useMemo(
    () => app.project!.state.pins.filter((p) => p.label === '문장'),
    [app.project!.state.pins],
  )

  const fileEntries = useMemo<UnifiedFile[]>(() => {
    const map = new Map<string, FileVersion[]>()
    for (const c of candidates) {
      for (const [path, content] of Object.entries(c.artifact.files)) {
        const list = map.get(path) ?? []
        list.push({ candidateId: c.id, label: c.label, roundLabel: c.roundLabel, content })
        map.set(path, list)
      }
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, versions]) => {
        const hasConflict = versions.length >= 2 && versions.some((v) => v.content !== versions[0].content)
        const isIdentical = versions.length >= 2 && !hasConflict
        return { path, versions, hasConflict, isIdentical }
      })
  }, [candidates])

  const effectivePicks = useMemo(() => {
    const out = new Map<string, string | null>()
    for (const entry of fileEntries) {
      if (Object.hasOwn(manualPicks, entry.path)) {
        const manual = manualPicks[entry.path]
        if (manual === null || entry.versions.some((v) => v.candidateId === manual)) {
          out.set(entry.path, manual)
          continue
        }
      }
      out.set(entry.path, entry.versions[0]?.candidateId ?? null)
    }
    return out
  }, [fileEntries, manualPicks])

  const conflictCount = useMemo(() => fileEntries.filter((e) => e.hasConflict).length, [fileEntries])

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase()
    return fileEntries.filter((entry) => {
      if (onlyConflicts && !entry.hasConflict) return false
      if (q && !entry.path.toLowerCase().includes(q)) return false
      return true
    })
  }, [fileEntries, onlyConflicts, query])

  const activeEntry = useMemo(() => {
    if (selectedPath) {
      const found = fileEntries.find((e) => e.path === selectedPath)
      if (found) return found
    }
    return fileEntries.find((e) => e.hasConflict) ?? fileEntries[0]
  }, [fileEntries, selectedPath])

  const chosenPieces = useMemo<CodePiece[]>(() => {
    const pieces: CodePiece[] = []
    for (const entry of fileEntries) {
      const pickId = effectivePicks.get(entry.path)
      if (!pickId) continue
      const ver = entry.versions.find((v) => v.candidateId === pickId)
      if (ver) pieces.push({ candidateId: ver.candidateId, path: entry.path, content: ver.content })
    }
    return pieces
  }, [fileEntries, effectivePicks])

  const contributingSources = useMemo(() => new Set(chosenPieces.map((p) => p.candidateId)), [chosenPieces])

  const oversizedFile = useMemo(
    () => chosenPieces.find((p) => new TextEncoder().encode(p.content).byteLength > fileSizeLimit)?.path,
    [chosenPieces],
  )

  const activePickId = activeEntry ? (effectivePicks.get(activeEntry.path) ?? null) : null
  const activeSelectedVersion =
    activeEntry?.versions.find((v) => v.candidateId === activePickId) ?? activeEntry?.versions[0]

  const diffOtherVersion = useMemo(() => {
    if (!activeEntry || !activeEntry.hasConflict || !activeSelectedVersion) return undefined
    const explicit = activeEntry.versions.find(
      (v) => v.candidateId === compareAgainstId && v.candidateId !== activeSelectedVersion.candidateId,
    )
    if (explicit) return explicit
    return (
      activeEntry.versions.find(
        (v) =>
          v.candidateId !== activeSelectedVersion.candidateId && v.content !== activeSelectedVersion.content,
      ) ?? activeEntry.versions.find((v) => v.candidateId !== activeSelectedVersion.candidateId)
    )
  }, [activeEntry, activeSelectedVersion, compareAgainstId])

  const diffData = useMemo(() => {
    if (!activeEntry || !activeSelectedVersion || !diffOtherVersion) return null
    if (activeSelectedVersion.content === diffOtherVersion.content) {
      return { same: true, rows: [] as DiffRow[], added: 0, removed: 0, fallback: '' }
    }
    const a = diffOtherVersion.content
    const b = activeSelectedVersion.content
    if (a.length + b.length > 500_000) {
      return {
        same: false,
        rows: [] as DiffRow[],
        added: 0,
        removed: 0,
        fallback: '파일이 커서 차이를 생략했습니다. 원문 보기를 이용하세요.',
      }
    }
    const patch =
      createTwoFilesPatch(
        diffOtherVersion.label + '/' + activeEntry.path,
        activeSelectedVersion.label + '/' + activeEntry.path,
        a,
        b,
        undefined,
        undefined,
        { context: 3, timeout: 300, maxEditLength: 8000 },
      ) ?? ''
    const parsed = parsePatchRows(patch)
    return { same: false, ...parsed, fallback: parsed.rows.length ? '' : patch }
  }, [activeEntry, activeSelectedVersion, diffOtherVersion])

  const canSave =
    !!title.trim() &&
    chosenPieces.length >= 1 &&
    chosenPieces.length <= 180 &&
    contributingSources.size >= 2 &&
    !oversizedFile &&
    !busy

  function pickVersion(path: string, candidateId: string | null) {
    setManualPicks((prev) => ({ ...prev, [path]: candidateId }))
    setError('')
  }

  async function requestClose() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: '코드 조합 닫기',
        message: '조합 중인 코드 구성을 저장하지 않고 닫을까요?',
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
        message: '직접 조합 중인 코드 구성을 닫고 AI 조합을 검토할까요?',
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
      await app.update((s) => composeCode(s, app.jobs, roundId, title, chosenPieces))
      app.notify('새 코드 조합을 만들었습니다. 사용한 원문은 탐색 지도에서 다시 열 수 있습니다.')
      close()
    } catch (e) {
      setError(failText(e))
    } finally {
      setBusy(false)
    }
  }

  const showDiff = activeEntry?.hasConflict && viewMode === 'diff' && diffOtherVersion
  const sourceLines = useMemo(
    () => (activeSelectedVersion ? activeSelectedVersion.content.split('\n') : []),
    [activeSelectedVersion],
  )

  return (
    <Modal
      title="코드 파일 조합"
      wide
      close={() => void requestClose()}
      description="후보별 파일을 골라 새 코드 버전을 만듭니다. 같은 경로의 파일이 다르면 차이를 비교해 버전을 선택하세요."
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
              <FileCheck2 size={16} />새 코드 만들기
            </button>
          </div>
        </div>
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-none flex-wrap items-end gap-2.5">
          <label className="field flex-1 min-w-[200px]">
            새 코드 제목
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

        {!!pins.length && (
          <div className="flex flex-none flex-wrap items-center gap-2 rounded-md border border-accent-edge/70 bg-accent-soft/60 px-3 py-1.5 text-xs text-link">
            <Pin size={13} className="shrink-0" />
            <span className="font-semibold">고정한 문장 {pins.length}개 유지 확인됨</span>
          </div>
        )}

        {compact && (
          <div className="seg flex-none">
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'files'}
              onClick={() => setMobileTab('files')}
            >
              파일 목록 ({fileEntries.length})
            </button>
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'inspect'}
              onClick={() => setMobileTab('inspect')}
            >
              {activeEntry ? clean(activeEntry.path, 18) : '파일 비교'}
            </button>
          </div>
        )}

        <div className="grid min-h-[260px] flex-1 grid-cols-1 gap-3 min-[781px]:grid-cols-[minmax(250px,310px)_minmax(0,1fr)]">
          {(!compact || mobileTab === 'files') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="통합 파일 목록"
            >
              <div className="flex flex-none flex-col gap-2 border-b border-line p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-xs font-semibold text-ink">전체 파일 {fileEntries.length}개</strong>
                  {conflictCount > 0 && (
                    <button
                      type="button"
                      aria-pressed={onlyConflicts}
                      className={classNames(
                        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition-colors',
                        onlyConflicts
                          ? 'bg-caution text-white'
                          : 'bg-caution-bg text-caution hover:opacity-90',
                      )}
                      onClick={() => setOnlyConflicts((v) => !v)}
                    >
                      <AlertTriangle size={11} />
                      충돌 {conflictCount}
                    </button>
                  )}
                </div>
                {fileEntries.length > 6 && (
                  <label className="search-input !py-1.5 !text-xs">
                    <Search size={13} />
                    <input
                      type="search"
                      aria-label="파일 경로 검색"
                      placeholder="파일 경로 필터"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                )}
              </div>
              <div className="min-h-0 flex-1 space-y-1 overflow-auto overscroll-contain p-2 [scrollbar-width:thin]">
                {filteredEntries.map((entry) => {
                  const chosenId = effectivePicks.get(entry.path)
                  const chosenVer = entry.versions.find((v) => v.candidateId === chosenId)
                  const isActive = activeEntry?.path === entry.path
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      aria-current={isActive ? 'true' : undefined}
                      className={classNames(
                        'flex w-full min-w-0 items-center gap-2 rounded-sm border px-2.5 py-2 text-left text-xs transition-colors',
                        isActive
                          ? 'border-accent bg-accent-soft text-ink'
                          : 'border-transparent bg-panel text-body hover:border-edge hover:text-ink',
                        chosenId === null && 'opacity-55',
                      )}
                      onClick={() => {
                        setSelectedPath(entry.path)
                        if (compact) setMobileTab('inspect')
                      }}
                    >
                      <FileCode2 size={14} className="shrink-0 text-muted" />
                      <span
                        className={classNames(
                          'min-w-0 flex-1 truncate font-mono text-[12px]',
                          chosenId === null && 'line-through',
                        )}
                        title={entry.path}
                      >
                        {entry.path}
                      </span>
                      {entry.hasConflict && (
                        <span className="shrink-0 rounded-xs bg-caution-bg px-1.5 py-0.5 text-[10px] font-bold text-caution">
                          충돌
                        </span>
                      )}
                      <span
                        className={classNames(
                          'shrink-0 rounded-xs px-1.5 py-0.5 text-[10px] font-bold',
                          chosenVer ? 'bg-accent-soft text-link' : 'bg-inset text-muted',
                        )}
                      >
                        {chosenVer ? chosenVer.label : '제외'}
                      </span>
                    </button>
                  )
                })}
                {!filteredEntries.length && (
                  <p className="p-4 text-center text-xs text-muted">표시할 파일이 없습니다.</p>
                )}
              </div>
            </section>
          )}

          {(!compact || mobileTab === 'inspect') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel"
              aria-label="선택 파일 상세 및 버전 고르기"
            >
              {activeEntry ? (
                <>
                  <div className="flex flex-none flex-col gap-2 border-b border-line bg-soft/60 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <strong className="truncate font-mono text-[13px] font-semibold text-ink">
                          {activeEntry.path}
                        </strong>
                        {activeEntry.hasConflict ? (
                          <span className={classNames(ui.pillBase, ui.pillCaution)}>
                            <AlertTriangle size={11} />
                            충돌 · {activeEntry.versions.length}개 후보
                          </span>
                        ) : activeEntry.isIdentical ? (
                          <span className={classNames(ui.pillBase, ui.pillNeutral)}>동일 내용</span>
                        ) : (
                          <span className={classNames(ui.pillBase, ui.pillAccent)}>단독 파일</span>
                        )}
                      </div>
                      {activeEntry.hasConflict && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <div className={ui.segTrack} role="group" aria-label="코드 보기 방식">
                            <button
                              type="button"
                              className={ui.segItem + ' !min-h-7 !px-2 !text-xs'}
                              aria-pressed={viewMode === 'diff'}
                              onClick={() => setViewMode('diff')}
                            >
                              차이 비교
                            </button>
                            <button
                              type="button"
                              className={ui.segItem + ' !min-h-7 !px-2 !text-xs'}
                              aria-pressed={viewMode === 'source'}
                              onClick={() => setViewMode('source')}
                            >
                              원문 보기
                            </button>
                          </div>
                          {viewMode === 'diff' && !compact && (
                            <div className={ui.segTrack} role="group" aria-label="차이 배치">
                              <button
                                type="button"
                                className={ui.segItem + ' !min-h-7 !px-2 !text-xs'}
                                aria-pressed={!splitDiff}
                                onClick={() => setSplitDiff(false)}
                              >
                                <List size={12} />
                                줄별
                              </button>
                              <button
                                type="button"
                                className={ui.segItem + ' !min-h-7 !px-2 !text-xs'}
                                aria-pressed={splitDiff}
                                onClick={() => setSplitDiff(true)}
                              >
                                <Columns2 size={12} />
                                나란히
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      role="group"
                      aria-label="포함할 파일 버전 선택"
                    >
                      {activeEntry.versions.map((ver) => {
                        const selected = activePickId === ver.candidateId
                        return (
                          <button
                            key={ver.candidateId}
                            type="button"
                            aria-pressed={selected}
                            disabled={busy}
                            className={classNames(
                              'inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-xs font-semibold transition-colors',
                              selected
                                ? 'border-accent bg-solid text-white'
                                : 'border-edge bg-panel text-ink hover:border-edge-strong hover:bg-surface-hover',
                            )}
                            onClick={() => pickVersion(activeEntry.path, ver.candidateId)}
                          >
                            {selected && <Check size={12} />}
                            <span>
                              {ver.roundLabel ? `${ver.roundLabel} ` : ''}
                              {ver.label} 선택
                            </span>
                            <small className={selected ? 'text-white/80' : 'text-muted'}>
                              {formatSize(ver.content)}
                            </small>
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        aria-pressed={activePickId === null}
                        disabled={busy}
                        className={classNames(
                          'inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs font-semibold transition-colors',
                          activePickId === null
                            ? 'border-error/40 bg-error-bg text-error'
                            : 'border-edge bg-panel text-muted hover:border-edge-strong hover:text-ink',
                        )}
                        onClick={() => pickVersion(activeEntry.path, null)}
                      >
                        <EyeOff size={12} />
                        제외
                      </button>
                      {showDiff && activeEntry.versions.length > 2 && (
                        <select
                          aria-label="비교 기준 후보"
                          className={ui.select + ' ml-auto !py-1 !text-xs'}
                          value={diffOtherVersion?.candidateId ?? ''}
                          onChange={(e) => setCompareAgainstId(e.target.value)}
                        >
                          {activeEntry.versions
                            .filter((v) => v.candidateId !== activeSelectedVersion?.candidateId)
                            .map((v) => (
                              <option key={v.candidateId} value={v.candidateId}>
                                비교 대상: {v.roundLabel ? `${v.roundLabel} ` : ''}
                                {v.label}
                              </option>
                            ))}
                        </select>
                      )}
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-surface font-mono text-[12px] leading-[1.65] text-ink [scrollbar-width:thin]">
                    {activePickId === null ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center font-sans">
                        <EyeOff size={20} className="text-muted" />
                        <strong className="text-sm font-semibold text-ink">
                          이 파일은 조합에서 제외됩니다
                        </strong>
                        <p className="text-xs text-muted">
                          위에서 후보 버전을 다시 누르면 조합에 포함할 수 있습니다.
                        </p>
                      </div>
                    ) : showDiff && diffData ? (
                      diffData.same ? (
                        <p className="p-4 font-sans text-xs text-muted">선택한 두 버전의 내용이 같습니다.</p>
                      ) : diffData.rows.length > 0 ? (
                        <div>
                          <div className="sticky top-0 z-1 flex items-center justify-between gap-2 border-b border-line bg-soft px-3 py-1 font-sans text-[11px] text-muted">
                            <span>
                              기준: <strong className="text-ink">{diffOtherVersion.label}</strong> → 선택:{' '}
                              <strong className="text-ink">{activeSelectedVersion?.label}</strong>
                            </span>
                            <span className="flex items-center gap-1.5 font-mono tabular-nums">
                              <span className="rounded-xs bg-good-bg px-1.5 py-0.5 font-semibold text-good">
                                +{diffData.added}
                              </span>
                              <span className="rounded-xs bg-error-bg px-1.5 py-0.5 font-semibold text-error">
                                −{diffData.removed}
                              </span>
                            </span>
                          </div>
                          {splitDiff && !compact ? (
                            <div>
                              {diffData.rows.slice(0, 600).map((r, idx) =>
                                r.heading ? (
                                  <div
                                    key={idx}
                                    className="border-y border-line/60 bg-soft px-3 py-0.5 text-[11px] text-muted"
                                  >
                                    {r.heading}
                                  </div>
                                ) : (
                                  <div key={idx} className="grid grid-cols-2">
                                    <div
                                      className={classNames(
                                        'flex min-w-0',
                                        !r.same && r.before && 'bg-error-bg/80 text-error',
                                      )}
                                    >
                                      <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted">
                                        {r.before?.n}
                                      </small>
                                      <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                                        {r.before?.text ?? ' '}
                                      </pre>
                                    </div>
                                    <div
                                      className={classNames(
                                        'flex min-w-0 border-l border-line',
                                        !r.same && r.after && 'bg-good-bg/80 text-good',
                                      )}
                                    >
                                      <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted">
                                        {r.after?.n}
                                      </small>
                                      <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                                        {r.after?.text ?? ' '}
                                      </pre>
                                    </div>
                                  </div>
                                ),
                              )}
                            </div>
                          ) : (
                            <div>
                              {diffData.rows.slice(0, 600).map((r, idx) => {
                                if (r.heading) {
                                  return (
                                    <div
                                      key={idx}
                                      className="border-y border-line/60 bg-soft px-3 py-0.5 text-[11px] text-muted"
                                    >
                                      {r.heading}
                                    </div>
                                  )
                                }
                                if (r.same && r.before) {
                                  return (
                                    <div key={idx} className="flex min-w-0">
                                      <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted">
                                        {r.before.n}
                                      </small>
                                      <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted">
                                        {r.after?.n}
                                      </small>
                                      <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                                        {'  ' + r.before.text}
                                      </pre>
                                    </div>
                                  )
                                }
                                return (
                                  <div key={idx}>
                                    {r.before && (
                                      <div className="flex min-w-0 bg-error-bg/80 text-error">
                                        <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted">
                                          {r.before.n}
                                        </small>
                                        <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted" />
                                        <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                                          {'− ' + r.before.text}
                                        </pre>
                                      </div>
                                    )}
                                    {r.after && (
                                      <div className="flex min-w-0 bg-good-bg/80 text-good">
                                        <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted" />
                                        <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted">
                                          {r.after.n}
                                        </small>
                                        <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                                          {'+ ' + r.after.text}
                                        </pre>
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      ) : (
                        <pre className="m-0 p-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {diffData.fallback}
                        </pre>
                      )
                    ) : (
                      <div className="py-1.5">
                        {sourceLines.slice(0, 800).map((line, idx) => (
                          <div key={idx} className="flex min-w-0">
                            <small className="w-10 shrink-0 select-none border-r border-line pr-2 text-right text-[10px] text-muted">
                              {idx + 1}
                            </small>
                            <pre className="m-0 min-w-0 flex-1 px-2.5 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                              {line || ' '}
                            </pre>
                          </div>
                        ))}
                        {sourceLines.length > 800 && (
                          <p className="px-3 py-2 font-sans text-xs text-muted">
                            처음 800줄만 미리 표시했습니다 (전체 {sourceLines.length.toLocaleString('ko-KR')}
                            줄).
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex h-full items-center justify-center p-6 text-sm text-muted">
                  왼쪽에서 조합할 파일을 선택하세요.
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
            {contributingSources.size < 2
              ? '두 개 이상의 원문에서 파일을 선택하세요.'
              : `원문 ${contributingSources.size}개 · 선택 파일 ${chosenPieces.length}개` +
                (conflictCount ? ` · 충돌 ${conflictCount}개` : '')}
          </span>
          <span
            className={classNames(
              'tabular-nums',
              (chosenPieces.length > 180 || oversizedFile) && 'font-medium text-error',
            )}
          >
            {oversizedFile
              ? `${oversizedFile} 파일이 1.5MB를 초과합니다`
              : `${chosenPieces.length} / 180 파일`}
          </span>
        </div>
      </div>
    </Modal>
  )
}
