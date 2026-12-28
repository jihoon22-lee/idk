import { useEffect, useState } from 'react'
import type { BuildProps } from '../buildProps.ts'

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

export default function DraftPreview({
  files,
  preview,
}: {
  files: BuildProps['artifact']['files']
  preview: BuildProps['preview']
}) {
  const [output, update] = useState(() => prepare(files))
  useEffect(() => {
    const timer = window.setTimeout(() => update(prepare(files)), 380)
    return () => window.clearTimeout(timer)
  }, [files])
  return (
    <section
      className="flex flex-col min-w-0 min-h-0 flex-[0.84] border-l border-line @max-[820px]:border-l-0 @max-[820px]:border-t"
      aria-label="편집 중인 화면"
    >
      <div className="flex items-center px-3.5 py-1.5 min-h-[42px] @max-[820px]:min-h-8 @max-[820px]:py-1 text-xs bg-soft border-b border-line text-muted">
        편집 중인 HTML · 실행 전{output.missing && ' · 일부 리소스 제외'}
      </div>
      {output.html ? (
        preview(output.html)
      ) : (
        <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted text-[13px]">
          index.html에 내용을 입력해 주세요.
        </div>
      )}
    </section>
  )
}
