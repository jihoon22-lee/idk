import { useMemo } from 'react'
import ReactMarkdown from 'react-markdown'
import gfm from 'remark-gfm'
import type { SlideItem, SlideLayout } from '@idk/contracts/lite'
import { classNames, clean } from '../common.tsx'
import { isSafeRasterDataImage, sanitizeSvgMarkup } from '../lib/sanitize.ts'

export const slideLayoutLabels: Record<SlideLayout, string> = {
  cover: '표지',
  content: '본문',
  'two-column': '2단 비교',
  quote: '인용 강조',
  metric: '핵심 지표',
  image: '이미지 중심',
}

export function resolveSafeSlideVisual(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (isSafeRasterDataImage(raw)) return trimmed
  if (trimmed.startsWith('<svg')) {
    const sanitized = sanitizeSvgMarkup(trimmed, { allowMermaidStyle: false }).trim()
    if (!sanitized.startsWith('<svg')) return undefined
    const openEnd = sanitized.indexOf('>')
    const withXmlns =
      openEnd !== -1 && /\bxmlns=/.test(sanitized.slice(0, openEnd + 1))
        ? sanitized
        : sanitized.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withXmlns)}`
  }
  return undefined
}

export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Lightweight, zero-dependency, XSS-safe Markdown-to-HTML converter for printed/exported slide decks.
 * All raw input is HTML-escaped first, then basic headings, lists, bold/italic/code, and blockquotes are formatted.
 */
export function renderSlideMarkdownHtml(markdown: string): string {
  const inline = (raw: string): string => {
    const escaped = escapeHtmlText(raw)
    return escaped
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
  }

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let listType: 'ul' | 'ol' | null = null

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`)
      listType = null
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      closeList()
      continue
    }
    const ulMatch = /^[-*•]\s+(.+)$/.exec(line)
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList()
        listType = 'ul'
        out.push('<ul>')
      }
      out.push(`<li>${inline(ulMatch[1])}</li>`)
      continue
    }
    const olMatch = /^\d+\.\s+(.+)$/.exec(line)
    if (olMatch) {
      if (listType !== 'ol') {
        closeList()
        listType = 'ol'
        out.push('<ol>')
      }
      out.push(`<li>${inline(olMatch[1])}</li>`)
      continue
    }
    closeList()
    const hMatch = /^(#{2,4})\s+(.+)$/.exec(line)
    if (hMatch) {
      const level = Math.min(4, Math.max(2, hMatch[1].length))
      out.push(`<h${level}>${inline(hMatch[2])}</h${level}>`)
      continue
    }
    if (line.startsWith('> ')) {
      out.push(`<blockquote>${inline(line.slice(2))}</blockquote>`)
      continue
    }
    if (/^---+$/.test(line)) {
      out.push('<hr />')
      continue
    }
    out.push(`<p>${inline(line)}</p>`)
  }
  closeList()
  return out.join('')
}

function SlideMarkdown({ text, compact = false }: { text: string; compact?: boolean }) {
  return (
    <div
      className={classNames(
        'text-body break-words [word-break:keep-all]',
        compact
          ? 'text-[clamp(10px,2.2cqw,13px)] leading-snug [&_p]:mb-1 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4'
          : 'text-[clamp(11px,2.7cqw,18px)] leading-relaxed [&_h2]:font-bold [&_h2]:text-ink [&_h2]:mb-1.5 [&_h3]:font-semibold [&_h3]:text-ink [&_h3]:mb-1 [&_p]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:mb-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:mb-2 [&_li]:mb-1 [&_strong]:font-semibold [&_strong]:text-ink [&_code]:rounded-xs [&_code]:bg-soft [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.9em] [&_table]:w-full [&_table]:border-collapse [&_th]:border-b [&_th]:border-line [&_th]:p-1.5 [&_th]:text-left [&_td]:border-b [&_td]:border-line [&_td]:p-1.5',
      )}
    >
      <ReactMarkdown
        remarkPlugins={[gfm]}
        skipHtml
        components={{
          a: ({ href, children }) =>
            href?.startsWith('https://') ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-link underline underline-offset-2"
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ src, alt }) =>
            isSafeRasterDataImage(src) ? (
              <img src={src} alt={alt ?? ''} className="max-h-40 rounded-sm object-contain" />
            ) : (
              <span>{alt}</span>
            ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

function splitTwoColumns(body: string): [string, string] {
  const byRule = body.split(/\n\s*(?:---+|\|\|)\s*\n/)
  if (byRule.length >= 2) {
    return [byRule[0].trim(), byRule.slice(1).join('\n\n').trim()]
  }
  const byHeading = body.split(/(?=\n#{2,3}\s+)/)
  if (byHeading.length >= 2) {
    const mid = Math.ceil(byHeading.length / 2)
    return [byHeading.slice(0, mid).join('\n').trim(), byHeading.slice(mid).join('\n').trim()]
  }
  const blocks = body
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
  if (blocks.length >= 2) {
    const mid = Math.ceil(blocks.length / 2)
    return [blocks.slice(0, mid).join('\n\n'), blocks.slice(mid).join('\n\n')]
  }
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length >= 2) {
    const mid = Math.ceil(lines.length / 2)
    return [lines.slice(0, mid).join('\n'), lines.slice(mid).join('\n')]
  }
  return [body.trim(), '']
}

function parseMetrics(body: string): { cards: { value: string; label: string }[]; rest: string } {
  const lines = body.split('\n')
  const cards: { value: string; label: string }[] = []
  const leftover: string[] = []
  for (const raw of lines) {
    const trimmed = raw.trim().replace(/^[-*•]\s+/, '')
    if (!trimmed) continue
    const boldPair = /^\*\*([^*]+)\*\*\s*(?:[:\-—–|]\s*)?(.+)$/.exec(trimmed)
    if (boldPair && cards.length < 4) {
      cards.push({ value: boldPair[1].trim(), label: boldPair[2].trim() })
      continue
    }
    const colonPair = /^([^:]{1,28}):\s*(.{1,40})$/.exec(trimmed)
    if (colonPair && /\d/.test(colonPair[2]) && cards.length < 4) {
      cards.push({ value: colonPair[2].trim(), label: colonPair[1].trim() })
      continue
    }
    leftover.push(raw)
  }
  return { cards, rest: leftover.join('\n').trim() }
}

export function SlideStage({ slide, index, total }: { slide: SlideItem; index: number; total: number }) {
  const layout: SlideLayout = slide.layout ?? (index === 0 ? 'cover' : 'content')
  const safeVisual = useMemo(() => resolveSafeSlideVisual(slide.visual), [slide.visual])

  return (
    <div className="@container relative aspect-video w-full overflow-hidden rounded-md border border-edge bg-panel shadow-card">
      <div className="flex h-full w-full flex-col overflow-hidden p-[clamp(14px,5cqw,42px)]">
        {layout === 'cover' ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-md bg-gradient-to-br from-accent-soft/75 via-panel to-soft p-[clamp(12px,4cqw,32px)] text-center">
            <span className="mb-[clamp(8px,2cqw,18px)] h-1 w-[clamp(32px,8cqw,64px)] rounded-full bg-accent" />
            <h2 className="text-[clamp(16px,5.2cqw,42px)] leading-tight font-bold tracking-tight text-ink break-words [word-break:keep-all]">
              {slide.title || '표지 슬라이드'}
            </h2>
            {slide.body.trim() && (
              <div className="mt-[clamp(8px,2.2cqw,20px)] max-w-[85%] overflow-auto [scrollbar-width:thin]">
                <SlideMarkdown text={slide.body} />
              </div>
            )}
          </div>
        ) : layout === 'quote' ? (
          <div className="flex flex-1 flex-col justify-center px-[clamp(8px,4cqw,36px)]">
            {slide.title.trim() && (
              <span className="mb-2 text-[clamp(10px,2cqw,14px)] font-semibold tracking-wide text-link uppercase">
                {slide.title}
              </span>
            )}
            <blockquote className="border-l-4 border-accent pl-[clamp(12px,3cqw,28px)]">
              <div className="font-serif text-[clamp(14px,3.8cqw,28px)] leading-snug text-ink [&_p]:mb-1.5">
                <SlideMarkdown text={slide.body} />
              </div>
            </blockquote>
          </div>
        ) : layout === 'two-column' ? (
          <>
            <header className="mb-[clamp(8px,2.4cqw,20px)] flex-none border-b border-line pb-[clamp(6px,1.4cqw,12px)]">
              <h2 className="text-[clamp(14px,3.8cqw,28px)] leading-snug font-bold tracking-tight text-ink truncate">
                {slide.title}
              </h2>
            </header>
            {(() => {
              const [leftCol, rightCol] = splitTwoColumns(slide.body)
              return (
                <div className="grid min-h-0 flex-1 grid-cols-2 gap-[clamp(10px,3cqw,26px)] overflow-auto [scrollbar-width:thin]">
                  <div className="min-w-0 rounded-sm bg-soft/70 p-[clamp(8px,2cqw,16px)]">
                    <SlideMarkdown text={leftCol} />
                  </div>
                  <div className="min-w-0 rounded-sm bg-soft/70 p-[clamp(8px,2cqw,16px)]">
                    <SlideMarkdown text={rightCol || '—'} />
                  </div>
                </div>
              )
            })()}
          </>
        ) : layout === 'metric' ? (
          <>
            <header className="mb-[clamp(8px,2.4cqw,20px)] flex-none">
              <h2 className="text-[clamp(14px,3.8cqw,28px)] leading-snug font-bold tracking-tight text-ink truncate">
                {slide.title}
              </h2>
            </header>
            {(() => {
              const { cards, rest } = parseMetrics(slide.body)
              return (
                <div className="flex min-h-0 flex-1 flex-col justify-center gap-[clamp(8px,2cqw,18px)] overflow-auto [scrollbar-width:thin]">
                  {cards.length > 0 && (
                    <div
                      className={classNames(
                        'grid gap-[clamp(8px,2cqw,16px)]',
                        cards.length === 1
                          ? 'grid-cols-1'
                          : cards.length === 2
                            ? 'grid-cols-2'
                            : 'grid-cols-2 sm:grid-cols-3',
                      )}
                    >
                      {cards.map((m, idx) => (
                        <div
                          key={idx}
                          className="flex flex-col justify-center rounded-md border border-accent-edge/60 bg-accent-soft/55 p-[clamp(8px,2.2cqw,18px)]"
                        >
                          <strong className="text-[clamp(16px,4.5cqw,36px)] leading-none font-bold text-link tabular-nums">
                            {m.value}
                          </strong>
                          <span className="mt-1.5 text-[clamp(10px,2.1cqw,14px)] font-medium text-body">
                            {m.label}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {rest && <SlideMarkdown text={rest} />}
                </div>
              )
            })()}
          </>
        ) : layout === 'image' ? (
          <>
            <header className="mb-[clamp(8px,2cqw,16px)] flex-none">
              <h2 className="text-[clamp(14px,3.6cqw,26px)] leading-snug font-bold tracking-tight text-ink truncate">
                {slide.title}
              </h2>
            </header>
            <div className="grid min-h-0 flex-1 grid-cols-12 gap-[clamp(10px,2.5cqw,22px)] overflow-hidden">
              <div className="col-span-7 flex min-h-0 items-center justify-center overflow-hidden rounded-sm border border-line bg-neutral-100 dark:bg-neutral-900">
                {safeVisual ? (
                  <img
                    src={safeVisual}
                    alt={slide.title || '슬라이드 시각 자료'}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <span className="px-3 text-center text-[clamp(10px,2cqw,13px)] text-muted">
                    {slide.visual ? '시각 자료: ' + clean(slide.visual, 80) : '이미지 시각 영역'}
                  </span>
                )}
              </div>
              <div className="col-span-5 min-h-0 overflow-auto [scrollbar-width:thin]">
                <SlideMarkdown text={slide.body} />
              </div>
            </div>
          </>
        ) : (
          <>
            <header className="mb-[clamp(8px,2.4cqw,20px)] flex-none border-b border-line pb-[clamp(6px,1.4cqw,12px)]">
              <h2 className="text-[clamp(14px,3.8cqw,28px)] leading-snug font-bold tracking-tight text-ink truncate">
                {slide.title}
              </h2>
            </header>
            <div className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin]">
              {safeVisual && (
                <img
                  src={safeVisual}
                  alt={slide.title || '슬라이드 시각 자료'}
                  className="mb-3 max-h-[38%] rounded-sm border border-line object-contain"
                />
              )}
              <SlideMarkdown text={slide.body} />
            </div>
          </>
        )}
      </div>
      <div className="pointer-events-none absolute right-2.5 bottom-1.5 flex items-center gap-1.5 text-[clamp(9px,1.7cqw,12px)] font-medium text-muted tabular-nums">
        <span>{slideLayoutLabels[layout]}</span>
        <span>·</span>
        <span>
          {index + 1} / {total}
        </span>
      </div>
    </div>
  )
}
