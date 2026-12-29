import { useState, useRef, useEffect } from 'react'
import {
  ArrowRight,
  FileText,
  CodeXml,
  Images,
  Network,
  Presentation,
  Plus,
  FolderOpen,
  Trash2,
  Paperclip,
  Monitor,
} from 'lucide-react'
import { empty, now, uid } from '@idk/engine'
import type { Artifact, Format, SlideItem, Workspace } from '@idk/contracts'
import { Modal, IconButton, failText, useLeaveWarning, classNames } from './common.tsx'
import { askConfirm } from './ConfirmDialog.tsx'
import { useApp } from './state.tsx'

const modes = [
  ['text', '글·기획', FileText],
  ['html', 'HTML', CodeXml],
  ['image', '이미지', Images],
  ['diagram', '다이어그램', Network],
  ['slide', '슬라이드', Presentation],
] as const
type Mode = (typeof modes)[number][0]
type Field = { id: string; name: string; value: string }
const letter = (i: number) => String.fromCharCode(65 + i)
const fresh = (): Field => ({ id: uid(), name: '', value: '' })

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
  const candidates = fields.map(({ name, value }, i) => {
    const heading = name.trim() || '시안 ' + letter(i)
    const content: Artifact = { title: heading, summary: '', markdown: '', files: {}, parts: [], sources: [] }
    if (mode === 'text') content.markdown = value
    if (mode === 'html') content.files['index.html'] = value
    if (mode === 'image')
      content.files['index.html'] =
        `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>시안</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#ffffff}img{display:block;width:100%;cursor:zoom-in}img:focus-visible{outline:2px solid #6947e9}img[aria-pressed=true]{width:auto;cursor:zoom-out}</style></head><body><img src="${value}" data-idk="screenshot" alt="이미지 시안, 누르면 크기 전환" role="button" tabindex="0" aria-pressed="false"><script>const el=document.querySelector('img');el.onclick=()=>el.setAttribute('aria-pressed',String(el.getAttribute('aria-pressed')!=='true'));el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();el.click()}}</script></body></html>`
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
    return { id: uid(), angle: heading, content }
  })
  const format: Format =
    mode === 'text' ? 'document' : mode === 'diagram' ? 'diagram' : mode === 'slide' ? 'slide' : 'prototype'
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
    detail: '10MB 이하 PNG, JPG, WebP를 탭 안에서 압축합니다. 시안을 누르면 크기가 바뀝니다.',
  },
  diagram: {
    accept: '.mmd,.mermaid,.svg,image/svg+xml,text/plain',
    detail: 'Mermaid 코드나 SVG 마크업을 붙여 넣거나 파일을 선택하세요.',
  },
  slide: {
    accept: '.md,.txt,.markdown,text/plain,text/markdown',
    detail: '--- 구분선으로 슬라이드를 나눠 작성하거나 Markdown 파일을 선택하세요.',
  },
}

function kind(file: File): Mode | undefined {
  if (/^image\/(png|jpeg|webp)$/.test(file.type)) return 'image'
  if (/\.(mmd|mermaid|svg)$/i.test(file.name) || file.type === 'image/svg+xml') return 'diagram'
  if (/\.html?$/i.test(file.name) || file.type === 'text/html') return 'html'
  if (/\.(md|markdown|txt)$/i.test(file.name) || /^text\/(plain|markdown)$/.test(file.type)) return 'text'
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
    const section = source === 'picker' ? mode : kind(list[0])
    if (!section || list.some((file) => kind(file) !== section))
      return warning('글, HTML, 이미지, 다이어그램, 슬라이드 중 같은 종류의 시안을 한 번에 가져오세요.')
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
                    (mode === 'html' || mode === 'diagram') && 'font-mono sm:text-[13px]',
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
