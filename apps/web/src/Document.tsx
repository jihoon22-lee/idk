import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import gfm from 'remark-gfm'
import {
  Copy,
  Download,
  Pin,
  Trash2,
  Plus,
  ExternalLink,
  ChartColumn,
  FileJson,
  ChevronDown,
  ArrowDownToLine,
} from 'lucide-react'
import type { Artifact, Chart, Constraint, Workspace } from '@idk/contracts'
import { handoff, markdownFor } from '@idk/engine'
import { classNames, Menu, Modal, clean, saveFile, useLeaveWarning } from './common.tsx'
import { useApp } from './state.tsx'
import { btn, ui } from './ui/primitives.tsx'

function ChartView({ table, onChange }: { table: Chart; onChange?: (t: Chart) => void }) {
  const [column, select] = useState(1)
  const [weights, set] = useState(table.weights)
  const [editing, edit] = useState(false)
  const [rows, write] = useState(table.rows)
  const [columns, fields] = useState(table.columns)
  const nums = rows.map((r) =>
    weights
      ? r.slice(1).reduce((s, v, i) => s + Number(v) * (weights[i] ?? 1), 0) /
        Math.max(
          1,
          columns.slice(1).reduce((s, _, i) => s + (weights[i] ?? 1), 0),
        )
      : Number(r[column].replace(/,/g, '')),
  )
  const max = Math.max(1, ...nums.map(Math.abs).filter(Number.isFinite))
  const app = useApp()
  function save() {
    if (columns.length < 2 || !rows.length || columns.some((c) => !c.trim())) {
      app.notify('열 제목과 데이터 행을 확인하세요.')
      return
    }
    onChange?.({ columns, rows, weights })
    edit(false)
  }
  return (
    <div className="my-2">
      {onChange && (
        <div className="flex items-center justify-between gap-2 mb-2">
          <b className="text-sm font-semibold text-ink">{weights ? '판단 기준' : '데이터'}</b>
          <button
            type="button"
            className={btn('ghost', 'sm')}
            onClick={() => (editing ? save() : edit(true))}
          >
            {editing ? '새 버전으로 저장' : '표 편집'}
          </button>
        </div>
      )}
      {weights &&
        columns.slice(1).map((c, i) => (
          <label key={i} className="flex items-center justify-between gap-2.5 my-2 text-[13px] text-ink">
            <span>{c}</span>
            <input
              type="range"
              className="w-[45%] ml-auto cursor-pointer accent-accent"
              min="0"
              max={Math.max(5, table.weights?.[i] ?? 1)}
              step="1"
              value={weights[i] ?? 1}
              onChange={(e) => {
                const w = [...weights]
                w[i] = Number(e.target.value)
                set(w)
              }}
            />
            <b className="tabular-nums min-w-5 text-right">{weights[i] ?? 1}</b>
          </label>
        ))}
      {weights && onChange && JSON.stringify(table.weights) !== JSON.stringify(weights) && !editing && (
        <button
          type="button"
          className="text-[13px] font-semibold text-link hover:underline mt-1 mb-2"
          onClick={save}
        >
          현재 가중치로 저장
        </button>
      )}
      <div className="overflow-auto max-w-full my-4 [&_td:not(:first-child)]:text-right">
        <table>
          <thead>
            <tr>
              {columns.map((name, i) => (
                <th key={i}>
                  {editing ? (
                    <input
                      className="min-w-[72px] w-full px-2 py-1 rounded-xs border border-edge bg-panel text-[13px] text-ink"
                      aria-label={'열 ' + (i + 1)}
                      value={name}
                      onChange={(e) => fields(columns.map((v, j) => (j === i ? e.target.value : v)))}
                    />
                  ) : (
                    name
                  )}
                </th>
              ))}
              {editing && <th>삭제</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, k) => (
              <tr key={k}>
                {row.map((cell, i) => (
                  <td key={i}>
                    {editing ? (
                      <input
                        className="min-w-[72px] w-full px-2 py-1 rounded-xs border border-edge bg-panel text-[13px] text-ink"
                        value={cell}
                        aria-label={columns[i] + ' ' + (k + 1)}
                        onChange={(e) =>
                          write(
                            rows.map((r, m) =>
                              k === m ? r.map((c, n) => (n === i ? e.target.value : c)) : r,
                            ),
                          )
                        }
                      />
                    ) : (
                      cell
                    )}
                  </td>
                ))}
                {editing && (
                  <td>
                    <button
                      type="button"
                      className={ui.iconBtnSm}
                      aria-label="행 삭제"
                      title="행 삭제"
                      onClick={() => write(rows.filter((_, j) => j !== k))}
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <div className="flex items-center justify-between gap-2 my-2">
          <button
            type="button"
            className={btn('ghost', 'sm')}
            onClick={() => write([...rows, columns.map(() => '')])}
          >
            <Plus size={14} />행 추가
          </button>
          <button
            type="button"
            className={btn('ghost', 'sm')}
            onClick={() => {
              edit(false)
              write(table.rows)
              fields(table.columns)
              set(table.weights)
            }}
          >
            취소
          </button>
        </div>
      )}
      {!editing && nums.some(Number.isFinite) && (
        <div className="bar-list border border-line bg-panel rounded-md p-3.5 my-3.5">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <ChartColumn size={16} className="text-muted shrink-0" />
            {!weights ? (
              <select
                value={column}
                aria-label="차트 기준"
                className={ui.select + ' w-auto max-w-[85%]'}
                onChange={(e) => select(Number(e.target.value))}
              >
                {columns.slice(1).map((col, k) => (
                  <option key={k} value={k + 1}>
                    {col}
                  </option>
                ))}
              </select>
            ) : (
              <b className="text-[13px] font-semibold text-ink">가중 평균</b>
            )}
          </div>
          {nums.slice(0, 30).map((v, i) => (
            <div key={i} className="grid items-center gap-2.5 grid-cols-[24%_1fr_20%] text-xs my-2">
              <span className="truncate text-body">{rows[i][0]}</span>
              <div className="rounded-full bg-inset overflow-hidden">
                <i
                  className="block h-2.5 rounded-full bg-solid transition-[width] duration-200"
                  style={{
                    width: (Number.isFinite(v) ? Math.abs(v / max) * 100 : 0) + '%',
                    background: v < 0 ? 'var(--idk-error)' : undefined,
                  }}
                />
              </div>
              <b className="text-right tabular-nums text-ink">
                {Number.isFinite(v) ? Number(v.toFixed(2)).toLocaleString() : '—'}
              </b>
            </div>
          ))}
          {rows.length > 30 && <small className="text-xs text-muted">처음 30개 항목 표시</small>}
        </div>
      )}
    </div>
  )
}
export function ExportMenu({
  artifact: a,
  state,
  child,
}: {
  artifact: Artifact
  state: Workspace
  child?: React.ReactNode
}) {
  const app = useApp()
  const md = markdownFor(a)
  async function download() {
    const { zipSync, strToU8 } = await import('fflate')
    const entries = Object.fromEntries(Object.entries(a.files).map(([k, v]) => [k, strToU8(v)]))
    const zip = zipSync({
      ...entries,
      'idk-export/brief.md': strToU8(handoff(state, a)),
      'idk-export/artifact.json': strToU8(JSON.stringify(a, null, 2)),
    })
    saveFile(a.title + '.zip', zip, 'application/zip')
  }
  return (
    <Menu
      align="end"
      trigger={
        child ?? (
          <button type="button" className={btn('secondary', 'sm')}>
            <Download size={14} />
            내보내기
            <ChevronDown size={12} />
          </button>
        )
      }
      label="선택한 결과"
      options={[
        {
          label: '구현 요청 복사',
          icon: <Copy size={16} />,
          run: () =>
            app.safe(async () => {
              await navigator.clipboard.writeText(handoff(state, a))
              app.notify('요청과 결정 사항을 복사했습니다.')
            }),
        },
        {
          label: 'Markdown 문서',
          icon: <Download size={16} />,
          run: () => saveFile(a.title + '.md', md, 'text/markdown;charset=utf-8'),
        },
        {
          label: 'JSON 데이터',
          icon: <FileJson size={16} />,
          run: () => saveFile(a.title + '.json', JSON.stringify(a, null, 2), 'application/json'),
        },
        { label: '소스·명세 ZIP', icon: <ArrowDownToLine size={16} />, run: () => app.safe(download) },
      ]}
    />
  )
}
export function EditDocument({
  artifact: a,
  close,
  commit,
}: {
  artifact: Artifact
  close: () => void
  commit: (a: Artifact) => Promise<void>
}) {
  const [title, t] = useState(a.title),
    [summary, s] = useState(a.summary),
    [body, b] = useState(a.markdown)
  const [saving, pending] = useState(false)
  const [error, warn] = useState('')
  const changed = title !== a.title || summary !== a.summary || body !== a.markdown
  useLeaveWarning(changed)
  const app = useApp()
  return (
    <Modal
      title="문서 편집"
      close={() => {
        if (!saving && (!changed || confirm('수정 중인 문서를 저장하지 않고 닫을까요?'))) close()
      }}
      wide
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          pending(true)
          app.safe(async () => {
            try {
              warn('')
              const next = { ...a, title: title.trim(), summary, markdown: body }
              const pins = app.project?.state.pins ?? []
              if (pins.some((p) => p.label === '문장')) {
                const { requireSentences } = await import('@idk/engine/composition')
                requireSentences(pins, next, a)
              }
              await commit(next)
              close()
            } catch (e) {
              warn(e instanceof Error ? e.message : '문서를 저장하지 못했습니다.')
            } finally {
              pending(false)
            }
          })
        }}
      >
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
          제목
          <input
            className={ui.input + ' font-normal'}
            required
            maxLength={240}
            value={title}
            onChange={(e) => t(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
          요약
          <textarea
            className={ui.input + ' font-normal min-h-18 resize-y'}
            value={summary}
            maxLength={7000}
            onChange={(e) => s(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
          본문 · Markdown
          <textarea
            className={ui.input + ' font-normal resize-y'}
            rows={12}
            maxLength={300000}
            value={body}
            onChange={(e) => b(e.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className={ui.noticeError}>
            {error}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] text-muted">원래 버전도 남습니다.</span>
          <button
            type="submit"
            className={btn('primary', 'md', 'primary')}
            disabled={saving || !title.trim()}
          >
            새 버전으로 저장
          </button>
        </div>
      </form>
    </Modal>
  )
}
export default function DocumentView({
  artifact: a,
  state,
  pin,
  onChange,
}: {
  artifact: Artifact
  state: Workspace
  pin: (value: Omit<Constraint, 'id'>) => void
  onChange?: (a: Artifact) => void
}) {
  const [excerpt, set] = useState('')
  const paper = useRef<HTMLDivElement>(null)
  useEffect(() => {
    set('')
    let timer: number
    // Keyboard and touch selection can change long after the original pointer event.
    const read = () => {
      const selection = getSelection()
      if (!selection || selection.isCollapsed) return
      const local = paper.current
      const inside = local?.contains(selection.anchorNode) && local.contains(selection.focusNode)
      const text = inside ? selection.toString().trim() : ''
      set(text.length <= 16000 ? text : '')
    }
    const changed = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(read, 120)
    }
    document.addEventListener('selectionchange', changed)
    return () => {
      document.removeEventListener('selectionchange', changed)
      window.clearTimeout(timer)
    }
  }, [a])
  return (
    <div className="document relative flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin]">
      <div className="paper" ref={paper} onPointerDown={() => set('')}>
        <h1>{a.title}</h1>
        <p className="lede">{a.summary}</p>
        {a.table && (
          <ChartView table={a.table} onChange={onChange ? (t) => onChange({ ...a, table: t }) : undefined} />
        )}
        <Prose text={a.markdown} />
        {a.sources.length > 0 && (
          <div className="border-t border-line mt-8 pt-1">
            <h3>참고한 자료</h3>
            {a.sources.map((s, i) => (
              <div key={i} className="my-2">
                <a
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1"
                >
                  {s.title} <ExternalLink size={12} className="inline-block" />
                </a>
                {s.quote && <p className="text-[13px] text-muted mt-1">{s.quote}</p>}
              </div>
            ))}
          </div>
        )}
        {!!a.parts.length && (
          <div className="border-t border-line mt-8 pt-1">
            <h3>이어갈 수 있는 요소</h3>
            {a.parts.map((p, i) => {
              const kept = state.pins.some((v) => v.value === p.value)
              return (
                <button
                  type="button"
                  className={classNames(
                    'flex items-start gap-2 w-full text-left rounded-sm px-2 py-2 text-[13px] transition-colors',
                    kept
                      ? 'bg-accent-soft text-link font-medium'
                      : 'text-body hover:bg-accent-soft hover:text-link',
                  )}
                  onClick={() => pin(p)}
                  key={i}
                >
                  <Pin size={14} className="mt-1 shrink-0" />
                  <span>
                    <b className="mr-1.5">{p.label}</b> {p.value}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>
      {excerpt && (
        <button
          type="button"
          className="pin-quote sticky bottom-3 z-1 mx-auto -mt-9 mb-1.5 flex items-center gap-1.5 w-max max-w-full rounded-sm bg-dark-btn text-dark-btn-ink px-3 py-1.5 text-xs font-medium shadow-pop hover:bg-dark-btn-hover"
          onClick={() => {
            pin({ label: '문장', value: excerpt })
            set('')
            getSelection()?.removeAllRanges()
          }}
        >
          <Pin size={14} />“{clean(excerpt, 24)}”{' '}
          {state.pins.some((p) => p.value === excerpt && !p.element) ? '고정 해제' : '고정'}
        </button>
      )}
    </div>
  )
}

export function Prose({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[gfm]}
      skipHtml
      components={{
        a: ({ href, children }) =>
          href?.startsWith('https://') ? (
            <a href={href} rel="noopener noreferrer" target="_blank">
              {children}
            </a>
          ) : (
            <span>{children}</span>
          ),
        img: ({ alt }) => <span>{alt}</span>,
      }}
    >
      {text}
    </ReactMarkdown>
  )
}
