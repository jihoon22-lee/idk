import { unzipSync } from 'fflate'
import { Parser } from 'htmlparser2'
import { assertSafeZip } from '@idk/contracts/zip'

const MAX_ENTRY_BYTES = 10_000_000
const MAX_TOTAL_BYTES = 20_000_000
const MAX_OUTPUT_CHARS = 50_000
const MAX_CELL_CHARS = 32_768
const MAX_SLIDES = 200

const XML_ENTITY_RE = /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g

export function decodeXmlEntities(input: string): string {
  if (!input.includes('&')) return input
  return input.replace(XML_ENTITY_RE, (full, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default: {
        const cp = entity.startsWith('#x')
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10)
        if (!Number.isSafeInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
          return full
        }
        return String.fromCodePoint(cp)
      }
    }
  })
}

export function safeUnzip(
  bytes: Uint8Array,
  accept: (name: string) => boolean,
  limits: { maxEntryBytes?: number; maxTotalBytes?: number; maxEntries?: number } = {},
): Record<string, Uint8Array> {
  const maxEntry = limits.maxEntryBytes ?? MAX_ENTRY_BYTES
  const maxTotal = limits.maxTotalBytes ?? MAX_TOTAL_BYTES
  const maxEntries = limits.maxEntries ?? 400
  assertSafeZip(bytes, {
    maxScanEntries: 10_000,
    maxEntryBytes: maxEntry,
    maxTotalBytes: maxTotal,
    maxAcceptedEntries: maxEntries,
    accept,
  })
  let declaredTotal = 0
  let count = 0
  let exceeded = false

  const entries = unzipSync(bytes, {
    filter: (file) => {
      if (!accept(file.name)) return false
      const effectiveSize = Math.max(file.originalSize, file.size)
      if (
        (file.compression !== 0 && file.compression !== 8) ||
        (file.compression === 0 && file.size !== file.originalSize) ||
        count >= maxEntries ||
        effectiveSize > maxEntry ||
        declaredTotal + effectiveSize > maxTotal
      ) {
        exceeded = true
        return false
      }
      declaredTotal += effectiveSize
      count++
      return true
    },
  })

  if (exceeded) throw new Error('압축 파일의 크기가 허용 한도를 초과합니다.')

  let actualTotal = 0
  for (const data of Object.values(entries)) {
    if (data.byteLength > maxEntry || actualTotal + data.byteLength > maxTotal) {
      throw new Error('압축 파일의 크기가 허용 한도를 초과합니다.')
    }
    actualTotal += data.byteLength
  }

  return entries
}

function extractWordXml(xml: string, budgetChars = MAX_OUTPUT_CHARS): string[] {
  const lines: string[] = []
  type TableFrame = { cells: string[]; inCell: boolean; cellParts: string[] }
  const tables: TableFrame[] = []
  let inParagraph = false
  let inText = false
  let paragraphBuf = ''
  let totalChars = 0
  let stopped = false

  const parser = new Parser(
    {
      onopentag(name) {
        if (stopped) return
        if (name === 'w:tbl') {
          tables.push({ cells: [], inCell: false, cellParts: [] })
        } else if (name === 'w:tr') {
          const top = tables.at(-1)
          if (top) top.cells = []
        } else if (name === 'w:tc') {
          const top = tables.at(-1)
          if (top) {
            top.inCell = true
            top.cellParts = []
          }
        } else if (name === 'w:p') {
          inParagraph = true
          paragraphBuf = ''
        } else if (name === 'w:t') {
          inText = true
        } else if (name === 'w:tab' && inParagraph && paragraphBuf.length < MAX_CELL_CHARS) {
          paragraphBuf += '\t'
        } else if (
          (name === 'w:br' || name === 'w:cr') &&
          inParagraph &&
          paragraphBuf.length < MAX_CELL_CHARS
        ) {
          paragraphBuf += '\n'
        }
      },
      ontext(data) {
        if (stopped || !inParagraph || !inText || paragraphBuf.length >= MAX_CELL_CHARS) return
        const decoded = decodeXmlEntities(data)
        const room = MAX_CELL_CHARS - paragraphBuf.length
        paragraphBuf += decoded.length > room ? decoded.slice(0, room) : decoded
      },
      onclosetag(name) {
        if (stopped) return
        if (name === 'w:t') {
          inText = false
        } else if (name === 'w:p') {
          const cleaned = paragraphBuf.replace(/[ \t]+/g, ' ').trim()
          const top = tables.at(-1)
          if (top?.inCell) {
            if (cleaned) top.cellParts.push(cleaned)
          } else if (cleaned) {
            lines.push(cleaned)
            totalChars += cleaned.length + 1
            if (totalChars >= budgetChars) {
              stopped = true
              parser.pause()
            }
          }
          inParagraph = false
          inText = false
          paragraphBuf = ''
        } else if (name === 'w:tc') {
          const top = tables.at(-1)
          if (top) {
            const cell = top.cellParts.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_CELL_CHARS)
            top.cells.push(cell)
            top.cellParts = []
            top.inCell = false
          }
        } else if (name === 'w:tr') {
          const top = tables.at(-1)
          if (top && top.cells.some((c) => c.length > 0)) {
            const rowText = top.cells.join(' | ')
            lines.push(rowText)
            totalChars += rowText.length + 1
            if (totalChars >= budgetChars) {
              stopped = true
              parser.pause()
            }
          }
          if (top) top.cells = []
        } else if (name === 'w:tbl') {
          tables.pop()
        }
      },
    },
    { xmlMode: true, decodeEntities: false },
  )

  parser.write(xml)
  if (!stopped) parser.end()
  return lines
}

function numericSuffix(name: string): number {
  const match = /(\d+)\.xml$/i.exec(name)
  return match ? Number(match[1]) : 0
}

export function parseDocx(bytes: Uint8Array): string {
  const entries = safeUnzip(bytes, (name) => /^word\/(?:document|header\d*|footer\d*)\.xml$/i.test(name), {
    maxEntryBytes: MAX_ENTRY_BYTES,
    maxTotalBytes: MAX_TOTAL_BYTES,
    maxEntries: 64,
  })

  const docKey = Object.keys(entries).find((k) => k.toLowerCase() === 'word/document.xml')
  if (!docKey) throw new Error('워드 본문을 읽을 수 없습니다.')

  const headers = Object.keys(entries)
    .filter((k) => /^word\/header\d*\.xml$/i.test(k))
    .sort((a, b) => numericSuffix(a) - numericSuffix(b))
  const footers = Object.keys(entries)
    .filter((k) => /^word\/footer\d*\.xml$/i.test(k))
    .sort((a, b) => numericSuffix(a) - numericSuffix(b))

  const decoder = new TextDecoder('utf-8', { fatal: false })
  const sections: string[] = []
  let totalChars = 0

  for (const key of [...headers, docKey, ...footers]) {
    const remaining = MAX_OUTPUT_CHARS - totalChars
    if (remaining <= 0) break
    const lines = extractWordXml(decoder.decode(entries[key]), remaining)
    if (!lines.length) continue
    const block = lines.join('\n')
    sections.push(block)
    totalChars += block.length + 2
    if (totalChars >= MAX_OUTPUT_CHARS) break
  }

  return sections.join('\n\n').slice(0, MAX_OUTPUT_CHARS)
}

function extractDrawingText(xml: string, budgetChars = MAX_OUTPUT_CHARS): string[] {
  const lines: string[] = []
  let inParagraph = false
  let inText = false
  let buf = ''
  let totalChars = 0
  let stopped = false

  const parser = new Parser(
    {
      onopentag(name) {
        if (stopped) return
        if (name === 'a:p') {
          inParagraph = true
          buf = ''
        } else if (name === 'a:t') {
          inText = true
        } else if (name === 'a:br' && inParagraph && buf.length < MAX_CELL_CHARS) {
          buf += '\n'
        } else if (name === 'a:tab' && inParagraph && buf.length < MAX_CELL_CHARS) {
          buf += '\t'
        }
      },
      ontext(data) {
        if (stopped || !inParagraph || !inText || buf.length >= MAX_CELL_CHARS) return
        const decoded = decodeXmlEntities(data)
        const room = MAX_CELL_CHARS - buf.length
        buf += decoded.length > room ? decoded.slice(0, room) : decoded
      },
      onclosetag(name) {
        if (stopped) return
        if (name === 'a:t') {
          inText = false
        } else if (name === 'a:p') {
          const cleaned = buf.replace(/[ \t]+/g, ' ').trim()
          if (cleaned) {
            lines.push(cleaned)
            totalChars += cleaned.length + 1
            if (totalChars >= budgetChars) {
              stopped = true
              parser.pause()
            }
          }
          inParagraph = false
          inText = false
          buf = ''
        }
      },
    },
    { xmlMode: true, decodeEntities: false },
  )

  parser.write(xml)
  if (!stopped) parser.end()
  return lines
}

export function parsePptx(bytes: Uint8Array): string {
  const entries = safeUnzip(
    bytes,
    (name) => /^ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/i.test(name),
    {
      maxEntryBytes: MAX_ENTRY_BYTES,
      maxTotalBytes: MAX_TOTAL_BYTES,
      maxEntries: MAX_SLIDES * 2,
    },
  )

  const slideEntries = Object.keys(entries)
    .map((key) => {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(key)
      return m ? { key, num: Number(m[1]) } : undefined
    })
    .filter((v): v is { key: string; num: number } => v !== undefined)
    .sort((a, b) => a.num - b.num)
    .slice(0, MAX_SLIDES)

  const notesByNum = new Map<number, string>()
  for (const key of Object.keys(entries)) {
    const m = /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i.exec(key)
    if (m) notesByNum.set(Number(m[1]), key)
  }

  const decoder = new TextDecoder('utf-8', { fatal: false })
  const sections: string[] = []
  let totalChars = 0

  for (const slide of slideEntries) {
    const remaining = MAX_OUTPUT_CHARS - totalChars
    if (remaining <= 0) break
    const slideLines = extractDrawingText(decoder.decode(entries[slide.key]), remaining)
    const noteKey = notesByNum.get(slide.num)
    const noteLines = noteKey ? extractDrawingText(decoder.decode(entries[noteKey]), remaining) : []
    if (!slideLines.length && !noteLines.length) continue
    const block = [
      `## 슬라이드 ${slide.num}`,
      ...slideLines,
      ...(noteLines.length ? [`발표자 노트: ${noteLines.join(' ')}`] : []),
    ].join('\n')
    sections.push(block)
    totalChars += block.length + 2
    if (totalChars >= MAX_OUTPUT_CHARS) break
  }

  if (!sections.length) throw new Error('프레젠테이션 본문을 읽을 수 없습니다.')
  return sections.join('\n\n').slice(0, MAX_OUTPUT_CHARS)
}
