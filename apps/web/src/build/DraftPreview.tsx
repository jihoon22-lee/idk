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
    <section className="bld-preview draft-frame" aria-label="편집 중인 화면">
      <div className="draft-top">편집 중인 HTML · 실행 전{output.missing && ' · 일부 리소스 제외'}</div>
      {output.html ? (
        preview(output.html)
      ) : (
        <div className="bld-empty">index.html에 내용을 입력해 주세요.</div>
      )}
    </section>
  )
}
