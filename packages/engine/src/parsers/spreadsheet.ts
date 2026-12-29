import { Parser } from 'htmlparser2'
import { decodeXmlEntities, safeUnzip } from './office.ts'

const MAX_OUTPUT_CHARS = 50_000
const MAX_SHEETS = 40
const MAX_ENTRY_BYTES = 10_000_000
const MAX_TOTAL_BYTES = 20_000_000
const MAX_COLUMNS = 100
const MAX_CSV_ROWS = 20_000
const MAX_ODS_REPEAT = 64
const MAX_SHEET_ROWS = 1_000

const NUMBER_RE = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/
const DATE_RE = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/

function escapeCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0'
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)))
}

function renderMarkdownTable(headers: string[], rows: string[][], maxChars: number): string {
  if (!headers.length) return ''
  const colCount = headers.length
  const head = '| ' + headers.map((h, i) => escapeCell(h) || `열 ${i + 1}`).join(' | ') + ' |'
  const sep = '| ' + headers.map(() => '---').join(' | ') + ' |'
  const lines = [head, sep]
  let len = head.length + sep.length + 2
  for (const row of rows) {
    const padded = Array.from({ length: colCount }, (_, i) => escapeCell(row[i] ?? ''))
    const line = '| ' + padded.join(' | ') + ' |'
    if (len + line.length + 1 > maxChars) break
    lines.push(line)
    len += line.length + 1
  }
  return lines.join('\n')
}

function decodeCsvText(bytes: Uint8Array): string {
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const clean = hasBom ? bytes.subarray(3) : bytes
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(clean)
  } catch {
    text = new TextDecoder('euc-kr', { fatal: false }).decode(clean)
  }
  if (text.includes('\0')) throw new Error('CSV 파일 형식을 확인할 수 없습니다.')
  return text
}

function detectDelimiter(text: string, name: string): ',' | '\t' | ';' {
  if (/\.tsv$/i.test(name)) return '\t'
  const sampleLines: string[] = []
  let inQuotes = false
  let start = 0
  for (let i = 0; i < text.length && sampleLines.length < 10; i++) {
    const ch = text[i]
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') i++
      else inQuotes = !inQuotes
    } else if (!inQuotes && (ch === '\n' || ch === '\r')) {
      const line = text.slice(start, i).trim()
      if (line) sampleLines.push(line)
      if (ch === '\r' && text[i + 1] === '\n') i++
      start = i + 1
    }
  }
  if (sampleLines.length < 10 && start < text.length) {
    const last = text.slice(start).trim()
    if (last) sampleLines.push(last)
  }
  if (!sampleLines.length) return ','

  const candidates: Array<',' | '\t' | ';'> = [',', '\t', ';']
  let best: ',' | '\t' | ';' = ','
  let bestScore = -1
  for (const delim of candidates) {
    const counts = sampleLines.map((line) => {
      let c = 0
      let q = false
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (ch === '"') {
          if (q && line[i + 1] === '"') i++
          else q = !q
        } else if (!q && ch === delim) {
          c++
        }
      }
      return c
    })
    const nonZero = counts.filter((c) => c > 0)
    if (!nonZero.length) continue
    const first = counts[0]
    const consistent = counts.filter((c) => c === first && c > 0).length
    const total = nonZero.reduce((a, b) => a + b, 0)
    const score = consistent * 1000 + total
    if (score > bestScore) {
      bestScore = score
      best = delim
    }
  }
  return best
}

function parseRfc4180(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0

  while (i < text.length && rows.length < MAX_CSV_ROWS) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
        } else {
          inQuotes = false
          i++
        }
      } else {
        field += ch
        i++
      }
      continue
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true
      i++
    } else if (ch === delimiter) {
      if (row.length < MAX_COLUMNS) row.push(field.trim())
      field = ''
      i++
    } else if (ch === '\r' || ch === '\n') {
      if (row.length < MAX_COLUMNS) row.push(field.trim())
      field = ''
      if (row.some((cell) => cell.length > 0)) rows.push(row)
      row = []
      if (ch === '\r' && text[i + 1] === '\n') i += 2
      else i++
    } else {
      field += ch
      i++
    }
  }

  if (rows.length < MAX_CSV_ROWS && (field.length > 0 || row.length > 0)) {
    if (row.length < MAX_COLUMNS) row.push(field.trim())
    if (row.some((cell) => cell.length > 0)) rows.push(row)
  }

  return rows
}

export function parseCsv(bytes: Uint8Array, name: string): string {
  const text = decodeCsvText(bytes)
  const delimiter = detectDelimiter(text, name)
  const parsed = parseRfc4180(text, delimiter)
  if (!parsed.length) return ''

  const headers = parsed[0].map((h, i) => h || `열 ${i + 1}`)
  const dataRows = parsed.slice(1)
  const colCount = headers.length

  const schemaRows: string[][] = []
  for (let c = 0; c < Math.min(colCount, 50); c++) {
    let nonEmpty = 0
    let dateCount = 0
    const nums: number[] = []
    for (const r of dataRows) {
      const val = (r[c] ?? '').trim()
      if (!val) continue
      nonEmpty++
      if (NUMBER_RE.test(val)) {
        const parsedNum = Number(val.replaceAll(',', ''))
        if (Number.isFinite(parsedNum)) nums.push(parsedNum)
      } else if (DATE_RE.test(val)) {
        dateCount++
      }
    }
    let kind: 'number' | 'date' | 'text' = 'text'
    let summary = '-'
    if (nonEmpty > 0 && nums.length / nonEmpty >= 0.8) {
      kind = 'number'
      let min = nums[0]
      let max = nums[0]
      let sum = 0
      for (const n of nums) {
        if (n < min) min = n
        if (n > max) max = n
        sum += n
      }
      summary = `최소 ${formatNumber(min)}, 최대 ${formatNumber(max)}, 평균 ${formatNumber(sum / nums.length)}`
    } else if (nonEmpty > 0 && dateCount / nonEmpty >= 0.8) {
      kind = 'date'
      let firstDate = ''
      for (let i = 0; i < dataRows.length; i++) {
        const val = (dataRows[i][c] ?? '').trim()
        if (val) {
          firstDate = val
          break
        }
      }
      let lastDate = ''
      for (let i = dataRows.length - 1; i >= 0; i--) {
        const val = (dataRows[i][c] ?? '').trim()
        if (val) {
          lastDate = val
          break
        }
      }
      summary = firstDate && lastDate && firstDate !== lastDate ? `${firstDate} ~ ${lastDate}` : firstDate
    }
    schemaRows.push([headers[c], kind, String(nonEmpty), summary])
  }

  const sampleRows = dataRows.length <= 40 ? dataRows : [...dataRows.slice(0, 30), ...dataRows.slice(-5)]

  const parts: string[] = [
    `# ${name} (${dataRows.length}행 × ${colCount}열)`,
    '## 열 요약\n' + renderMarkdownTable(['열', '유형', '비어있지 않음', '요약'], schemaRows, 15_000),
  ]
  const used = parts.join('\n\n').length
  const remaining = MAX_OUTPUT_CHARS - used - 100
  if (sampleRows.length && remaining > 200) {
    const note = dataRows.length > 40 ? ` (앞 30행 + 뒤 5행 / 전체 ${dataRows.length}행)` : ''
    parts.push(`## 샘플 데이터${note}\n` + renderMarkdownTable(headers, sampleRows, remaining))
  }

  return parts.join('\n\n').slice(0, MAX_OUTPUT_CHARS)
}

function columnLettersToIndex(ref: string): number | undefined {
  const m = /^([A-Za-z]+)\d+$/.exec(ref.trim())
  if (!m) return undefined
  let col = 0
  const letters = m[1].toUpperCase()
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64)
  }
  return col > 0 ? col - 1 : undefined
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = []
  let inSi = false
  let inPhonetic = false
  let inText = false
  let buf = ''

  const parser = new Parser(
    {
      onopentag(name) {
        if (name === 'si') {
          inSi = true
          buf = ''
        } else if (name === 'rPh') {
          inPhonetic = true
        } else if (name === 't' && inSi && !inPhonetic) {
          inText = true
        }
      },
      ontext(data) {
        if (inSi && inText && !inPhonetic) buf += decodeXmlEntities(data)
      },
      onclosetag(name) {
        if (name === 't') inText = false
        else if (name === 'rPh') inPhonetic = false
        else if (name === 'si') {
          strings.push(buf)
          inSi = false
          inText = false
          inPhonetic = false
          buf = ''
        }
      },
    },
    { xmlMode: true, decodeEntities: false },
  )
  parser.write(xml)
  parser.end()
  return strings
}

function parseWorkbookSheets(
  workbookXml: string | undefined,
  relsXml: string | undefined,
  sheetKeys: string[],
): Array<{ name: string; path: string }> {
  const relMap = new Map<string, string>()
  if (relsXml) {
    const relParser = new Parser(
      {
        onopentag(name, attribs) {
          if (name.endsWith('Relationship') && attribs.Id && attribs.Target) {
            const target = decodeXmlEntities(attribs.Target).replace(/^\/+/, '')
            const full = target.startsWith('xl/') ? target : 'xl/' + target.replace(/^\.\.\//, '')
            relMap.set(attribs.Id, full)
          }
        },
      },
      { xmlMode: true, decodeEntities: false },
    )
    relParser.write(relsXml)
    relParser.end()
  }

  const ordered: Array<{ name: string; path: string }> = []
  if (workbookXml) {
    const wbParser = new Parser(
      {
        onopentag(name, attribs) {
          if (name === 'sheet' || name.endsWith(':sheet')) {
            const sheetName = decodeXmlEntities(attribs.name ?? '')
            const rId = attribs['r:id'] ?? attribs.id
            const resolved = rId ? relMap.get(rId) : undefined
            const fallbackPath = `xl/worksheets/sheet${ordered.length + 1}.xml`
            const target =
              (resolved && sheetKeys.find((k) => k.toLowerCase() === resolved.toLowerCase())) ??
              sheetKeys.find((k) => k.toLowerCase() === fallbackPath.toLowerCase())
            if (target) {
              ordered.push({ name: sheetName || `Sheet${ordered.length + 1}`, path: target })
            }
          }
        },
      },
      { xmlMode: true, decodeEntities: false },
    )
    wbParser.write(workbookXml)
    wbParser.end()
  }

  if (ordered.length) return ordered.slice(0, MAX_SHEETS)

  return sheetKeys
    .map((path) => {
      const m = /sheet(\d+)\.xml$/i.exec(path)
      return { path, num: m ? Number(m[1]) : 0 }
    })
    .sort((a, b) => a.num - b.num)
    .slice(0, MAX_SHEETS)
    .map((item, idx) => ({ name: `Sheet${item.num || idx + 1}`, path: item.path }))
}

function parseWorksheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = []
  let currentRow: string[] = []
  let inRow = false
  let inCell = false
  let cellType = ''
  let cellCol = -1
  let nextCol = 0
  let inValue = false
  let inInline = false
  let inInlineText = false
  let valueBuf = ''

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name === 'row') {
          inRow = true
          currentRow = []
          nextCol = 0
        } else if (name === 'c' && inRow) {
          inCell = true
          cellType = attribs.t ?? ''
          const parsedCol = attribs.r ? columnLettersToIndex(attribs.r) : undefined
          cellCol = parsedCol !== undefined ? parsedCol : nextCol
          nextCol = cellCol + 1
          valueBuf = ''
        } else if (name === 'v' && inCell) {
          inValue = true
        } else if (name === 'is' && inCell) {
          inInline = true
        } else if (name === 't' && inCell && inInline) {
          inInlineText = true
        }
      },
      ontext(data) {
        if (inValue || inInlineText) valueBuf += decodeXmlEntities(data)
      },
      onclosetag(name) {
        if (name === 'v') {
          inValue = false
        } else if (name === 't') {
          inInlineText = false
        } else if (name === 'is') {
          inInline = false
        } else if (name === 'c' && inCell) {
          let resolved = ''
          if (cellType === 's') {
            const idx = Number.parseInt(valueBuf.trim(), 10)
            resolved =
              Number.isSafeInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : ''
          } else if (cellType === 'b') {
            resolved = valueBuf.trim() === '1' ? 'TRUE' : 'FALSE'
          } else {
            resolved = valueBuf.trim()
          }
          if (cellCol >= 0 && cellCol < MAX_COLUMNS) {
            while (currentRow.length <= cellCol) currentRow.push('')
            currentRow[cellCol] = resolved
          }
          inCell = false
          inValue = false
          inInline = false
          inInlineText = false
          valueBuf = ''
        } else if (name === 'row' && inRow) {
          while (currentRow.length && !currentRow.at(-1)) currentRow.pop()
          if (currentRow.length && rows.length < MAX_SHEET_ROWS) rows.push(currentRow)
          inRow = false
          currentRow = []
        }
      },
    },
    { xmlMode: true, decodeEntities: false },
  )

  parser.write(xml)
  parser.end()
  return rows
}

function formatSheetMarkdown(sheetName: string, rows: string[][], maxChars: number): string {
  if (!rows.length) return ''
  const colCount = Math.min(
    MAX_COLUMNS,
    rows.reduce((max, r) => Math.max(max, r.length), 0),
  )
  if (!colCount) return ''
  const headers = Array.from({ length: colCount }, (_, i) => rows[0][i] || `열 ${i + 1}`)
  const body = rows.slice(1)
  const heading = `## ${sheetName}\n`
  const table = renderMarkdownTable(headers, body, Math.max(0, maxChars - heading.length))
  return table ? heading + table : ''
}

export function parseXlsx(bytes: Uint8Array): string {
  let sheetCount = 0
  const entries = safeUnzip(
    bytes,
    (name) => {
      const lower = name.toLowerCase()
      if (
        lower === 'xl/sharedstrings.xml' ||
        lower === 'xl/workbook.xml' ||
        lower === 'xl/_rels/workbook.xml.rels'
      ) {
        return true
      }
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(lower)) {
        if (sheetCount >= MAX_SHEETS) return false
        sheetCount++
        return true
      }
      return false
    },
    { maxEntryBytes: MAX_ENTRY_BYTES, maxTotalBytes: MAX_TOTAL_BYTES, maxEntries: MAX_SHEETS + 4 },
  )

  const decoder = new TextDecoder('utf-8', { fatal: false })
  const findKey = (target: string) => Object.keys(entries).find((k) => k.toLowerCase() === target)
  const ssKey = findKey('xl/sharedstrings.xml')
  const wbKey = findKey('xl/workbook.xml')
  const relsKey = findKey('xl/_rels/workbook.xml.rels')
  const sheetKeys = Object.keys(entries).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))

  if (!sheetKeys.length) throw new Error('스프레드시트 시트를 찾을 수 없습니다.')

  const sharedStrings = ssKey ? parseSharedStrings(decoder.decode(entries[ssKey])) : []
  const sheets = parseWorkbookSheets(
    wbKey ? decoder.decode(entries[wbKey]) : undefined,
    relsKey ? decoder.decode(entries[relsKey]) : undefined,
    sheetKeys,
  )

  const sections: string[] = []
  let used = 0
  for (const sheet of sheets) {
    const remaining = MAX_OUTPUT_CHARS - used - 2
    if (remaining < 120) break
    const rows = parseWorksheetXml(decoder.decode(entries[sheet.path]), sharedStrings)
    const section = formatSheetMarkdown(sheet.name, rows, remaining)
    if (section) {
      sections.push(section)
      used += section.length + 2
    }
  }

  if (!sections.length) throw new Error('스프레드시트에서 데이터를 찾지 못했습니다.')
  return sections.join('\n\n').slice(0, MAX_OUTPUT_CHARS)
}

export function parseOds(bytes: Uint8Array): string {
  const entries = safeUnzip(bytes, (name) => name === 'content.xml', {
    maxEntryBytes: MAX_ENTRY_BYTES,
    maxTotalBytes: MAX_ENTRY_BYTES,
    maxEntries: 2,
  })
  const content = entries['content.xml']
  if (!content) throw new Error('ODS 문서 본문을 읽을 수 없습니다.')

  const xml = new TextDecoder('utf-8', { fatal: false }).decode(content)
  const tables: Array<{ name: string; rows: string[][] }> = []

  let currentTable: { name: string; rows: string[][] } | undefined
  let inRow = false
  let rowRepeat = 1
  let currentRow: string[] = []
  let pendingEmptyCells = 0

  let inCell = false
  let cellRepeat = 1
  let cellOfficeValue = ''
  let cellParagraphs: string[] = []
  let inParagraph = false
  let paragraphBuf = ''

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name === 'table:table') {
          if (tables.length < MAX_SHEETS) {
            currentTable = {
              name: decodeXmlEntities(attribs['table:name'] ?? '') || `Sheet${tables.length + 1}`,
              rows: [],
            }
          } else {
            currentTable = undefined
          }
        } else if (name === 'table:table-row' && currentTable) {
          inRow = true
          const rawRep = Number.parseInt(attribs['table:number-rows-repeated'] ?? '1', 10)
          rowRepeat = Number.isSafeInteger(rawRep) && rawRep > 0 ? Math.min(MAX_ODS_REPEAT, rawRep) : 1
          currentRow = []
          pendingEmptyCells = 0
        } else if ((name === 'table:table-cell' || name === 'table:covered-table-cell') && inRow) {
          inCell = true
          const rawRep = Number.parseInt(attribs['table:number-columns-repeated'] ?? '1', 10)
          cellRepeat = Number.isSafeInteger(rawRep) && rawRep > 0 ? Math.min(MAX_ODS_REPEAT, rawRep) : 1
          cellOfficeValue = decodeXmlEntities(attribs['office:value'] ?? '')
          cellParagraphs = []
        } else if (name === 'text:p' && inCell) {
          inParagraph = true
          paragraphBuf = ''
        } else if (name === 'text:s' && inParagraph) {
          const count = Math.min(16, Math.max(1, Number.parseInt(attribs['text:c'] ?? '1', 10) || 1))
          paragraphBuf += ' '.repeat(count)
        } else if (name === 'text:tab' && inParagraph) {
          paragraphBuf += '\t'
        } else if (name === 'text:line-break' && inParagraph) {
          paragraphBuf += '\n'
        }
      },
      ontext(data) {
        if (inParagraph && paragraphBuf.length < 32_768) {
          const decoded = decodeXmlEntities(data)
          const room = 32_768 - paragraphBuf.length
          paragraphBuf += decoded.length > room ? decoded.slice(0, room) : decoded
        }
      },
      onclosetag(name) {
        if (name === 'text:p' && inParagraph) {
          const cleaned = paragraphBuf.trim()
          if (cleaned) cellParagraphs.push(cleaned)
          inParagraph = false
          paragraphBuf = ''
        } else if ((name === 'table:table-cell' || name === 'table:covered-table-cell') && inCell) {
          const textVal = cellParagraphs.join(' ').trim() || cellOfficeValue.trim()
          if (!textVal) {
            pendingEmptyCells = Math.min(MAX_COLUMNS, pendingEmptyCells + cellRepeat)
          } else {
            // Materialize deferred empty cells only before a non-empty cell.
            while (pendingEmptyCells > 0 && currentRow.length < MAX_COLUMNS) {
              currentRow.push('')
              pendingEmptyCells--
            }
            for (let k = 0; k < cellRepeat && currentRow.length < MAX_COLUMNS; k++) {
              currentRow.push(textVal)
            }
          }
          inCell = false
          cellRepeat = 1
          cellOfficeValue = ''
          cellParagraphs = []
        } else if (name === 'table:table-row' && inRow) {
          if (currentTable && currentRow.length > 0) {
            for (let k = 0; k < rowRepeat && currentTable.rows.length < MAX_SHEET_ROWS; k++) {
              currentTable.rows.push([...currentRow])
            }
          }
          inRow = false
          rowRepeat = 1
          currentRow = []
          pendingEmptyCells = 0
        } else if (name === 'table:table') {
          if (currentTable && currentTable.rows.length > 0) {
            tables.push(currentTable)
          }
          currentTable = undefined
        }
      },
    },
    { xmlMode: true, decodeEntities: false },
  )

  parser.write(xml)
  parser.end()

  const sections: string[] = []
  let used = 0
  for (const table of tables) {
    const remaining = MAX_OUTPUT_CHARS - used - 2
    if (remaining < 120) break
    const section = formatSheetMarkdown(table.name, table.rows, remaining)
    if (section) {
      sections.push(section)
      used += section.length + 2
    }
  }

  if (!sections.length) throw new Error('ODS 문서에서 데이터를 찾지 못했습니다.')
  return sections.join('\n\n').slice(0, MAX_OUTPUT_CHARS)
}
