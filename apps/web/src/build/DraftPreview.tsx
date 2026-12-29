import { useEffect, useState } from 'react'
import { Maximize2, Monitor, RefreshCw, Smartphone, Tablet } from 'lucide-react'
import type { BuildProps } from '../buildProps.ts'
import { PreviewFrame } from '../Preview.tsx'
import { classNames } from '../common.tsx'

// A detached document only resolves assets explicitly present in this candidate.
// The same opaque sandbox is used for previews, before and after a build.
function prepare(files: Record<string, string>) {
  const html = files['index.html']
  if (!html?.trim()) return { html: '', missing: false }
  const documentCopy = document.implementation.createHTMLDocument('')
  documentCopy.documentElement.innerHTML = html
  let missing = false
  let size = html.length
  for (const el of documentCopy.querySelectorAll('script[src],link[rel="stylesheet"][href],img[src]')) {
    const attr = el.tagName === 'LINK' ? 'href' : 'src'
    const url = el.getAttribute(attr) ?? ''
    if (url.startsWith('data:')) continue
    const file = url.replace(/^(?:\.\/|\/)/, '').split(/[?#]/)[0]
    const mime =
      el.tagName === 'SCRIPT'
        ? 'text/javascript'
        : el.tagName === 'LINK'
          ? 'text/css'
          : file.endsWith('.svg')
            ? 'image/svg+xml'
            : null
    if (mime && Object.hasOwn(files, file) && size + files[file].length <= 2_000_000) {
      size += files[file].length
      el.setAttribute(
        attr,
        'data:' + mime + ';charset=utf-8,' + encodeURIComponent(files[file].toWellFormed()),
      )
    } else {
      el.removeAttribute(attr)
      missing = true
    }
  }
  return { html: '<!doctype html>\n' + documentCopy.documentElement.outerHTML, missing }
}

const viewports = [
  [0, Maximize2, '맞춤', '맞춤'],
  [1440, Monitor, '데스크톱', '데스크톱 1440'],
  [768, Tablet, '태블릿', '태블릿 768'],
  [390, Smartphone, '모바일', '모바일 390'],
] as const

const toolBtn = (active: boolean) =>
  classNames(
    'inline-flex items-center justify-center gap-1 min-h-7 min-w-7 rounded-xs border border-transparent px-1.5 text-xs font-medium transition-colors shrink-0',
    active ? 'bg-accent-soft text-link' : 'text-muted hover:bg-surface-hover hover:text-ink',
  )

export default function DraftPreview({
  files,
}: {
  files: BuildProps['artifact']['files']
  preview?: BuildProps['preview']
}) {
  const [output, update] = useState(() => prepare(files))
  const [width, setWidth] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const timer = window.setTimeout(() => update(prepare(files)), 380)
    return () => window.clearTimeout(timer)
  }, [files])

  function reload() {
    update(prepare(files))
    setReloadKey((k) => k + 1)
  }

  return (
    <section
      className="@container flex flex-col min-w-0 min-h-0 flex-[0.84] border-l border-line @max-[820px]:border-l-0 @max-[820px]:border-t"
      aria-label="편집 중인 화면"
    >
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 min-h-[40px] bg-soft border-b border-line text-xs text-muted min-w-0">
        <span className="truncate min-w-0">실시간 미리보기{output.missing && ' · 일부 리소스 제외'}</span>
        <div className="flex items-center gap-0.5 shrink-0" role="group" aria-label="미리보기 화면 크기">
          {viewports.map(([n, Icon, shortLabel, label]) => (
            <button
              key={n}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={width === n}
              className={toolBtn(width === n)}
              onClick={() => setWidth(n)}
            >
              <Icon size={14} />
              <span className="hidden @min-[420px]:inline">{shortLabel}</span>
            </button>
          ))}
          <button
            type="button"
            aria-label="미리보기 새로고침"
            title="미리보기 새로고침"
            className={toolBtn(false)}
            onClick={reload}
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>
      {output.html ? (
        <PreviewFrame key={reloadKey} html={output.html} width={width} />
      ) : (
        <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted text-[13px]">
          index.html에 내용을 입력해 주세요.
        </div>
      )}
    </section>
  )
}
