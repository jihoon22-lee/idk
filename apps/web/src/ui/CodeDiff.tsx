import { diffChars, diffWordsWithSpace, parsePatch } from 'diff'
import { classNames } from '../common.tsx'

export type InlineDiffPart = { text: string; changed: boolean }
export type DiffLine = { n: number; text: string; parts?: InlineDiffPart[] }
export type UnifiedDiffRow = {
  before?: DiffLine
  after?: DiffLine
  heading?: string
  hunkIndex?: number
  same?: boolean
}

export function computeInlineDiffParts(
  before: string,
  after: string,
  maxCharDiff = 800,
): { left: InlineDiffPart[]; right: InlineDiffPart[] } {
  if (before.length + after.length > 2000) {
    return {
      left: [{ text: before, changed: false }],
      right: [{ text: after, changed: false }],
    }
  }
  const chunks =
    before.length + after.length <= maxCharDiff ? diffChars(before, after) : diffWordsWithSpace(before, after)
  const left: InlineDiffPart[] = []
  const right: InlineDiffPart[] = []
  for (const part of chunks) {
    if (part.removed) left.push({ text: part.value, changed: true })
    else if (part.added) right.push({ text: part.value, changed: true })
    else {
      left.push({ text: part.value, changed: false })
      right.push({ text: part.value, changed: false })
    }
  }
  return { left, right }
}

export function parseUnifiedPatchRows(
  patchText: string,
  options: { maxLines?: number; inlineHighlight?: boolean } = {},
): {
  rows: UnifiedDiffRow[]
  added: number
  removed: number
  hunks: number
  truncated: boolean
} {
  const maxLines = options.maxLines ?? 20_000
  const inlineHighlight = options.inlineHighlight ?? false
  const rows: UnifiedDiffRow[] = []
  let added = 0
  let removed = 0
  let hunks = 0
  let lineCount = 0
  let truncated = false

  try {
    const patches = parsePatch(patchText)
    for (const p of patches) {
      for (const block of p.hunks) {
        const hunkIndex = hunks++
        let left = block.oldStart
        let right = block.newStart
        rows.push({
          heading: `@@ −${block.oldStart},${block.oldLines} +${block.newStart},${block.newLines} @@`,
          hunkIndex,
        })
        let del: DiffLine[] = []
        let ins: DiffLine[] = []
        const flush = () => {
          if (!del.length && !ins.length) return
          if (inlineHighlight) {
            const paired = Math.min(del.length, ins.length)
            for (let i = 0; i < paired; i++) {
              const { left: lParts, right: rParts } = computeInlineDiffParts(del[i].text, ins[i].text)
              del[i] = { ...del[i], parts: lParts }
              ins[i] = { ...ins[i], parts: rParts }
            }
          }
          const len = Math.max(del.length, ins.length)
          for (let i = 0; i < len; i++) {
            rows.push({ before: del[i], after: ins[i] })
          }
          del = []
          ins = []
        }
        for (const line of block.lines) {
          if (++lineCount > maxLines) {
            flush()
            truncated = true
            return { rows, added, removed, hunks, truncated }
          }
          if (line.startsWith('-')) {
            removed++
            del.push({ text: line.slice(1), n: left++ })
          } else if (line.startsWith('+')) {
            added++
            ins.push({ text: line.slice(1), n: right++ })
          } else if (line.startsWith(' ')) {
            flush()
            rows.push({
              before: { text: line.slice(1), n: left++ },
              after: { text: line.slice(1), n: right++ },
              same: true,
            })
          }
        }
        flush()
      }
    }
  } catch {
    return { rows: [], added: 0, removed: 0, hunks: 0, truncated: false }
  }
  return { rows, added, removed, hunks, truncated }
}

export function DiffInlineText({
  text,
  parts,
  tone,
}: {
  text: string
  parts?: InlineDiffPart[]
  tone: 'removed' | 'added' | 'same'
}) {
  if (!parts || tone === 'same') return <>{text || ' '}</>
  const markCls =
    tone === 'removed'
      ? 'rounded-[2px] bg-error/25 text-ink dark:bg-error/35'
      : 'rounded-[2px] bg-good/25 text-ink dark:bg-good/35'
  return (
    <>
      {parts.length
        ? parts.map((p, idx) =>
            p.changed ? (
              <mark key={idx} className={markCls}>
                {p.text}
              </mark>
            ) : (
              <span key={idx}>{p.text}</span>
            ),
          )
        : ' '}
    </>
  )
}

export function CodeDiffRows({
  rows,
  split,
  inlineHighlight = true,
  limit = 600,
}: {
  rows: UnifiedDiffRow[]
  split: boolean
  inlineHighlight?: boolean
  limit?: number
}) {
  const visible = rows.slice(0, limit)
  if (split) {
    return (
      <div>
        {visible.map((r, idx) => {
          if (r.heading) {
            return (
              <div
                key={idx}
                data-diff-hunk={r.hunkIndex}
                className="border-y border-line/60 bg-soft px-3 py-0.5 text-[11px] text-muted"
              >
                {r.heading}
              </div>
            )
          }
          const inline =
            inlineHighlight && !r.same && r.before && r.after
              ? r.before.parts && r.after.parts
                ? { left: r.before.parts, right: r.after.parts }
                : computeInlineDiffParts(r.before.text, r.after.text)
              : undefined
          return (
            <div key={idx} className="grid grid-cols-2">
              <div className={classNames('flex min-w-0', !r.same && r.before && 'bg-error-bg/80 text-error')}>
                <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted">
                  {r.before?.n}
                </small>
                <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                  {r.before ? (
                    <DiffInlineText
                      text={r.before.text}
                      parts={inline?.left}
                      tone={r.same ? 'same' : 'removed'}
                    />
                  ) : (
                    ' '
                  )}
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
                  {r.after ? (
                    <DiffInlineText
                      text={r.after.text}
                      parts={inline?.right}
                      tone={r.same ? 'same' : 'added'}
                    />
                  ) : (
                    ' '
                  )}
                </pre>
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div>
      {visible.map((r, idx) => {
        if (r.heading) {
          return (
            <div
              key={idx}
              data-diff-hunk={r.hunkIndex}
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
        const inline =
          inlineHighlight && r.before && r.after
            ? r.before.parts && r.after.parts
              ? { left: r.before.parts, right: r.after.parts }
              : computeInlineDiffParts(r.before.text, r.after.text)
            : undefined
        return (
          <div key={idx}>
            {r.before && (
              <div className="flex min-w-0 bg-error-bg/80 text-error">
                <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted">
                  {r.before.n}
                </small>
                <small className="w-8 shrink-0 select-none border-r border-line pr-1.5 text-right text-[10px] text-muted" />
                <pre className="m-0 min-w-0 flex-1 px-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                  {'− '}
                  <DiffInlineText text={r.before.text} parts={inline?.left} tone="removed" />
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
                  {'+ '}
                  <DiffInlineText text={r.after.text} parts={inline?.right} tone="added" />
                </pre>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
