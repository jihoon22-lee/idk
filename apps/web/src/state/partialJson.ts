/**
 * Incremental partial JSON extractor for real-time structured streaming previews.
 * Safely reads incomplete JSON strings (handling escapes and truncated escapes without throwing)
 * to surface `title`, `summary`, `markdown`, `diagram.code`, and `slides` titles/bodies while generating.
 */

export type PartialStreamSlide = {
  title?: string
  body?: string
}

export type PartialStreamArtifact = {
  title?: string
  summary?: string
  markdown?: string
  diagramKind?: 'mermaid' | 'svg'
  diagramCode?: string
  slides?: PartialStreamSlide[]
}

/** Decode a JSON string literal starting at `openQuoteIdx` (pointing at `"`), tolerating truncation. */
function readPartialJsonString(src: string, openQuoteIdx: number): { value: string; end: number } {
  let out = ''
  let i = openQuoteIdx + 1
  const len = src.length
  while (i < len) {
    const ch = src[i]
    if (ch === '"') {
      return { value: out, end: i + 1 }
    }
    if (ch === '\\') {
      if (i + 1 >= len) break
      const esc = src[i + 1]
      if (esc === '"' || esc === '\\' || esc === '/') {
        out += esc
        i += 2
      } else if (esc === 'n') {
        out += '\n'
        i += 2
      } else if (esc === 'r') {
        out += '\r'
        i += 2
      } else if (esc === 't') {
        out += '\t'
        i += 2
      } else if (esc === 'b') {
        out += '\b'
        i += 2
      } else if (esc === 'f') {
        out += '\f'
        i += 2
      } else if (esc === 'u') {
        if (i + 6 <= len) {
          const hex = src.slice(i + 2, i + 6)
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(Number.parseInt(hex, 16))
            i += 6
            continue
          }
        }
        break
      } else {
        out += esc
        i += 2
      }
      continue
    }
    out += ch
    i++
  }
  return { value: out, end: len }
}

/** Find a top-level string field inside a JSON object slice. */
function findStringField(src: string, key: string, from = 0): { value: string; end: number } | null {
  const pattern = new RegExp(`"${key}"\\s*:\\s*"`, 'g')
  pattern.lastIndex = from
  const match = pattern.exec(src)
  if (!match) return null
  const quoteIdx = match.index + match[0].length - 1
  return readPartialJsonString(src, quoteIdx)
}

function extractPartialDiagram(src: string): { kind?: 'mermaid' | 'svg'; code?: string } | null {
  const m = /"diagram"\s*:\s*\{/.exec(src)
  if (!m) return null
  const slice = src.slice(m.index)
  const kindMatch = findStringField(slice, 'kind')
  const codeMatch = findStringField(slice, 'code')
  const kind = kindMatch?.value === 'mermaid' || kindMatch?.value === 'svg' ? kindMatch.value : undefined
  if (!kind && !codeMatch?.value) return null
  return { kind, code: codeMatch?.value }
}

function extractPartialSlides(src: string): PartialStreamSlide[] | undefined {
  const m = /"slides"\s*:\s*\[/.exec(src)
  if (!m) return undefined
  const slice = src.slice(m.index + m[0].length)
  const slides: PartialStreamSlide[] = []
  let pos = 0
  while (pos < slice.length && slides.length < 30) {
    const objStart = slice.indexOf('{', pos)
    if (objStart === -1) break
    const titleMatch = findStringField(slice, 'title', objStart)
    const bodyMatch = findStringField(slice, 'body', objStart)
    const nextObj = slice.indexOf('{', objStart + 1)
    const bound = nextObj === -1 ? slice.length : nextObj
    const validTitle = titleMatch && titleMatch.end <= bound ? titleMatch.value : undefined
    const validBody = bodyMatch && bodyMatch.end <= bound ? bodyMatch.value : undefined
    if (validTitle || validBody) {
      slides.push({ title: validTitle, body: validBody })
    }
    const advance = Math.max(
      objStart + 1,
      validTitle && titleMatch ? titleMatch.end : objStart + 1,
      validBody && bodyMatch ? bodyMatch.end : objStart + 1,
    )
    if (nextObj !== -1 && nextObj >= advance) pos = nextObj
    else if (advance > pos) pos = advance
    else break
  }
  return slides.length ? slides : undefined
}

export function extractPartialArtifact(raw: string): PartialStreamArtifact | null {
  if (!raw) return null
  const trimmed = raw.trimStart()
  const jsonStart = trimmed.indexOf('{')
  if (jsonStart === -1 || jsonStart > 64) return null
  const src = trimmed.slice(jsonStart)

  const title = findStringField(src, 'title')?.value
  const summary = findStringField(src, 'summary')?.value
  const markdown = findStringField(src, 'markdown')?.value
  const diagram = extractPartialDiagram(src)
  const slides = extractPartialSlides(src)

  if (!title && !summary && !markdown && !diagram?.code && !slides?.length) return null
  return {
    title,
    summary,
    markdown,
    diagramKind: diagram?.kind,
    diagramCode: diagram?.code,
    slides,
  }
}
