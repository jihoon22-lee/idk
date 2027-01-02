import { useState, useRef, useEffect } from 'react'
import {
  ArrowRight,
  FileText,
  CodeXml,
  Images,
  Network,
  Presentation,
  Table2,
  Terminal,
  Plus,
  FolderOpen,
  Trash2,
  Paperclip,
  Monitor,
} from 'lucide-react'
import { empty, now, uid } from '@idk/engine'
import { normalizeIdkClip } from '@idk/engine/ballot'
import {
  idkClipV1Schema,
  type Artifact,
  type Chart,
  type Format,
  type SlideItem,
  type Workspace,
} from '@idk/contracts'
import { Modal, IconButton, failText, useLeaveWarning, classNames } from './common.tsx'
import { askConfirm } from './ConfirmDialog.tsx'
import { useApp } from './state.tsx'

const modes = [
  ['text', '글·기획', FileText],
  ['html', 'HTML', CodeXml],
  ['image', '이미지', Images],
  ['diagram', '다이어그램', Network],
  ['slide', '슬라이드', Presentation],
  ['table', '표', Table2],
  ['code', '코드', Terminal],
] as const
type Mode = (typeof modes)[number][0]
type Field = { id: string; name: string; value: string; filename?: string }
const letter = (i: number) => String.fromCharCode(65 + i)
const fresh = (): Field => ({ id: uid(), name: '', value: '' })

function parseDelimitedTable(raw: string): Chart | undefined {
  const text = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!text) return undefined
  const firstLine = text.split('\n')[0] ?? ''
  const delim = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ','
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cell += ch
      }
    } else if (ch === '"' && !cell) {
      inQuotes = true
    } else if (ch === delim) {
      row.push(cell.trim().slice(0, 1000))
      cell = ''
    } else if (ch === '\n') {
      row.push(cell.trim().slice(0, 1000))
      if (row.some(Boolean)) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  row.push(cell.trim().slice(0, 1000))
  if (row.some(Boolean)) rows.push(row)
  if (rows.length < 2) return undefined
  const colCount = Math.min(24, Math.max(2, Math.max(...rows.map((r) => r.length))))
  const pad = (r: string[]) => Array.from({ length: colCount }, (_, idx) => r[idx] ?? '')
  const columns = pad(rows[0]).map((c, idx) => c || `열 ${idx + 1}`)
  const body = rows.slice(1, 1001).map(pad)
  return body.length ? { columns, rows: body } : undefined
}

function parseDirectSlides(raw: string): SlideItem[] {
  const chunks = raw
    .split(/^\s*---+\s*$/m)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .slice(0, 60)
  return chunks.map((chunk, i) => {
    const lines = chunk.split(/\r?\n/)
    const firstNonEmptyIdx = lines.findIndex((line) => line.trim().length > 0)
    const firstLine = firstNonEmptyIdx >= 0 ? lines[firstNonEmptyIdx].trim() : ''
    const headingMatch = /^#{1,3}\s+(.+)$/.exec(firstLine)
    let title = `슬라이드 ${i + 1}`
    let body = chunk
    if (headingMatch) {
      title = headingMatch[1].trim().slice(0, 300)
      body = lines
        .slice(firstNonEmptyIdx + 1)
        .join('\n')
        .trim()
    } else if (firstLine) {
      title = firstLine.slice(0, 80)
      const rest = lines
        .slice(firstNonEmptyIdx + 1)
        .join('\n')
        .trim()
      body = rest || firstLine
    }
    return {
      id: `s${i + 1}`,
      title,
      body: body.slice(0, 20_000),
      layout: i === 0 ? 'cover' : 'content',
    }
  })
}

function workspace(mode: Mode, title: string, fields: Field[]): Workspace {
  const id = uid()
  const candidates = fields.map(({ name, value, filename }, i) => {
    const heading = name.trim() || '시안 ' + letter(i)
    const content: Artifact = { title: heading, summary: '', markdown: '', files: {}, parts: [], sources: [] }
    if (mode === 'text') content.markdown = value
    if (mode === 'html') content.files['index.html'] = value
    if (mode === 'image') {
      content.media = [{ src: value, alt: heading }]
      content.summary = heading
    }
    if (mode === 'diagram') {
      const trimmed = value.trim()
      content.diagram = {
        kind: /^\s*<svg\b/i.test(trimmed) ? 'svg' : 'mermaid',
        code: trimmed,
      }
    }
    if (mode === 'slide') {
      const slides = parseDirectSlides(value)
      content.slides = slides
      content.markdown = value
      content.summary = `슬라이드 ${slides.length}장`
    }
    if (mode === 'table') {
      const parsed = parseDelimitedTable(value)
      if (!parsed) throw new Error('표 비교에는 헤더 포함 2행·2열 이상의 CSV/TSV 데이터가 필요합니다.')
      content.table = parsed
      content.summary = `${parsed.columns.length}열 · ${parsed.rows.length}행`
    }
    if (mode === 'code') {
      const safeName = (filename || `${heading.replace(/[^a-zA-Z0-9._-]/g, '_') || 'snippet'}.ts`).slice(
        0,
        120,
      )
      content.files[safeName] = value
      content.summary = safeName
    }
    return { id: uid(), angle: heading, content }
  })
  const format: Format =
    mode === 'text'
      ? 'document'
      : mode === 'image'
        ? 'image'
        : mode === 'diagram'
          ? 'diagram'
          : mode === 'slide'
            ? 'slide'
            : mode === 'table'
              ? 'data'
              : mode === 'code'
                ? 'code'
                : 'prototype'
  return {
    ...empty(),
    active: id,
    rounds: [
      {
        id,
        createdAt: now(),
        format,
        goal: title,
        action: 'new',
        strategy: 'varied',
        change: '',
        pins: [],
        excluded: [],
        decisions: [],
        context: [],
        parents: [],
        blind: false,
        uploads: [],
        urls: [],
        search: false,
        candidates,
      },
    ],
  }
}

// Decode only locally, re-encode a single still and omit file metadata.
async function imageDraft(file: File) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10 * 1024 * 1024)
    throw new Error('10MB 이하 PNG, JPG, WebP 이미지를 골라 주세요.')
  const img = await createImageBitmap(file)
  try {
    if (!img.width || !img.height || img.width * img.height > 45_000_000)
      throw new Error('이미지가 너무 큽니다. 크기를 줄여 주세요.')
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 3000 / Math.max(img.width, img.height))
    for (const step of [1, 0.85, 0.65, 0.5, 0.35]) {
      canvas.width = Math.max(1, Math.floor(img.width * scale * step))
      canvas.height = Math.max(1, Math.floor(img.height * scale * step))
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      const encoded = canvas.toDataURL('image/webp', 0.93)
      if (/^data:image\/(png|webp);base64,/.test(encoded) && encoded.length < 840_000) return encoded
    }
    throw new Error('시안으로 변환할 수 없습니다. 이미지 크기를 줄이세요.')
  } finally {
    img.close()
  }
}

const limits: Record<Mode, number> = {
  text: 300000,
  html: 1_500_000,
  image: 840000,
  diagram: 200_000,
  slide: 300_000,
  table: 300_000,
  code: 1_500_000,
}
const options: Record<Mode, { accept: string; detail: string }> = {
  text: {
    accept: '.md,.txt,.markdown,text/plain,text/markdown',
    detail: '텍스트나 Markdown을 붙여 넣거나 파일을 선택하세요.',
  },
  html: {
    accept: '.html,.htm,text/html',
    detail: '단일 HTML을 격리해 실행합니다. 외부 CSS, 스크립트, 이미지는 불러오지 않습니다.',
  },
  image: {
    accept: 'image/png,image/jpeg,image/webp',
    detail: '10MB 이하 PNG, JPG, WebP를 탭 안에서 압축합니다. 확대·와이프 비교를 바로 사용할 수 있습니다.',
  },
  diagram: {
    accept: '.mmd,.mermaid,.svg,image/svg+xml,text/plain',
    detail: 'Mermaid 코드나 SVG 마크업을 붙여 넣거나 파일을 선택하세요.',
  },
  slide: {
    accept: '.md,.txt,.markdown,text/plain,text/markdown',
    detail: '--- 구분선으로 슬라이드를 나눠 작성하거나 Markdown 파일을 선택하세요.',
  },
  table: {
    accept: '.csv,.tsv,text/csv,text/tab-separated-values,text/plain',
    detail: '첫 줄이 헤더인 CSV 또는 TSV 표 데이터를 붙여 넣거나 파일을 선택하세요.',
  },
  code: {
    accept: '.ts,.tsx,.js,.jsx,.py,.go,.rs,.css,.json,.sql,.yaml,.yml,.sh,.java,.c,.cpp,text/plain',
    detail: '소스 코드를 붙여 넣거나 파일을 선택해 나란히 비교·조합하세요.',
  },
}

const CODE_FILE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|css|scss|json|sql|ya?ml|sh|java|c|cpp|h|rb|php)$/i

function kind(file: File, activeMode?: Mode): Mode | undefined {
  if (/^image\/(png|jpeg|webp)$/.test(file.type)) return 'image'
  if (/\.(mmd|mermaid|svg)$/i.test(file.name) || file.type === 'image/svg+xml') return 'diagram'
  if (/\.(csv|tsv)$/i.test(file.name) || /^text\/(?:csv|tab-separated-values)$/.test(file.type))
    return 'table'
  if (/\.html?$/i.test(file.name) || file.type === 'text/html') return 'html'
  if (CODE_FILE_RE.test(file.name)) return 'code'
  if (/\.(md|markdown|txt)$/i.test(file.name) || /^text\/(plain|markdown)$/.test(file.type)) {
    if (
      activeMode === 'slide' ||
      activeMode === 'diagram' ||
      activeMode === 'table' ||
      activeMode === 'code'
    ) {
      return activeMode
    }
    return 'text'
  }
  return undefined
}

async function read(mode: Mode, file: File) {
  if (mode === 'image') return imageDraft(file)
  if (file.size > limits[mode] * 4) throw new Error('파일이 너무 큽니다.')
  const value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  if (value.includes('\0') || !value.trim() || value.length > limits[mode])
    throw new Error('파일 내용이나 크기를 확인하세요.')
  return value
}

export default function Direct() {
  const app = useApp()
  const [mode, change] = useState<Mode>('text')
  const [title, name] = useState('')
  const [groups, write] = useState<Record<Mode, Field[]>>(() => ({
    text: [fresh(), fresh()],
    html: [fresh(), fresh()],
    image: [fresh(), fresh()],
    diagram: [fresh(), fresh()],
    slide: [fresh(), fresh()],
    table: [fresh(), fresh()],
    code: [fresh(), fresh()],
  }))
  const fields = groups[mode]
  const [busy, wait] = useState(false)
  const [dragging, drag] = useState(false)
  const [error, warning] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const target = useRef<number | undefined>(undefined)

  function patch(next: Field[], section = mode) {
    warning('')
    write((all) => ({ ...all, [section]: next }))
  }
  function item(i: number, delta: Partial<Field>) {
    patch(fields.map((v, k) => (k === i ? { ...v, ...delta } : v)))
  }
  function browse(index?: number) {
    target.current = index
    const input = picker.current!
    input.multiple = index === undefined
    input.click()
  }
  async function files(list: File[], source: 'picker' | 'paste' | 'drop') {
    if (!list.length || busy) return
    // Support harmonized cross-project .idk.clip.json (ici -> idk) straight into Direct Compare
    if (list.length === 1 && /\.idk\.clip\.json$/i.test(list[0]!.name)) {
      wait(true)
      try {
        const raw = JSON.parse(await list[0]!.text())
        const parsed = idkClipV1Schema.safeParse(raw)
        if (!parsed.success) {
          warning('지원하지 않는 .idk.clip.json 형식입니다.')
          return
        }
        const clip = normalizeIdkClip(parsed.data)
        name(clip.title)
        const nextFields: Field[] = clip.items.map((item) => ({
          id: uid(),
          name: item.label,
          value: item.dataUrl,
        }))
        while (nextFields.length < 2) nextFields.push(fresh())
        patch(nextFields, 'image')
        change('image')
        app.notify(
          clip.goal
            ? `ici 클립을 불러왔습니다: ${clip.goal.slice(0, 80)}`
            : `ici 클립(${clip.items.length}개 이미지)을 불러왔습니다.`,
        )
      } catch (e) {
        warning(failText(e))
      } finally {
        wait(false)
      }
      return
    }
    const section = source === 'picker' ? mode : kind(list[0], mode)
    if (!section || list.some((file) => kind(file, section) !== section))
      return warning(
        '글, HTML, 이미지, 다이어그램, 슬라이드, 표, 코드 중 같은 종류의 시안을 한 번에 가져오세요.',
      )
    const next = [...groups[section]]
    // A deliberate file picker on a specific card is the only way to replace its draft.
    const index = source === 'picker' ? target.current : undefined
    if (list.length > (index !== undefined ? 1 : 6 - next.filter((f) => f.value.trim()).length))
      return warning('한 번에 비교할 수 있는 후보는 여섯 개입니다.')
    wait(true)
    try {
      for (const file of list) {
        const value = await read(section, file)
        const i = index ?? next.findIndex((f) => !f.value.trim())
        const ordinal = i < 0 ? next.length : i
        const old = next[ordinal] ?? fresh()
        next[ordinal] = {
          ...old,
          name:
            old.name ||
            (source === 'paste'
              ? '시안 ' + letter(ordinal)
              : file.name.replace(/\.[^.]+$/, '').slice(0, 100)),
          filename: source === 'paste' ? old.filename : file.name.replace(/[\\/\0]/g, '_').slice(0, 120),
          value,
        }
      }
      patch(next, section)
      change(section)
    } catch (e) {
      warning(
        e instanceof TypeError || e instanceof DOMException
          ? '읽을 수 없는 파일입니다. 형식과 UTF-8 인코딩을 확인하세요.'
          : failText(e),
      )
    } finally {
      wait(false)
    }
  }
  const handlersRef = useRef({ files, busy })
  handlersRef.current = { files, busy }
  // Intercept files only while this modal is mounted. Leave ordinary paste alone.
  useEffect(() => {
    function paste(event: ClipboardEvent) {
      if (!event.clipboardData?.files.length) return
      event.preventDefault()
      void handlersRef.current.files([...event.clipboardData.files], 'paste')
    }
    function over(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      const isBusy = handlersRef.current.busy
      event.dataTransfer.dropEffect = isBusy ? 'none' : 'copy'
      drag(!isBusy)
    }
    function leave(event: DragEvent) {
      if (!event.relatedTarget) drag(false)
    }
    function drop(event: DragEvent) {
      drag(false)
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      void handlersRef.current.files([...event.dataTransfer.files], 'drop')
    }
    document.addEventListener('paste', paste)
    document.addEventListener('dragover', over)
    document.addEventListener('dragleave', leave)
    document.addEventListener('drop', drop)
    return () => {
      document.removeEventListener('paste', paste)
      document.removeEventListener('dragover', over)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('drop', drop)
    }
  }, [])
  const dirty =
    !!title ||
    Object.values(groups)
      .flat()
      .some((v) => v.value || v.name)
  useLeaveWarning(dirty)
  function close() {
    if (!dirty) {
      app.show(undefined)
      return
    }
    void askConfirm({
      title: '초안 닫기',
      message: '입력한 초안을 지우고 닫을까요?',
      confirmLabel: '지우고 닫기',
      danger: true,
    }).then((ok) => {
      if (ok) app.show(undefined)
    })
  }
  const ready = fields.filter((f) => f.value.trim())
  async function start() {
    if (
      modes.some(([id]) => id !== mode && groups[id].some((f) => f.name || f.value)) &&
      !(await askConfirm({
        title: '현재 형식으로 비교',
        message: '다른 형식에 입력한 초안을 지우고 현재 형식으로 비교할까요?',
        confirmLabel: '비교 시작',
      }))
    )
      return
    const heading = title.trim() || '직접 비교 · ' + modes.find(([m]) => m === mode)![1]
    try {
      app.openLocal(heading, workspace(mode, heading, ready))
    } catch (e) {
      warning(failText(e))
    }
  }
  return (
    <Modal
      title="직접 비교"
      description={
        dragging
          ? '여기에 놓으면 빈 시안부터 채웁니다.'
          : '파일을 끌어오거나 스크린샷을 붙여 넣어 보세요. 로그인 없이 이 탭에서 2~6개를 비교합니다.'
      }
      close={close}
      wide
      contentClassName={classNames(
        'w-[min(820px,94vw)]',
        dragging && 'outline-3 outline-dashed -outline-offset-[6px] outline-accent',
      )}
      descriptionClassName={classNames(
        '[@media(max-height:500px)]:hidden',
        dragging && 'font-bold text-accent',
      )}
      bodyClassName="pb-4"
      footer={
        <div className="flex-none px-4 pb-3.5 min-[661px]:px-6 min-[661px]:pb-5">
          {error && (
            <p className="py-1.5 text-sm font-medium text-error" role="alert">
              {error}
            </p>
          )}
          <div className="direct-footer flex flex-wrap items-center justify-between gap-2 border-t border-line bg-panel pt-2.5 min-[661px]:pt-3.5 [@media(max-height:500px)]:justify-end">
            <span className="flex min-w-[150px] flex-1 items-center gap-2 text-xs text-muted [word-break:keep-all] [@media(max-height:500px)]:hidden">
              <Monitor size={15} />
              지금은 이 탭에만 남습니다. 새로고침 전에 저장하거나 내보내세요.
            </span>
            <button
              type="button"
              className="primary max-[660px]:px-3 max-[660px]:text-sm"
              disabled={ready.length < 2 || busy}
              onClick={() => void start()}
            >
              {busy ? '읽는 중…' : '비교 시작'}
              <ArrowRight size={16} />
            </button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3.5" spellCheck={false}>
        <div className="direct-toolbar flex flex-wrap items-center justify-between gap-2">
          <div className="seg flex-wrap max-[660px]:flex-1">
            {modes.map(([id, label, I]) => (
              <button
                type="button"
                key={id}
                className="max-[660px]:gap-1 max-[660px]:px-2 max-[660px]:text-xs max-[480px]:[&>svg]:hidden"
                onClick={() => {
                  change(id)
                  warning('')
                }}
                disabled={busy}
                aria-pressed={mode === id}
              >
                <I size={15} />
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="secondary small max-[425px]:px-2 max-[425px]:text-xs max-[425px]:[&>svg]:hidden"
            disabled={busy}
            onClick={() => browse()}
          >
            <FolderOpen size={15} />
            파일 선택
          </button>
          <input
            type="file"
            aria-label="시안 파일 선택"
            ref={picker}
            accept={options[mode].accept}
            hidden
            onChange={(e) => {
              void files(Array.from(e.target.files ?? []), 'picker')
              e.target.value = ''
            }}
          />
        </div>
        <p className="sub -mt-1">{options[mode].detail}</p>
        <label className="field flex-none">
          비교할 주제
          <input
            autoComplete="off"
            value={title}
            onChange={(e) => name(e.target.value)}
            placeholder="예를 들어, 처음 방문한 사람에게 보낼 환영 메시지"
            maxLength={150}
          />
        </label>
        <div className="direct-grid grid grid-cols-1 gap-3 min-[661px]:grid-cols-2">
          {fields.map(({ id, value, name }, i) => (
            <div
              className="rounded-[15px] border border-edge bg-panel px-3 pt-1.5 pb-2 transition-colors focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/15 hover:border-edge-strong"
              key={id}
            >
              <div className="flex items-center gap-1.5 border-b border-line pt-0.5 pb-2">
                <b
                  className={classNames(
                    'grid h-6.5 w-6.5 flex-none place-items-center rounded-sm text-xs font-bold',
                    i % 2 === 0 ? 'bg-accent-soft text-link' : 'bg-good-bg text-good',
                  )}
                >
                  {letter(i)}
                </b>
                <input
                  type="text"
                  maxLength={100}
                  autoComplete="off"
                  aria-label={letter(i) + ' 이름'}
                  disabled={busy}
                  placeholder="시안 이름"
                  className="w-full min-w-0 border-0 bg-transparent p-1 text-base leading-normal font-semibold text-ink sm:text-sm"
                  value={name}
                  onChange={(e) => item(i, { name: e.target.value })}
                />
                {(mode !== 'image' || value) && (
                  <IconButton label={letter(i) + ' 파일 열기'} disabled={busy} onClick={() => browse(i)}>
                    <Paperclip size={14} />
                  </IconButton>
                )}
                {fields.length > 2 && (
                  <IconButton
                    label={letter(i) + ' 삭제'}
                    disabled={busy}
                    onClick={() => patch(fields.filter((f) => f.id !== id))}
                  >
                    <Trash2 size={15} />
                  </IconButton>
                )}
              </div>
              {mode === 'image' ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={letter(i) + ' 이미지 선택'}
                  className="mt-2.5 flex h-[166px] w-full items-center justify-center gap-1.5 rounded-sm bg-soft text-sm text-muted transition-colors hover:bg-surface-hover hover:text-ink"
                  onClick={() => browse(i)}
                >
                  {value ? (
                    <img className="h-full w-full object-contain" alt={letter(i) + ' 미리보기'} src={value} />
                  ) : (
                    <>
                      <Images size={20} />
                      이미지 선택
                    </>
                  )}
                </button>
              ) : (
                <textarea
                  className={classNames(
                    'block h-[105px] min-h-[84px] w-full min-w-0 resize-y border-0 bg-transparent px-1 pt-2.5 text-base leading-relaxed font-normal text-ink sm:text-sm min-[661px]:h-[166px] min-[661px]:min-h-[110px]',
                    (mode === 'html' || mode === 'diagram' || mode === 'code' || mode === 'table') &&
                      'font-mono sm:text-[13px]',
                  )}
                  disabled={busy}
                  aria-label={letter(i) + ' 내용'}
                  maxLength={limits[mode]}
                  placeholder={
                    mode === 'html'
                      ? '<!doctype html>…'
                      : mode === 'diagram'
                        ? 'flowchart TD\n  A[시작] --> B[비교]'
                        : mode === 'slide'
                          ? '# 첫 슬라이드\n요약\n\n---\n\n## 두 번째 슬라이드\n- 핵심 포인트'
                          : mode === 'table'
                            ? '항목,속도,비용\n시안 A,90,10\n시안 B,80,15'
                            : mode === 'code'
                              ? 'export function example() {\n  return true\n}'
                              : letter(i) + ' 시안을 입력하세요.'
                  }
                  value={value}
                  onChange={(e) => item(i, { value: e.target.value })}
                />
              )}
            </div>
          ))}
        </div>
        <div className="direct-toolbar flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            className="secondary small"
            disabled={busy || fields.length >= 6}
            onClick={() => patch([...fields, fresh()])}
          >
            <Plus size={16} />
            후보 추가
          </button>
          <span className="muted text-[13px] tabular-nums" role="status">
            {ready.length}개 준비됨
          </span>
        </div>
      </div>
    </Modal>
  )
}
