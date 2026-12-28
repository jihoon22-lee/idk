import { useMemo, useState } from 'react'
import { Columns2, List } from 'lucide-react'
import { parsePatch } from 'diff'
import { classNames } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'

type Line = { n: number; text: string }
type Pair = { before?: Line; after?: Line; heading?: string; same?: boolean }

function rowsFor(text: string): Pair[] {
  const result: Pair[] = []
  let lineCount = 0
  try {
    const patches = parsePatch(text)
    for (const p of patches) {
      result.push({ heading: p.newFileName === '/dev/null' ? p.oldFileName : p.newFileName })
      for (const block of p.hunks) {
        let left = block.oldStart,
          right = block.newStart
        result.push({ heading: '@@ −' + left + ' +' + right + ' @@' })
        let removed: Line[] = [],
          inserted: Line[] = []
        function flush() {
          for (let i = 0; i < Math.max(removed.length, inserted.length); i++)
            result.push({ before: removed[i], after: inserted[i] })
          removed = []
          inserted = []
        }
        for (const line of block.lines) {
          if (++lineCount > 20_000) return []
          if (line.startsWith('-')) removed.push({ text: line.slice(1), n: left++ })
          else if (line.startsWith('+')) inserted.push({ text: line.slice(1), n: right++ })
          else if (line.startsWith(' ')) {
            flush()
            result.push({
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
    return []
  }
  return result
}

export default function DiffPane({ text, title }: { text: string; title: string }) {
  const [split, setSplit] = useState(false)
  const [count, setCount] = useState(360)
  const lines = useMemo(() => text.split('\n'), [text])
  const paired = useMemo(() => (split ? rowsFor(text) : []), [split, text])
  const more = (paired.length || lines.length) > count
  if (!text.trim())
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted text-[13px]">
        비교할 변경 사항이 없습니다.
      </div>
    )
  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0">
      <div className="flex items-center justify-between flex-wrap gap-2 px-4 py-2.5 shrink-0 @max-[500px]:p-2">
        <strong className="font-semibold text-[13px] text-ink">{title}</strong>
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
      <div
        className="flex-1 min-h-0 overflow-auto border-t border-line bg-surface font-mono text-[12.5px] leading-[1.7] text-ink"
        tabIndex={0}
        role="region"
        aria-label="코드 변경 내역"
      >
        {split && !paired.length && (
          <p className="px-3.5 py-2 text-xs text-muted font-sans break-keep">
            나란히 보기에 적합하지 않은 변경을 줄별로 표시합니다.
          </p>
        )}
        {paired.length > 0 ? (
          <div>
            {paired.slice(0, count).map((r, i) =>
              r.heading !== undefined ? (
                <div
                  className="block px-3.5 bg-soft text-muted whitespace-pre-wrap [overflow-wrap:anywhere]"
                  key={i}
                >
                  {r.heading}
                </div>
              ) : (
                <div className="grid grid-cols-2" key={i}>
                  <div
                    className={classNames('flex min-w-0', !r.same && r.before && 'bg-error-bg text-error')}
                  >
                    <small className="w-9 @max-[500px]:w-6.5 shrink-0 pr-2 @max-[500px]:pr-1 select-none text-right text-[11px] @max-[500px]:text-[10px] leading-[21px] text-muted border-r border-line">
                      {r.before?.n}
                    </small>
                    <pre className="m-0 min-w-0 px-2 @max-[500px]:px-1.5 @max-[500px]:text-xs whitespace-pre-wrap [overflow-wrap:anywhere] font-[inherit]">
                      {r.before?.text}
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
                      {r.after?.text}
                    </pre>
                  </div>
                </div>
              ),
            )}
          </div>
        ) : (
          lines.slice(0, count).map((line, i) => (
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
          ))
        )}
        {more && (
          <button
            type="button"
            className={btn('ghost', 'sm', 'text-link hover:text-link m-2')}
            onClick={() => setCount((n) => n + 360)}
          >
            변경 더 보기
          </button>
        )}
      </div>
    </div>
  )
}
