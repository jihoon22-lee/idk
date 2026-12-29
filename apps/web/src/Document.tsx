import {
  Children,
  cloneElement,
  isValidElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import ReactMarkdown from 'react-markdown'
import gfm from 'remark-gfm'
import {
  Copy,
  Check,
  Download,
  Pin,
  Trash2,
  Plus,
  ExternalLink,
  ChartColumn,
  FileJson,
  ChevronDown,
  ArrowDownToLine,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Columns2,
  Eye,
  Pencil,
} from 'lucide-react'
import type { Artifact, Chart, Constraint, Workspace } from '@idk/contracts'
import { handoff, markdownFor } from '@idk/engine'
import { classNames, Menu, Modal, clean, saveFile, useLeaveWarning } from './common.tsx'
import { askConfirm } from './ConfirmDialog.tsx'
import { isSafeHttpsUrl } from './lib/sanitize.ts'
import { useApp } from './state.tsx'
import { btn, ui } from './ui/primitives.tsx'

/** Parse formatted numeric cells like ₩12,500, $1,200, €45.20, 42.5%, (1,200), 1,200원 */
function parseNumericValue(raw: string): number {
  const s = raw.trim()
  if (!s) return Number.NaN
  const accounting = /^\(\s*(?:[₩$€£¥]\s*)?(\d[\d,]*(?:\.\d+)?)\s*(?:%|원|[₩$€£¥])?\s*\)$/.exec(s)
  if (accounting) {
    const n = Number(accounting[1].replace(/,/g, ''))
    return Number.isFinite(n) ? -n : Number.NaN
  }
  const match =
    /^([+-])?\s*(?:[₩$€£¥]\s*)?([+-])?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:%|원|[₩$€£¥]|KRW|USD|EUR)?$/i.exec(s)
  if (!match) return Number.NaN
  if (match[1] && match[2]) return Number.NaN
  const sign = match[1] === '-' || match[2] === '-' ? -1 : 1
  const n = Number(match[3].replace(/,/g, ''))
  return Number.isFinite(n) ? sign * n : Number.NaN
}

type SortState = { col: number; dir: 'asc' | 'desc' } | null

function ChartView({ table, onChange }: { table: Chart; onChange?: (t: Chart) => void }) {
  const [column, select] = useState(1)
  const [weights, set] = useState(table.weights)
  const [editing, edit] = useState(false)
  const [rows, write] = useState(table.rows)
  const [columns, fields] = useState(table.columns)
  const [sortState, setSortState] = useState<SortState>(null)

  useEffect(() => {
    write(table.rows)
    fields(table.columns)
    set(table.weights)
    setSortState(null)
    select((prev) => Math.min(Math.max(1, prev), Math.max(1, table.columns.length - 1)))
  }, [table])

  const displayedRows = useMemo(() => {
    if (editing || !sortState || sortState.col >= columns.length) return rows
    const { col, dir } = sortState
    const factor = dir === 'asc' ? 1 : -1
    return rows
      .map((row, idx) => ({ row, idx }))
      .sort((a, b) => {
        const av = a.row[col] ?? ''
        const bv = b.row[col] ?? ''
        const an = parseNumericValue(av)
        const bn = parseNumericValue(bv)
        if (Number.isFinite(an) && Number.isFinite(bn)) {
          if (an !== bn) return (an - bn) * factor
        } else {
          const cmp = av.localeCompare(bv, 'ko', { numeric: true, sensitivity: 'base' })
          if (cmp !== 0) return cmp * factor
        }
        return a.idx - b.idx
      })
      .map((item) => item.row)
  }, [editing, sortState, columns.length, rows])

  const activeCol = Math.min(Math.max(1, column), Math.max(1, columns.length - 1))
  const nums = displayedRows.map((r) => {
    if (weights) {
      let total = 0
      let totalWeight = 0
      let hasAny = false
      for (let i = 0; i < columns.length - 1; i++) {
        const v = parseNumericValue(r[i + 1] ?? '')
        const w = weights[i] ?? 1
        if (Number.isFinite(v)) {
          total += v * w
          totalWeight += w
          hasAny = true
        }
      }
      return hasAny ? total / Math.max(1, totalWeight) : Number.NaN
    }
    return parseNumericValue(r[activeCol] ?? '')
  })
  const max = Math.max(1, ...nums.map(Math.abs).filter(Number.isFinite))
  const app = useApp()

  function toggleSort(col: number) {
    setSortState((prev) => {
      if (!prev || prev.col !== col) return { col, dir: 'asc' }
      if (prev.dir === 'asc') return { col, dir: 'desc' }
      return null
    })
  }

  function addColumn() {
    if (columns.length >= 24) {
      app.notify('열은 최대 24개까지 추가할 수 있습니다.')
      return
    }
    fields([...columns, '새 열'])
    write(rows.map((r) => [...r, '']))
    if (weights) set([...weights, 1])
  }

  function removeColumn(colIdx: number) {
    if (columns.length <= 2) return
    const nextCols = columns.filter((_, j) => j !== colIdx)
    fields(nextCols)
    write(rows.map((r) => r.filter((_, j) => j !== colIdx)))
    if (weights && colIdx > 0) set(weights.filter((_, j) => j !== colIdx - 1))
    select((prev) => Math.min(Math.max(1, prev), Math.max(1, nextCols.length - 1)))
    setSortState(null)
  }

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
              {columns.map((name, i) => {
                const sorted = !editing && sortState?.col === i ? sortState.dir : undefined
                return (
                  <th
                    key={i}
                    aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                  >
                    {editing ? (
                      <div className="flex items-center gap-1">
                        <input
                          className="min-w-[72px] w-full px-2 py-1 rounded-xs border border-edge bg-panel text-[13px] text-ink"
                          aria-label={'열 ' + (i + 1)}
                          value={name}
                          onChange={(e) => fields(columns.map((v, j) => (j === i ? e.target.value : v)))}
                        />
                        {columns.length > 2 && (
                          <button
                            type="button"
                            className={ui.iconBtnSm + ' min-h-7 min-w-7 shrink-0'}
                            aria-label={(name || '열 ' + (i + 1)) + ' 열 삭제'}
                            title="열 삭제"
                            onClick={() => removeColumn(i)}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={classNames(
                          'inline-flex items-center gap-1 text-left font-semibold text-ink hover:text-link transition-colors',
                          i > 0 && 'ml-auto',
                        )}
                        onClick={() => toggleSort(i)}
                        title={
                          sorted === 'asc'
                            ? '내림차순으로 정렬'
                            : sorted === 'desc'
                              ? '정렬 해제'
                              : '오름차순으로 정렬'
                        }
                      >
                        <span>{name}</span>
                        {sorted === 'asc' ? (
                          <ArrowUp size={13} className="text-link shrink-0" />
                        ) : sorted === 'desc' ? (
                          <ArrowDown size={13} className="text-link shrink-0" />
                        ) : (
                          <ArrowUpDown size={12} className="text-muted/60 shrink-0" />
                        )}
                      </button>
                    )}
                  </th>
                )
              })}
              {editing && <th>삭제</th>}
            </tr>
          </thead>
          <tbody>
            {displayedRows.map((row, k) => (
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
        <div className="flex flex-wrap items-center justify-between gap-2 my-2">
          <div className="flex items-center gap-1.5">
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
              disabled={columns.length >= 24}
              onClick={addColumn}
            >
              <Plus size={14} />열 추가
            </button>
          </div>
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
                value={activeCol}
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
              <span className="truncate text-body">{displayedRows[i][0]}</span>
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
          {displayedRows.length > 30 && <small className="text-xs text-muted">처음 30개 항목 표시</small>}
        </div>
      )}
    </div>
  )
}

import { escapeHtmlText, renderSlideMarkdownHtml, resolveSafeSlideVisual } from './formats/SlideStage.tsx'
import { isSafeRasterDataImage } from './lib/sanitize.ts'

function escapeCsvCell(value: string): string {
  const safe = value.replace(/\r\n?/g, '\n')
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function tableToCsv(table: Chart): string {
  const header = table.columns.map(escapeCsvCell).join(',')
  const body = table.rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')
  return '\uFEFF' + header + '\r\n' + body + '\r\n'
}

function buildOfflineSlidesHtml(a: Artifact): string {
  const slides = a.slides ?? []
  const sections = slides
    .map((sl, idx) => {
      const visual = resolveSafeSlideVisual(sl.visual)
      const visualTag = visual
        ? `<div class="visual"><img src="${escapeHtmlText(visual)}" alt="${escapeHtmlText(sl.title)}" /></div>`
        : ''
      const notesTag = sl.notes?.trim()
        ? `<aside class="notes"><strong>발표 노트</strong><p>${escapeHtmlText(sl.notes.trim())}</p></aside>`
        : ''
      return `<section class="slide" data-slide="${idx}"${idx === 0 ? '' : ' hidden'}>
  <header class="meta"><span>${idx + 1} / ${slides.length}</span><span>${escapeHtmlText(a.title)}</span></header>
  <div class="content layout-${escapeHtmlText(sl.layout ?? 'content')}">
    <div class="copy"><h1>${escapeHtmlText(sl.title)}</h1><div class="body">${renderSlideMarkdownHtml(sl.body)}</div></div>
    ${visualTag}
  </div>
  ${notesTag}
</section>`
    })
    .join('\n')
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<title>${escapeHtmlText(a.title)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:#12131a;color:#18181f;font-family:system-ui,-apple-system,sans-serif}
main{flex:1;display:grid;place-items:center;padding:24px}
.slide{width:min(1040px,100%);min-height:min(600px,78vh);background:#fff;border-radius:16px;padding:40px 48px;display:flex;flex-direction:column;justify-content:space-between;box-shadow:0 24px 64px rgba(0,0,0,.35)}
.slide[hidden]{display:none}
.meta{display:flex;justify-content:space-between;font-size:12px;color:#686675;margin-bottom:20px}
.content{flex:1;display:flex;gap:32px;align-items:center}
.copy{flex:1;min-width:0}
h1{margin:0 0 18px;font-size:clamp(26px,3.2vw,42px);line-height:1.2;letter-spacing:-0.03em}
.body{font-size:17px;line-height:1.65;color:#2b2a36}
.body ul,.body ol{padding-left:22px}
.body code{background:#f1f0f6;padding:2px 6px;border-radius:4px;font-size:.9em}
.visual{flex:1;max-width:46%;display:flex;justify-content:center}
.visual img{max-width:100%;max-height:380px;border-radius:10px;object-fit:contain}
.notes{margin-top:20px;padding-top:12px;border-top:1px solid #e6e5ee;font-size:13px;color:#5a586a}
.notes p{margin:4px 0 0;white-space:pre-wrap}
nav{display:flex;align-items:center;justify-content:center;gap:12px;padding:12px 16px;background:#1a1b24;color:#e5e4ee}
nav button{border:1px solid #353749;background:#262837;color:#fff;padding:8px 16px;border-radius:8px;font-weight:600;cursor:pointer}
nav button:disabled{opacity:.4;cursor:not-allowed}
@media print{body{background:#fff}nav{display:none}.slide{display:flex!important;box-shadow:none;page-break-after:always;border:1px solid #ddd}}
</style>
</head>
<body>
<main>${sections}</main>
<nav aria-label="슬라이드 이동">
  <button type="button" id="prev">이전</button>
  <span id="pos">1 / ${slides.length}</span>
  <button type="button" id="next">다음</button>
</nav>
<script>
(function(){
  var slides=Array.prototype.slice.call(document.querySelectorAll('[data-slide]'));
  var pos=document.getElementById('pos'),prev=document.getElementById('prev'),next=document.getElementById('next');
  var idx=0;
  function show(n){
    idx=Math.max(0,Math.min(slides.length-1,n));
    for(var i=0;i<slides.length;i++)slides[i].hidden=i!==idx;
    if(pos)pos.textContent=(idx+1)+' / '+slides.length;
    if(prev)prev.disabled=idx===0;
    if(next)next.disabled=idx===slides.length-1;
  }
  if(prev)prev.addEventListener('click',function(){show(idx-1);});
  if(next)next.addEventListener('click',function(){show(idx+1);});
  document.addEventListener('keydown',function(e){
    if(e.key==='ArrowRight'||e.key==='PageDown')show(idx+1);
    else if(e.key==='ArrowLeft'||e.key==='PageUp')show(idx-1);
    else if(e.key==='Home')show(0);
    else if(e.key==='End')show(slides.length-1);
  });
  show(0);
})();
</script>
</body>
</html>`
}

function decodeRasterDataUrl(src: string): { ext: string; bytes: Uint8Array } | null {
  if (!isSafeRasterDataImage(src)) return null
  const match = /^data:image\/(png|jpeg|webp|gif);base64,([\s\S]+)$/i.exec(src.trim())
  if (!match) return null
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase()
  const raw = atob(match[2].replace(/\s+/g, ''))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return { ext, bytes }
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
  async function downloadMediaZip() {
    const { zipSync, strToU8 } = await import('fflate')
    const entries: Record<string, Uint8Array> = {}
    const manifest: { file: string; alt: string; prompt?: string }[] = []
    let count = 0
    for (const item of a.media ?? []) {
      const decoded = decodeRasterDataUrl(item.src)
      if (!decoded) continue
      count++
      const file = `image-${String(count).padStart(2, '0')}.${decoded.ext}`
      entries[file] = decoded.bytes
      manifest.push({ file, alt: item.alt, prompt: item.prompt })
    }
    if (!count) throw new Error('내보낼 수 있는 이미지 파일이 없습니다.')
    entries['manifest.json'] = strToU8(JSON.stringify({ title: a.title, images: manifest }, null, 2))
    saveFile(a.title + '-images.zip', zipSync(entries), 'application/zip')
  }
  const hasSafeMedia = (a.media ?? []).some((m) => isSafeRasterDataImage(m.src))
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
        ...(a.table
          ? [
              {
                label: 'CSV 표 (.csv)',
                icon: <Download size={16} />,
                run: () => saveFile(a.title + '.csv', tableToCsv(a.table!), 'text/csv;charset=utf-8'),
              },
            ]
          : []),
        ...(a.slides?.length
          ? [
              {
                label: '오프라인 프레젠테이션 (.html)',
                icon: <Download size={16} />,
                run: () =>
                  saveFile(a.title + '-slides.html', buildOfflineSlidesHtml(a), 'text/html;charset=utf-8'),
              },
            ]
          : []),
        ...(hasSafeMedia
          ? [
              {
                label: '이미지 묶음 (.zip)',
                icon: <ArrowDownToLine size={16} />,
                run: () => app.safe(downloadMediaZip),
              },
            ]
          : []),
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
  const [mode, setMode] = useState<'edit' | 'split' | 'preview'>('edit')
  const [saving, pending] = useState(false)
  const [error, warn] = useState('')
  const changed = title !== a.title || summary !== a.summary || body !== a.markdown
  useLeaveWarning(changed)
  const app = useApp()
  const sentencePins = useMemo(
    () => (app.project?.state.pins ?? []).filter((p) => p.label === '문장').map((p) => p.value),
    [app.project?.state.pins],
  )

  function submitSave() {
    if (saving || !title.trim()) return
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
  }

  async function requestClose() {
    if (saving) return
    if (
      !changed ||
      (await askConfirm({
        title: '문서 편집 닫기',
        message: '수정 중인 문서를 저장하지 않고 닫을까요?',
        confirmLabel: '저장하지 않고 닫기',
        danger: true,
      }))
    ) {
      close()
    }
  }

  return (
    <Modal
      title="문서 편집"
      close={() => void requestClose()}
      wide
      contentClassName={mode === 'split' ? 'w-[min(1040px,95vw)]' : undefined}
    >
      <form
        className="flex flex-col gap-4"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            submitSave()
          }
        }}
        onSubmit={(e) => {
          e.preventDefault()
          submitSave()
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={ui.segTrack} role="group" aria-label="편집 보기 방식">
            <button
              type="button"
              className={ui.segItem}
              aria-pressed={mode === 'edit'}
              onClick={() => setMode('edit')}
            >
              <Pencil size={14} />
              편집
            </button>
            <button
              type="button"
              className={ui.segItem}
              aria-pressed={mode === 'split'}
              onClick={() => setMode('split')}
            >
              <Columns2 size={14} />
              분할 미리보기
            </button>
            <button
              type="button"
              className={ui.segItem}
              aria-pressed={mode === 'preview'}
              onClick={() => setMode('preview')}
            >
              <Eye size={14} />
              미리보기
            </button>
          </div>
          <span className="hidden sm:inline-flex items-center gap-1 text-xs text-muted">
            저장 단축키
            <kbd className="rounded-xs border border-line bg-soft px-1.5 py-0.5 font-mono text-[11px] text-body">
              Ctrl/⌘+S
            </kbd>
          </span>
        </div>
        {mode !== 'preview' && (
          <>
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
          </>
        )}
        {mode === 'edit' ? (
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
            본문 · Markdown
            <textarea
              className={ui.input + ' font-normal font-mono text-[13px] resize-y'}
              rows={12}
              maxLength={300000}
              value={body}
              onChange={(e) => b(e.target.value)}
            />
          </label>
        ) : mode === 'split' ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
              본문 · Markdown
              <textarea
                className={ui.input + ' font-normal font-mono text-[13px] resize-y min-h-[300px]'}
                rows={14}
                maxLength={300000}
                value={body}
                onChange={(e) => b(e.target.value)}
              />
            </label>
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold text-ink">실시간 미리보기</span>
              <div className="paper !m-0 !w-full max-w-none min-h-[300px] max-h-[380px] overflow-auto rounded-md border border-line bg-soft/60 !p-4 [scrollbar-width:thin]">
                <h1 className="!text-xl">{title || '제목 없음'}</h1>
                {summary && <p className="lede !my-2 !text-[13px]">{summary}</p>}
                <Prose text={body} pins={sentencePins} />
              </div>
            </div>
          </div>
        ) : (
          <div className="paper !m-0 !w-full max-w-none min-h-[320px] max-h-[55dvh] overflow-auto rounded-md border border-line bg-soft/60 !p-5 [scrollbar-width:thin]">
            <h1>{title || '제목 없음'}</h1>
            {summary && <p className="lede">{summary}</p>}
            <Prose text={body} pins={sentencePins} />
          </div>
        )}
        {error && (
          <p role="alert" className={ui.noticeError}>
            {error}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] text-muted">원래 버전도 남습니다.</span>
          <button type="submit" className={btn('primary', 'md')} disabled={saving || !title.trim()}>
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
  const sentencePins = useMemo(
    () => state.pins.filter((p) => p.label === '문장').map((p) => p.value),
    [state.pins],
  )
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
        <Prose text={a.markdown} pins={sentencePins} />
        {a.sources.length > 0 && (
          <div className="border-t border-line mt-8 pt-1">
            <h3>참고한 자료</h3>
            {a.sources.map((s, i) => (
              <div key={i} className="my-2">
                {isSafeHttpsUrl(s.url) ? (
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1"
                  >
                    {s.title} <ExternalLink size={12} className="inline-block" />
                  </a>
                ) : (
                  <span className="inline-flex items-center gap-1 text-muted">{s.title}</span>
                )}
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

type CodeToken = { kind: 'plain' | 'comment' | 'string' | 'keyword' | 'number'; text: string }

const CODE_KEYWORDS = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'def',
  'default',
  'delete',
  'do',
  'elif',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'fn',
  'for',
  'from',
  'func',
  'function',
  'if',
  'impl',
  'import',
  'in',
  'interface',
  'let',
  'match',
  'new',
  'nil',
  'none',
  'null',
  'of',
  'package',
  'private',
  'pub',
  'public',
  'raise',
  'readonly',
  'return',
  'select',
  'static',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'where',
  'while',
  'with',
  'yield',
  'SELECT',
  'FROM',
  'WHERE',
  'INSERT',
  'INTO',
  'UPDATE',
  'DELETE',
  'CREATE',
  'TABLE',
  'JOIN',
  'ORDER',
  'GROUP',
  'BY',
  'AND',
  'OR',
  'NOT',
  'AS',
  'LIMIT',
])

const HASH_COMMENT_LANGS = new Set([
  'py',
  'python',
  'sh',
  'bash',
  'zsh',
  'shell',
  'yaml',
  'yml',
  'toml',
  'rb',
  'ruby',
  'r',
])

function tokenizeCode(code: string, lang?: string): CodeToken[] {
  const hashComments = !!lang && HASH_COMMENT_LANGS.has(lang.toLowerCase())
  const pattern = hashComments
    ? /(\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_]\w*\b)/g
    : /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|<!--[\s\S]*?-->|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_]\w*\b)/g

  const tokens: CodeToken[] = []
  let last = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(code)) !== null) {
    if (match.index > last) tokens.push({ kind: 'plain', text: code.slice(last, match.index) })
    const value = match[0]
    let kind: CodeToken['kind'] = 'plain'
    if (
      value.startsWith('//') ||
      value.startsWith('/*') ||
      value.startsWith('<!--') ||
      (hashComments && value.startsWith('#'))
    ) {
      kind = 'comment'
    } else if (value.startsWith('"') || value.startsWith("'") || value.startsWith('`')) {
      kind = 'string'
    } else if (/^(?:0x|\d)/.test(value)) {
      kind = 'number'
    } else if (CODE_KEYWORDS.has(value)) {
      kind = 'keyword'
    }
    tokens.push({ kind, text: value })
    last = match.index + value.length
  }
  if (last < code.length) tokens.push({ kind: 'plain', text: code.slice(last) })
  return tokens
}

function tokenClass(kind: CodeToken['kind']): string | undefined {
  if (kind === 'comment') return 'text-muted italic'
  if (kind === 'string') return 'text-good'
  if (kind === 'keyword') return 'text-link font-semibold'
  if (kind === 'number') return 'text-caution'
  return undefined
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children)
  return ''
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const child = Children.toArray(children).find((c) => isValidElement(c)) as
    ReactElement<{ className?: string; children?: ReactNode }> | undefined
  const className = child?.props.className ?? ''
  const langMatch = /language-([\w-]+)/.exec(className)
  const lang = langMatch?.[1]
  const raw = extractText(child ? child.props.children : children).replace(/\n$/, '')
  const tokens = useMemo(() => (raw.length <= 40000 ? tokenizeCode(raw, lang) : null), [raw, lang])

  function copyCode() {
    void navigator.clipboard
      .writeText(raw)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(() => {})
  }

  return (
    <div className="my-3 overflow-hidden rounded-[10px] border border-line bg-soft">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-panel/70 px-3 py-1.5 text-[11px] font-medium text-muted">
        <span className="font-mono uppercase tracking-wide">{lang || 'code'}</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-[11px] font-semibold text-body transition-colors hover:bg-surface-hover hover:text-ink"
          onClick={copyCode}
        >
          {copied ? <Check size={12} className="text-good" /> : <Copy size={12} />}
          {copied ? '복사됨' : '복사'}
        </button>
      </div>
      <pre className="!m-0 !border-0 !rounded-none !bg-transparent overflow-x-auto !px-3.5 !py-3 font-mono text-xs leading-relaxed">
        <code>
          {tokens
            ? tokens.map((tok, i) => {
                const cls = tokenClass(tok.kind)
                return cls ? (
                  <span key={i} className={cls}>
                    {tok.text}
                  </span>
                ) : (
                  tok.text
                )
              })
            : raw}
        </code>
      </pre>
    </div>
  )
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildHighlightRegex(pins: string[]): RegExp | null {
  const unique = Array.from(new Set(pins.map((p) => p.trim()).filter((p) => p.length >= 2))).sort(
    (a, b) => b.length - a.length,
  )
  if (!unique.length) return null
  const pattern = unique.map((p) => escapeRegExp(p).replace(/\s+/g, '\\s+')).join('|')
  try {
    return new RegExp(`(${pattern})`, 'g')
  } catch {
    return null
  }
}

function highlightNode(node: ReactNode, regex: RegExp | null, keyPrefix = 'hl'): ReactNode {
  if (!regex || node === null || node === undefined || typeof node === 'boolean') return node
  if (typeof node === 'string') {
    if (!regex.test(node)) return node
    regex.lastIndex = 0
    const parts: ReactNode[] = []
    let last = 0
    let match: RegExpExecArray | null
    let idx = 0
    while ((match = regex.exec(node)) !== null) {
      if (match.index > last) parts.push(node.slice(last, match.index))
      parts.push(
        <mark key={`${keyPrefix}-${idx++}`} className="bg-accent-soft text-ink rounded-xs px-0.5">
          {match[0]}
        </mark>,
      )
      last = match.index + match[0].length
      if (!match[0].length) break
    }
    if (last < node.length) parts.push(node.slice(last))
    return parts.length ? parts : node
  }
  if (Array.isArray(node)) {
    return node.map((child, i) => highlightNode(child, regex, `${keyPrefix}-${i}`))
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    if (
      typeof node.type === 'string' &&
      (node.type === 'code' || node.type === 'pre' || node.type === 'mark')
    ) {
      return node
    }
    if (node.props.children === undefined) return node
    return cloneElement(node, undefined, highlightNode(node.props.children, regex, keyPrefix))
  }
  return node
}

export function Prose({ text, pins }: { text: string; pins?: string[] }) {
  const app = useApp() as ReturnType<typeof useApp> | null
  const resolvedPins = useMemo(() => {
    if (pins !== undefined) return pins
    return (app?.project?.state.pins ?? []).filter((p) => p.label === '문장').map((p) => p.value)
  }, [pins, app?.project?.state.pins])
  const regex = useMemo(() => buildHighlightRegex(resolvedPins), [resolvedPins])

  return (
    <ReactMarkdown
      remarkPlugins={[gfm]}
      skipHtml
      components={{
        a: ({ href, children }) =>
          href?.startsWith('https://') ? (
            <a href={href} rel="noopener noreferrer" target="_blank">
              {highlightNode(children, regex, 'a')}
            </a>
          ) : (
            <span>{highlightNode(children, regex, 'span')}</span>
          ),
        img: ({ alt }) => <span>{alt}</span>,
        pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
        p: ({ children }) => <p>{highlightNode(children, regex, 'p')}</p>,
        li: ({ children }) => <li>{highlightNode(children, regex, 'li')}</li>,
        blockquote: ({ children }) => <blockquote>{highlightNode(children, regex, 'bq')}</blockquote>,
        td: ({ children }) => <td>{highlightNode(children, regex, 'td')}</td>,
        th: ({ children }) => <th>{highlightNode(children, regex, 'th')}</th>,
        h1: ({ children }) => <h1>{highlightNode(children, regex, 'h1')}</h1>,
        h2: ({ children }) => <h2>{highlightNode(children, regex, 'h2')}</h2>,
        h3: ({ children }) => <h3>{highlightNode(children, regex, 'h3')}</h3>,
        h4: ({ children }) => <h4>{highlightNode(children, regex, 'h4')}</h4>,
      }}
    >
      {text}
    </ReactMarkdown>
  )
}
