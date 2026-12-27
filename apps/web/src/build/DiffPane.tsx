import { useMemo, useState } from 'react'
import { Columns2, List } from 'lucide-react'
import { parsePatch } from 'diff'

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
  if (!text.trim()) return <div className="bld-empty">비교할 변경 사항이 없습니다.</div>
  return (
    <div className="bld-diff">
      <div className="bld-between bld-diffbar">
        <strong>{title}</strong>
        <div className="bld-segment" role="group" aria-label="변경 표시 방식">
          <button type="button" aria-pressed={!split} onClick={() => setSplit(false)}>
            <List />
            줄별
          </button>
          <button type="button" aria-pressed={split} onClick={() => setSplit(true)}>
            <Columns2 />
            나란히
          </button>
        </div>
      </div>
      <div className="bld-diffscroll" tabIndex={0} role="region" aria-label="코드 변경 내역">
        {split && !paired.length && (
          <p className="bld-note">나란히 보기에 적합하지 않은 변경을 줄별로 표시합니다.</p>
        )}
        {paired.length > 0 ? (
          <div className="bld-pairs">
            {paired.slice(0, count).map((r, i) =>
              r.heading !== undefined ? (
                <div className="bld-diffhead" key={i}>
                  {r.heading}
                </div>
              ) : (
                <div className="bld-pair" key={i}>
                  <div className={r.same || !r.before ? '' : 'bld-removed'}>
                    <small>{r.before?.n}</small>
                    <pre>{r.before?.text}</pre>
                  </div>
                  <div className={r.same || !r.after ? '' : 'bld-added'}>
                    <small>{r.after?.n}</small>
                    <pre>{r.after?.text}</pre>
                  </div>
                </div>
              ),
            )}
          </div>
        ) : (
          lines.slice(0, count).map((line, i) => (
            <pre
              key={i}
              className={
                /^(\+\+\+|---|@@|Index:|===)/.test(line)
                  ? 'bld-diffhead'
                  : line.startsWith('+')
                    ? 'bld-added'
                    : line.startsWith('-')
                      ? 'bld-removed'
                      : ''
              }
            >
              {line || ' '}
            </pre>
          ))
        )}
        {more && (
          <button type="button" className="bld-link" onClick={() => setCount((n) => n + 360)}>
            변경 더 보기
          </button>
        )}
      </div>
    </div>
  )
}
