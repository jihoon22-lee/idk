import { fromMarkdown } from 'mdast-util-from-markdown'

// A sentence is selected from rendered Markdown. Link URLs, definitions and
// comments are not visible text. Parse only once per document in this operation.
type Fragment = {
  type: string
  children?: Fragment[]
  value?: string
  alt?: string | null
  position?: { start: { offset?: number }; end: { offset?: number } }
}

export const normalizeWhitespace = (text: string) => text.replace(/\s+/g, ' ').trim()

function splitTableRow(line: string): string[] {
  const trimmed = line.trim()
  const cells: string[] = []
  let current = ''
  let escaped = false
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (escaped) {
      current += ch === '|' ? '|' : '\\' + ch
      escaped = false
    } else if (ch === '\\') {
      escaped = true
    } else if (ch === '|') {
      cells.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (escaped) current += '\\'
  cells.push(current)
  if (trimmed.startsWith('|')) cells.shift()
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) cells.pop()
  return cells
}

function isTableDelimiter(line: string, headerCount: number): boolean {
  if (!line.includes('|')) return false
  const cols = splitTableRow(line)
  return cols.length > 0 && cols.length === headerCount && cols.every((c) => /^:?-+:?$/.test(c.trim()))
}

const INLINE_MARKDOWN_SYNTAX_RE = /[*_`~[!<\\&]/

function renderTableCellText(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (!INLINE_MARKDOWN_SYNTAX_RE.test(trimmed)) return normalizeWhitespace(trimmed)
  return visibleText(trimmed)
}

function renderGfmTable(raw: string, inBlockquote: boolean): string | undefined {
  const lines = raw
    .split(/\r?\n/)
    .map((line, i) => (inBlockquote && i > 0 ? line.replace(/^\s*>\s?/, '') : line))
  if (lines.length < 2 || !lines[0].includes('|') || !lines[1].includes('|')) return
  const header = splitTableRow(lines[0])
  if (!isTableDelimiter(lines[1], header.length)) return
  const parts: string[] = []
  for (const cell of header) {
    const text = renderTableCellText(cell)
    if (text) parts.push(text)
  }
  for (const row of lines.slice(2)) {
    if (row.includes('|')) {
      for (const cell of splitTableRow(row)) {
        const text = renderTableCellText(cell)
        if (text) parts.push(text)
      }
    } else {
      const text = renderTableCellText(row)
      if (text) parts.push(text)
    }
  }
  return parts.join(' ')
}

function stripStrikethrough(text: string): string {
  return text.replace(/~~([^\s~](?:(?!~~)[\s\S]*?[^\s~])?)~~/g, '$1')
}

type InlineChunk = { text: string; code?: boolean }

function collectInline(node: Fragment, out: InlineChunk[]) {
  if (node.type === 'html' || node.type === 'definition') return
  if (node.type === 'break') {
    out.push({ text: ' ' })
    return
  }
  if (node.type === 'inlineCode') {
    if (node.value) out.push({ text: node.value, code: true })
    return
  }
  if (node.children) {
    for (const child of node.children) collectInline(child, out)
    return
  }
  const value = node.value ?? node.alt ?? ''
  if (value) out.push({ text: value })
}

function renderInline(node: Fragment): string {
  const chunks: InlineChunk[] = []
  collectInline(node, chunks)
  let prose = ''
  const result: string[] = []
  const flush = () => {
    if (prose) {
      result.push(stripStrikethrough(prose))
      prose = ''
    }
  }
  for (const chunk of chunks) {
    if (chunk.code) {
      flush()
      result.push(chunk.text)
    } else {
      prose += chunk.text
    }
  }
  flush()
  return result.join('')
}

function rendered(node: Fragment, source: string, inBlockquote = false): string {
  if (node.type === 'html' || node.type === 'definition') return ''
  if (node.type === 'break') return '\n'
  if (node.type === 'code' || node.type === 'inlineCode') return node.value ?? ''
  if (node.type === 'paragraph') {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start != null && end != null) {
      const table = renderGfmTable(source.slice(start, end), inBlockquote)
      if (table !== undefined) return table
    }
    return renderInline(node)
  }
  if (node.type === 'heading') return renderInline(node)
  if (node.children) {
    const block = ['root', 'list', 'listItem', 'blockquote'].includes(node.type)
    const nextQuote = inBlockquote || node.type === 'blockquote'
    return node.children.map((child) => rendered(child, source, nextQuote)).join(block ? '\n' : '')
  }
  return node.value ?? node.alt ?? ''
}

export const visibleText = (markdown: string) =>
  normalizeWhitespace(rendered(fromMarkdown(markdown) as Fragment, markdown))
