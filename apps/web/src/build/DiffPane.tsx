import { useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Columns2, FileCode2, List } from 'lucide-react'
import { diffWordsWithSpace, parsePatch } from 'diff'
import { classNames } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'

type WordPart = { text: string; highlight: boolean }
type DiffLine = { n: number; text: string; parts?: WordPart[] }
type SplitRow = { before?: DiffLine; after?: DiffLine; same?: boolean }
type UnifiedRow = {
  kind: 'same' | 'add' | 'del'
  oldN?: number
  newN?: number
  text: string
  parts?: WordPart[]
}
type HunkBlock = {
  header: string
  unified: UnifiedRow[]
  split: SplitRow[]
}
type FileSection = {
  key: string
  name: string
  status: 'added' | 'deleted' | 'modified'
  additions: number
  deletions: number
  hunks: HunkBlock[]
  totalUnified: number
  totalSplit: number
}

function cleanFileName(raw?: string) {
  if (!raw || raw === '/dev/null') return ''
  return raw.replace(/^[ab]\//, '')
}

function baseName(path: string) {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? path : path.slice(idx + 1)
}

function wordParts(before: string, after: string): { beforeParts: WordPart[]; afterParts: WordPart[] } {
  if (before.length + after.length > 2000) {
    return {
      beforeParts: [{ text: before, highlight: false }],
      afterParts: [{ text: after, highlight: false }],
    }
  }
  const chunks = diffWordsWithSpace(before, after)
  const beforeParts: WordPart[] = []
  const afterParts: WordPart[] = []
  for (const chunk of chunks) {
    if (chunk.removed) {
      beforeParts.push({ text: chunk.value, highlight: true })
    } else if (chunk.added) {
      afterParts.push({ text: chunk.value, highlight: true })
    } else {
      beforeParts.push({ text: chunk.value, highlight: false })
      afterParts.push({ text: chunk.value, highlight: false })
    }
  }
  return { beforeParts, afterParts }
}

function parseFiles(text: string): { files: FileSection[]; truncatedNotice?: string } {
  const result: FileSection[] = []
  let lineBudget = 0
  let truncatedNotice: string | undefined
  for (const line of text.split('\n')) {
    if (line.startsWith('[파일이 커서') || line.startsWith('[빠른 비교 생략')) {
      truncatedNotice = line
    }
  }
  try {
    const patches = parsePatch(text)
    let index = 0
    for (const p of patches) {
      const oldClean = cleanFileName(p.oldFileName)
      const newClean = cleanFileName(p.newFileName)
      const status: FileSection['status'] =
        p.oldFileName === '/dev/null' ? 'added' : p.newFileName === '/dev/null' ? 'deleted' : 'modified'
      const name = newClean || oldClean || '변경 ' + (index + 1)
      if (!p.hunks.length && !oldClean && !newClean) continue

      let additions = 0
      let deletions = 0
      let totalUnified = 0
      let totalSplit = 0
      const hunks: HunkBlock[] = []

      for (const block of p.hunks) {
        let left = block.oldStart
        let right = block.newStart
        const header = '@@ −' + left + ' +' + right + ' @@'
        const unified: UnifiedRow[] = []
        const split: SplitRow[] = []
        let removed: DiffLine[] = []
        let inserted: DiffLine[] = []

        const flush = () => {
          if (!removed.length && !inserted.length) return
          const pairedCount = Math.min(removed.length, inserted.length)
          for (let i = 0; i < pairedCount; i++) {
            const { beforeParts, afterParts } = wordParts(removed[i].text, inserted[i].text)
            removed[i] = { ...removed[i], parts: beforeParts }
            inserted[i] = { ...inserted[i], parts: afterParts }
          }
          for (const r of removed) {
            unified.push({ kind: 'del', oldN: r.n, text: r.text, parts: r.parts })
          }
          for (const ins of inserted) {
            unified.push({ kind: 'add', newN: ins.n, text: ins.text, parts: ins.parts })
          }
          const maxLen = Math.max(removed.length, inserted.length)
          for (let i = 0; i < maxLen; i++) {
            split.push({ before: removed[i], after: inserted[i] })
          }
          removed = []
          inserted = []
        }

        for (const line of block.lines) {
          if (++lineBudget > 20_000) {
            flush()
            truncatedNotice = '변경 줄 수가 많아 일부만 표시했습니다.'
            break
          }
          if (line.startsWith('-')) {
            deletions++
            removed.push({ text: line.slice(1), n: left++ })
          } else if (line.startsWith('+')) {
            additions++
            inserted.push({ text: line.slice(1), n: right++ })
          } else if (line.startsWith(' ')) {
            flush()
            const content = line.slice(1)
            unified.push({ kind: 'same', oldN: left, newN: right, text: content })
            split.push({
              before: { text: content, n: left },
              after: { text: content, n: right },
              same: true,
            })
            left++
            right++
          }
        }
        flush()
        totalUnified += unified.length + 1
        totalSplit += split.length + 1
        hunks.push({ header, unified, split })
      }

      result.push({
        key: `${index++}:${name}`,
        name,
        status,
        additions,
        deletions,
        hunks,
        totalUnified,
        totalSplit,
      })
    }
  } catch {
    return { files: [], truncatedNotice }
  }
  return { files: result, truncatedNotice }
}

function HighlightedText({
  text,
  parts,
  tone,
}: {
  text: string
  parts?: WordPart[]
  tone: 'add' | 'del' | 'same'
}) {
  if (!parts || tone === 'same') return <>{text || ' '}</>
  const markClass =
    tone === 'add' ? 'bg-good/25 dark:bg-good/35 rounded-[2px]' : 'bg-error/25 dark:bg-error/35 rounded-[2px]'
  return (
    <>
      {parts.length
        ? parts.map((part, i) =>
            part.highlight ? (
              <span key={i} className={markClass}>
                {part.text}
              </span>
            ) : (
              <span key={i}>{part.text}</span>
            ),
          )
        : ' '}
    </>
  )
}

const DEFAULT_FILE_LINES = 360

export default function DiffPane({ text, title }: { text: string; title: string }) {
  const [split, setSplit] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [limits, setLimits] = useState<Record<string, number>>({})
  const [fallbackCount, setFallbackCount] = useState(360)
  const sectionRefs = useRef<Map<string, HTMLElement>>(new Map())

  const { files, truncatedNotice } = useMemo(() => parseFiles(text), [text])
  const rawLines = useMemo(() => (files.length ? [] : text.split('\n')), [files.length, text])

  const duplicateBasenames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const f of files) {
      const b = baseName(f.name)
      counts.set(b, (counts.get(b) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([b]) => b))
  }, [files])

  if (!text.trim())
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted text-[13px]">
        비교할 변경 사항이 없습니다.
      </div>
    )

  const allCollapsed = files.length > 0 && files.every((f) => collapsed.has(f.key))

  function toggleFile(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleAll() {
    if (allCollapsed) setCollapsed(new Set())
    else setCollapsed(new Set(files.map((f) => f.key)))
  }

  function jumpToFile(key: string) {
    setCollapsed((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
    requestAnimationFrame(() => {
      sectionRefs.current.get(key)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0">
      <div className="flex items-center justify-between flex-wrap gap-2 px-4 py-2.5 shrink-0 @max-[500px]:p-2">
        <strong className="font-semibold text-[13px] text-ink">{title}</strong>
        <div className="flex items-center gap-2">
          {files.length > 1 && (
            <button
              type="button"
              className={btn('ghost', 'sm', 'min-h-7 px-2 text-xs text-muted hover:text-ink')}
              onClick={toggleAll}
            >
              {allCollapsed ? '모두 펼치기' : '모두 접기'}
            </button>
          )}
          <div className={ui.segTrack} role="group" aria-label="변경 표시 방식">
            <button
              type="button"
              className={ui.segItem + ' min-h-7 px-2.5 text-xs'}
              aria-pressed={!split}
              onClick={() => setSplit(false)}
            >
              <List size={14} />
              줄별
            </button>
            <button
              type="button"
              className={ui.segItem + ' min-h-7 px-2.5 text-xs'}
              aria-pressed={split}
              onClick={() => setSplit(true)}
            >
              <Columns2 size={14} />
              나란히
            </button>
          </div>
        </div>
      </div>

      {files.length > 0 && (
        <nav
          className="flex items-center gap-1.5 px-4 pb-2 overflow-x-auto shrink-0 [scrollbar-width:thin] @max-[500px]:px-2"
          aria-label="변경된 파일 바로가기"
        >
          {files.map((f) => {
            const label = duplicateBasenames.has(baseName(f.name)) ? f.name : baseName(f.name)
            return (
              <button
                key={f.key}
                type="button"
                title={f.name}
                onClick={() => jumpToFile(f.key)}
                className="inline-flex items-center gap-1.5 shrink-0 rounded-full border border-line bg-panel px-2.5 py-1 text-xs font-mono text-ink hover:bg-surface-hover hover:border-edge-strong transition-colors"
              >
                <FileCode2 size={12} className="text-muted shrink-0" />
                <span className="max-w-[180px] truncate">{label}</span>
                {f.additions > 0 && <span className="text-good font-semibold">+{f.additions}</span>}
                {f.deletions > 0 && <span className="text-error font-semibold">-{f.deletions}</span>}
              </button>
            )
          })}
        </nav>
      )}

      <div
        className="flex-1 min-h-0 overflow-auto border-t border-line bg-surface font-mono text-[12.5px] leading-[1.7] text-ink"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard-focusable for WCAG 2.1
        tabIndex={0}
        role="region"
        aria-label="코드 변경 내역"
      >
        {files.length > 0 ? (
          <div className="divide-y divide-line">
            {files.map((f) => {
              const isCollapsed = collapsed.has(f.key)
              const limit = limits[f.key] ?? DEFAULT_FILE_LINES
              const total = split ? f.totalSplit : f.totalUnified
              let remaining = limit

              return (
                <section
                  key={f.key}
                  ref={(el) => {
                    if (el) sectionRefs.current.set(f.key, el)
                    else sectionRefs.current.delete(f.key)
                  }}
                >
                  <div className="sticky top-0 z-1 flex items-center justify-between gap-2 px-3 py-1.5 bg-soft border-b border-line font-sans text-xs">
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() => toggleFile(f.key)}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left font-mono font-semibold text-ink hover:text-link transition-colors"
                    >
                      {isCollapsed ? (
                        <ChevronRight size={14} className="text-muted shrink-0" />
                      ) : (
                        <ChevronDown size={14} className="text-muted shrink-0" />
                      )}
                      <span className="truncate">{f.name}</span>
                      {f.status === 'added' && (
                        <span
                          className={ui.pillBase + ' ' + ui.pillGood + ' font-sans text-[11px] py-0 px-1.5'}
                        >
                          추가
                        </span>
                      )}
                      {f.status === 'deleted' && (
                        <span
                          className={ui.pillBase + ' ' + ui.pillError + ' font-sans text-[11px] py-0 px-1.5'}
                        >
                          삭제
                        </span>
                      )}
                    </button>
                    <span className="flex items-center gap-1.5 shrink-0 font-mono text-xs tabular-nums">
                      {f.additions > 0 && <span className="text-good font-semibold">+{f.additions}</span>}
                      {f.deletions > 0 && <span className="text-error font-semibold">-{f.deletions}</span>}
                    </span>
                  </div>

                  {!isCollapsed && (
                    <div>
                      {f.hunks.map((hunk, hi) => {
                        if (remaining <= 0) return null
                        remaining--
                        const rows = split ? hunk.split : hunk.unified
                        const slice = rows.slice(0, remaining)
                        remaining -= slice.length

                        return (
                          <div key={hi}>
                            <div className="block px-3.5 py-0.5 bg-soft/70 text-muted text-[11.5px] whitespace-pre-wrap [overflow-wrap:anywhere]">
                              {hunk.header}
                            </div>
                            {split
                              ? (slice as SplitRow[]).map((r, ri) => (
                                  <div className="grid grid-cols-2" key={ri}>
                                    <div
                                      className={classNames(
                                        'flex min-w-0',
                                        !r.same && r.before && 'bg-error-bg text-error',
                                      )}
                                    >
                                      <small className="w-9 @max-[500px]:w-6.5 shrink-0 pr-2 @max-[500px]:pr-1 select-none text-right text-[11px] @max-[500px]:text-[10px] leading-[21px] text-muted border-r border-line">
                                        {r.before?.n}
                                      </small>
                                      <pre className="m-0 min-w-0 px-2 @max-[500px]:px-1.5 @max-[500px]:text-xs whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                                        {r.before ? (
                                          <HighlightedText
                                            text={r.before.text}
                                            parts={r.before.parts}
                                            tone={r.same ? 'same' : 'del'}
                                          />
                                        ) : null}
                                      </pre>
                                    </div>
                                    <div
                                      className={classNames(
                                        'flex min-w-0 border-l border-line',
                                        !r.same && r.after && 'bg-good-bg text-good',
                                      )}
                                    >
                                      <small className="w-9 @max-[500px]:w-6.5 shrink-0 pr-2 @max-[500px]:pr-1 select-none text-right text-[11px] @max-[500px]:text-[10px] leading-[21px] text-muted border-r border-line">
                                        {r.after?.n}
                                      </small>
                                      <pre className="m-0 min-w-0 px-2 @max-[500px]:px-1.5 @max-[500px]:text-xs whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                                        {r.after ? (
                                          <HighlightedText
                                            text={r.after.text}
                                            parts={r.after.parts}
                                            tone={r.same ? 'same' : 'add'}
                                          />
                                        ) : null}
                                      </pre>
                                    </div>
                                  </div>
                                ))
                              : (slice as UnifiedRow[]).map((r, ri) => (
                                  <div
                                    key={ri}
                                    className={classNames(
                                      'flex min-w-0',
                                      r.kind === 'add' && 'bg-good-bg text-good',
                                      r.kind === 'del' && 'bg-error-bg text-error',
                                    )}
                                  >
                                    <small className="w-9 @max-[500px]:w-6 shrink-0 pr-1.5 select-none text-right text-[11px] @max-[500px]:text-[10px] leading-[21px] text-muted border-r border-line">
                                      {r.oldN ?? ''}
                                    </small>
                                    <small className="w-9 @max-[500px]:w-6 shrink-0 pr-1.5 select-none text-right text-[11px] @max-[500px]:text-[10px] leading-[21px] text-muted border-r border-line">
                                      {r.newN ?? ''}
                                    </small>
                                    <span
                                      aria-hidden="true"
                                      className="w-4 shrink-0 select-none text-center text-xs leading-[21px] opacity-75"
                                    >
                                      {r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '}
                                    </span>
                                    <pre className="m-0 min-w-0 flex-1 pr-3 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                                      <HighlightedText text={r.text} parts={r.parts} tone={r.kind} />
                                    </pre>
                                  </div>
                                ))}
                          </div>
                        )
                      })}
                      {total > limit && (
                        <button
                          type="button"
                          className={btn('ghost', 'sm', 'text-link hover:text-link m-2 font-sans')}
                          onClick={() =>
                            setLimits((prev) => ({
                              ...prev,
                              [f.key]: (prev[f.key] ?? DEFAULT_FILE_LINES) + 360,
                            }))
                          }
                        >
                          변경 더 보기 ({total - limit}줄 남음)
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )
            })}
            {truncatedNotice && (
              <p className="px-3.5 py-2.5 text-xs text-muted font-sans break-keep">{truncatedNotice}</p>
            )}
          </div>
        ) : (
          <>
            {split && (
              <p className="px-3.5 py-2 text-xs text-muted font-sans break-keep">
                나란히 보기에 적합하지 않은 변경을 줄별로 표시합니다.
              </p>
            )}
            {rawLines.slice(0, fallbackCount).map((line, i) => (
              <pre
                key={i}
                className={classNames(
                  'm-0 px-3.5 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]',
                  /^(\+\+\+|---|@@|Index:|===)/.test(line)
                    ? 'bg-soft text-muted'
                    : line.startsWith('+')
                      ? 'bg-good-bg text-good'
                      : line.startsWith('-')
                        ? 'bg-error-bg text-error'
                        : '',
                )}
              >
                {line || ' '}
              </pre>
            ))}
            {rawLines.length > fallbackCount && (
              <button
                type="button"
                className={btn('ghost', 'sm', 'text-link hover:text-link m-2 font-sans')}
                onClick={() => setFallbackCount((n) => n + 360)}
              >
                변경 더 보기
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
