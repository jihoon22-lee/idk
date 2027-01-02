import { selectAll } from 'css-select'
import { isTag, isText, type AnyNode, type Element as Tag } from 'domhandler'
import { parseDocument } from 'htmlparser2'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { a2uiDocumentSchema, safePathSchema, safeTextSchema, slideSchema, tableSchema } from '@idk/contracts'
import type {
  A2UIDocument,
  A2UINode,
  Artifact,
  Chart,
  Constraint,
  Format,
  Job,
  Round,
  SlideItem,
  Workspace,
} from '@idk/contracts'
import { activeRound, byId, contentOf, now, uid } from './index.ts'
import { normalizeWhitespace, visibleText } from './markdown.ts'

export type Piece = { candidateId: string; text: string }
export type CodePiece = { candidateId: string; path: string; content: string }
export type HtmlSection = { id: string; label: string; html: string; tag: string }
export type SlidePiece = { candidateId: string; slide: SlideItem }
export type DiagramBlock = {
  id: string
  label: string
  kind: 'header' | 'subgraph' | 'section' | 'block'
  code: string
}
export const bodyLimit = 300_000
export const fileSizeLimit = 1_500_000
const diagramLimit = 200_000
const maxFiles = 180
const maxSlides = 60
const maxParents = 100
const maxSources = 60
const encoder = new TextEncoder()

/** Keep code fences, lists, quotations and reference definitions intact.
 * Very long drafts get one final selectable remainder, never a truncated result. */
export function paragraphs(document: Artifact): string[] {
  const { summary, markdown } = document
  const blocks: string[] = summary.trim() ? [summary] : []
  if (!markdown.trim()) return blocks
  const nodes = fromMarkdown(markdown).children
  if (nodes.some((node) => node.type === 'definition')) return [...blocks, markdown]
  for (const node of nodes) {
    const start = node.position?.start.offset,
      end = node.position?.end.offset
    if (start == null || end == null) return [...(summary.trim() ? [summary] : []), markdown]
    // Keep leading indentation for indented code and nested lists.
    const line = markdown.lastIndexOf('\n', start - 1) + 1
    if (blocks.length >= 179) return [...blocks, markdown.slice(line)]
    blocks.push(markdown.slice(line, end))
  }
  return blocks
}

const SKIP_HTML_TEXT_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'textarea',
  'object',
  'iframe',
])
const INLINE_HTML_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'ins',
  'kbd',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
])
const SEMANTIC_HTML_TAGS = new Set(['header', 'nav', 'main', 'section', 'aside', 'footer'])
const IGNORED_HTML_CONTAINERS = new Set(['head', 'script', 'style', 'template', 'noscript', 'svg', 'iframe'])

function htmlVisibleText(html: string): string {
  const root = parseDocument(html, { recognizeSelfClosing: true })
  const chunks: string[] = []
  const walk = (nodes: AnyNode[]) => {
    for (const node of nodes) {
      if (isText(node)) {
        if (node.data) chunks.push(node.data)
      } else if (isTag(node) && !SKIP_HTML_TEXT_TAGS.has(node.name.toLowerCase())) {
        walk(node.children)
        if (!INLINE_HTML_TAGS.has(node.name.toLowerCase())) chunks.push(' ')
      }
    }
  }
  walk(root.children)
  return normalizeWhitespace(chunks.join(''))
}

function checkSentencePinsInText(pins: Constraint[], haystacks: string[]) {
  const phrases = pins
    .filter((pin) => pin.label === '문장')
    .map((pin) => normalizeWhitespace(pin.value))
    .filter(Boolean)
  if (!phrases.length) return
  for (const phrase of phrases) {
    if (haystacks.some((text) => text.includes(phrase))) continue
    throw new Error('고정한 문장을 남겨 주세요. “' + phrase.slice(0, 60) + '”')
  }
}

function checkElementPinsInFiles(pins: Constraint[], files: Record<string, string>, requireHtml: boolean) {
  const parsedDocs = new Map<string, ReturnType<typeof parseDocument>>()
  for (const pin of pins) {
    if (!pin.element) continue
    const file = pin.element.file
    if (!/\.html?$/i.test(file)) continue
    if (!Object.hasOwn(files, file)) {
      if (requireHtml) throw new Error('고정한 화면 요소의 HTML 파일을 찾을 수 없습니다.')
      continue
    }
    const selector = pin.element.selector.trim()
    if (!selector) continue
    let doc = parsedDocs.get(file)
    if (!doc) {
      doc = parseDocument(files[file], { recognizeSelfClosing: true, lowerCaseAttributeNames: false })
      parsedDocs.set(file, doc)
    }
    let matches: Tag[] = []
    try {
      matches = selectAll<AnyNode, Tag>(selector, doc.children)
    } catch {
      throw new Error('고정한 화면 요소의 선택자를 확인하세요.')
    }
    if (!matches.length) {
      throw new Error('고정한 화면 요소를 남겨 주세요. “' + selector.slice(0, 60) + '”')
    }
  }
}

export function requireSentences(pins: Constraint[], document: Artifact, original?: Artifact) {
  const phrases = pins
    .filter((pin) => pin.label === '문장')
    .map((pin) => normalizeWhitespace(pin.value))
    .filter(Boolean)
  if (!phrases.length) return
  const otherText = (a: Artifact) =>
    [a.title, a.summary, ...(a.table?.columns ?? []), ...(a.table?.rows.flat() ?? [])].map(
      normalizeWhitespace,
    )
  const before = original && visibleText(original.markdown)
  const after = visibleText(document.markdown)
  for (const phrase of phrases) {
    if (after.includes(phrase)) continue
    // Moving a pinned body sentence into the title or summary does not preserve it.
    if (original && !before?.includes(phrase)) {
      if (!otherText(original).some((value) => value.includes(phrase))) continue
      if (otherText(document).some((value) => value.includes(phrase))) continue
    }

    throw new Error('고정한 문장을 남겨 주세요. “' + phrase.slice(0, 60) + '”')
  }
}

function requireActiveRound(s: Workspace, roundId: string): Round {
  const current = activeRound(s)
  if (!current || current.id !== roundId) throw new Error('조합을 시작한 탐색을 다시 여세요.')
  return current
}

function validateTitle(title: string): string {
  const trimmed = title.trim()
  if (!trimmed || trimmed.length > 240 || title.includes('\0') || !title.isWellFormed())
    throw new Error('제목을 1~240자 이내로 입력해 주세요.')
  return trimmed
}

function resolveCrossRoundParents(
  s: Workspace,
  jobs: Job[],
  parentIds: string[],
  options: {
    strictSourceLimit?: boolean
    predicate?: (doc: Artifact) => boolean
    errorMessage?: string
  } = {},
): { parents: string[]; sources: Artifact['sources'] } {
  const parents = [...new Set(parentIds.filter(Boolean))]
  if (parents.length < 2 || parents.length > maxParents)
    throw new Error(options.errorMessage ?? '두 개 이상의 원문에서 조합할 항목을 골라 주세요.')
  const references = new Map<string, Artifact['sources'][number]>()
  for (const id of parents) {
    const c = byId(s, id)
    const doc = c && !c.rejected ? contentOf(c, jobs) : undefined
    if (!doc || (options.predicate && !options.predicate(doc)))
      throw new Error('조합할 수 있는 원문을 다시 선택하세요.')
    for (const source of doc.sources) {
      const key = JSON.stringify([source.url, source.title, source.quote])
      if (options.strictSourceLimit || references.size < maxSources) {
        references.set(key, source)
      }
    }
  }
  if (options.strictSourceLimit && references.size > maxSources)
    throw new Error('참고 자료가 60개를 넘습니다. 조합하는 원문 수를 줄이세요.')
  return { parents, sources: [...references.values()].slice(0, maxSources) }
}

function appendMixRound(
  s: Workspace,
  current: Round,
  parents: string[],
  format: Format,
  change: string,
  content: Artifact,
): Workspace {
  const round: Round = {
    id: uid(),
    createdAt: now(),
    action: 'mix',
    change,
    goal: current.goal,
    parents,
    format,
    strategy: 'single',
    blind: false,
    candidates: [{ id: uid(), angle: change, content }],
    pins: s.pins,
    decisions: s.decisions,
    context: s.context,
    excluded: s.excluded,
    uploads: [],
    urls: [],
    search: false,
  }
  return {
    ...s,
    rounds: [...s.rounds, round],
    active: round.id,
    selection: [],
    draft: '',
    completed: undefined,
    hypothesis: undefined,
  }
}

/** A manual composition has no model, build or dispatch. Only the source documents
 * that contributed to it are parents. The original comparison stays editable. */
export function composeDocument(
  s: Workspace,
  jobs: Job[],
  roundId: string,
  title: string,
  pieces: Piece[],
): Workspace {
  const current = requireActiveRound(s, roundId)
  if (!title.trim() || title.trim().length > 240 || pieces.some((piece) => !piece.text.trim()))
    throw new Error('제목과 각 문단의 내용을 확인하세요.')
  const markdown = pieces.map((piece) => piece.text).join('\n\n')
  if (
    markdown.length > bodyLimit ||
    markdown.includes('\0') ||
    title.includes('\0') ||
    !markdown.isWellFormed() ||
    !title.isWellFormed()
  )
    throw new Error('본문은 30만 자 이내로 작성하세요.')
  const { parents, sources } = resolveCrossRoundParents(
    s,
    jobs,
    pieces.map((piece) => piece.candidateId),
    {
      strictSourceLimit: true,
      errorMessage: '두 개 이상의 원문에서 문단을 골라 주세요.',
      predicate: (doc) =>
        !doc.table && !Object.keys(doc.files).length && Boolean(doc.summary.trim() || doc.markdown.trim()),
    },
  )
  const content: Artifact = {
    title: title.trim(),
    markdown,
    summary: '',
    parts: [],
    files: {},
    sources,
  }
  requireSentences(s.pins, content)
  return appendMixRound(s, current, parents, 'document', '문단 직접 조합', content)
}

/** Deterministic code file mixer across any rounds. */
export function composeCode(
  s: Workspace,
  jobs: Job[],
  roundId: string,
  title: string,
  files: CodePiece[],
): Workspace {
  const current = requireActiveRound(s, roundId)
  const cleanTitle = validateTitle(title)
  if (!Array.isArray(files) || files.length < 1 || files.length > maxFiles)
    throw new Error('조합할 코드는 1~180개 파일 이내여야 합니다.')
  const fileMap: Record<string, string> = {}
  for (const entry of files) {
    if (!safePathSchema.safeParse(entry.path).success)
      throw new Error('허용되지 않는 파일 경로입니다: ' + String(entry.path).slice(0, 120))
    if (Object.hasOwn(fileMap, entry.path)) throw new Error('같은 경로의 파일이 중복됐습니다: ' + entry.path)
    if (
      typeof entry.content !== 'string' ||
      !safeTextSchema.max(fileSizeLimit).safeParse(entry.content).success ||
      encoder.encode(entry.content).byteLength > fileSizeLimit
    )
      throw new Error('파일 크기는 1.5MB 이내의 올바른 텍스트여야 합니다: ' + entry.path)
    fileMap[entry.path] = entry.content
  }
  const { parents, sources } = resolveCrossRoundParents(
    s,
    jobs,
    files.map((entry) => entry.candidateId),
    { errorMessage: '두 개 이상의 원문에서 코드 파일을 골라 주세요.' },
  )
  const content: Artifact = {
    title: cleanTitle,
    summary: `${files.length}개 파일 직접 조합`,
    markdown: '',
    parts: [],
    files: fileMap,
    sources,
  }
  const haystacks = Object.entries(fileMap).flatMap(([path, text]) => {
    const norm = normalizeWhitespace(text)
    return /\.html?$/i.test(path) ? [norm, htmlVisibleText(text)] : [norm]
  })
  checkSentencePinsInText(s.pins, haystacks)
  checkElementPinsInFiles(s.pins, fileMap, false)
  return appendMixRound(s, current, parents, 'code', '코드 파일 직접 조합', content)
}

/** Deterministic table / decision matrix mixer across any rounds. */
export function composeTable(
  s: Workspace,
  jobs: Job[],
  roundId: string,
  title: string,
  table: Chart,
  parentIds: string[],
): Workspace {
  const current = requireActiveRound(s, roundId)
  const cleanTitle = validateTitle(title)
  const parsed = tableSchema.safeParse(table)
  if (!parsed.success) throw new Error('표 형식이 올바르지 않습니다. 열과 행의 개수를 확인하세요.')
  const validTable = parsed.data
  if (
    validTable.weights &&
    (validTable.weights.length > validTable.columns.length - 1 ||
      validTable.weights.some((w) => !Number.isFinite(w) || w < 0 || w > 1e6))
  )
    throw new Error('표의 가중치 개수와 값을 확인하세요.')
  const { parents, sources } = resolveCrossRoundParents(s, jobs, parentIds, {
    errorMessage: '두 개 이상의 원문에서 표 항목을 골라 주세요.',
  })
  const escapeCell = (value: string) => value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  const mdTable = [
    '| ' + validTable.columns.map(escapeCell).join(' | ') + ' |',
    '| ' + validTable.columns.map(() => '---').join(' | ') + ' |',
    ...validTable.rows.map((row) => '| ' + row.map(escapeCell).join(' | ') + ' |'),
  ].join('\n')
  const markdown = mdTable.length <= bodyLimit ? mdTable : ''
  const content: Artifact = {
    title: cleanTitle,
    summary: `${validTable.columns.length}열 · ${validTable.rows.length}행 직접 조합`,
    markdown,
    parts: [],
    files: {},
    sources,
    table: validTable,
  }
  const tableHaystacks = [
    ...(markdown ? [visibleText(markdown)] : []),
    normalizeWhitespace([...validTable.columns, ...validTable.rows.flat()].join(' ')),
  ]
  checkSentencePinsInText(s.pins, tableHaystacks)
  const format: Format = validTable.weights?.length ? 'decision' : 'data'
  return appendMixRound(s, current, parents, format, '표 직접 조합', content)
}

function nodeText(node: AnyNode): string {
  if (isText(node)) return node.data
  if (!isTag(node) || SKIP_HTML_TEXT_TAGS.has(node.name.toLowerCase())) return ''
  return node.children.map(nodeText).join(' ')
}

function firstHeadingText(node: Tag): string | undefined {
  const queue: AnyNode[] = [...node.children]
  while (queue.length) {
    const next = queue.shift()!
    if (!isTag(next)) continue
    const tag = next.name.toLowerCase()
    if (SKIP_HTML_TEXT_TAGS.has(tag)) continue
    if (/^h[1-6]$/.test(tag)) {
      const text = normalizeWhitespace(nodeText(next))
      if (text) return text.slice(0, 60)
    }
    queue.push(...next.children)
  }
  return undefined
}

function shouldUnwrapMain(node: Tag): boolean {
  if (node.name.toLowerCase() !== 'main' || Object.hasOwn(node.attribs, 'data-idk')) return false
  const hasDirectText = node.children.some((c) => isText(c) && c.data.trim().length > 0)
  if (hasDirectText) return false
  const tagChildren = node.children.filter(isTag)
  if (!tagChildren.length) return false
  return tagChildren.every(
    (child) => SEMANTIC_HTML_TAGS.has(child.name.toLowerCase()) || Object.hasOwn(child.attribs, 'data-idk'),
  )
}

/** Extract top-level semantic blocks (<header>, <nav>, <main>, <section>, <aside>, <footer>, or [data-idk]) cleanly. */
export function extractHtmlSections(html: string): HtmlSection[] {
  if (typeof html !== 'string' || !html.trim() || html.length > fileSizeLimit) return []
  const root = parseDocument(html, {
    withStartIndices: true,
    withEndIndices: true,
    recognizeSelfClosing: true,
    lowerCaseAttributeNames: false,
  })
  const findBody = (nodes: AnyNode[]): Tag | undefined => {
    for (const node of nodes) {
      if (!isTag(node)) continue
      const tag = node.name.toLowerCase()
      if (tag === 'body') return node
      if (tag === 'html') {
        const inner = findBody(node.children)
        if (inner) return inner
      }
    }
    return undefined
  }
  const body = findBody(root.children)
  const startNodes = body ? body.children : root.children
  const sections: HtmlSection[] = []
  const usedIds = new Set<string>()

  const uniqueSectionId = (raw: string) => {
    const base = raw || 'section'
    let candidate = base
    let suffix = 1
    while (usedIds.has(candidate)) candidate = `${base}-${++suffix}`
    usedIds.add(candidate)
    return candidate
  }

  const walk = (nodes: AnyNode[]) => {
    for (const node of nodes) {
      if (!isTag(node)) continue
      const tag = node.name.toLowerCase()
      if (IGNORED_HTML_CONTAINERS.has(tag)) continue
      const hasDataIdk = Object.hasOwn(node.attribs, 'data-idk')
      const isSemantic = SEMANTIC_HTML_TAGS.has(tag)
      if (shouldUnwrapMain(node)) {
        walk(node.children)
        continue
      }
      if (isSemantic || hasDataIdk) {
        if (node.startIndex == null || node.endIndex == null || node.endIndex < node.startIndex) continue
        const slice = html.slice(node.startIndex, node.endIndex + 1)
        const dataIdk = node.attribs['data-idk']?.trim()
        const attrId = node.attribs.id?.trim()
        const ariaLabel = node.attribs['aria-label']?.trim()
        const heading = firstHeadingText(node)
        const id = uniqueSectionId(dataIdk || attrId || `${tag}-${sections.length + 1}`)
        const label = (ariaLabel || heading || dataIdk || attrId || tag).slice(0, 80)
        sections.push({ id, label, html: slice, tag })
        continue
      }
      walk(node.children)
    }
  }

  walk(startNodes)
  return sections
}

function splitCssDeclarations(body: string): string[] {
  const decls: string[] = []
  let current = ''
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (quote) {
      current += ch
      if (ch === '\\' && i + 1 < body.length) {
        current += body[++i]
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === '(') {
      depth++
      current += ch
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1)
      current += ch
    } else if (ch === ';' && depth === 0) {
      if (current.trim()) decls.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) decls.push(current.trim())
  return decls
}

/** Extract :root { ... } CSS custom property declarations from <style> blocks. */
export function extractCssTokenBlock(html: string): string | undefined {
  if (typeof html !== 'string' || !html.trim() || html.length > fileSizeLimit) return undefined
  const root = parseDocument(html, { recognizeSelfClosing: true, lowerCaseAttributeNames: false })
  const cssBlocks: string[] = []
  const collectStyles = (nodes: AnyNode[]) => {
    for (const node of nodes) {
      if (!isTag(node)) continue
      const tag = node.name.toLowerCase()
      if (tag === 'style') {
        const text = node.children
          .filter(isText)
          .map((t) => t.data)
          .join('')
        if (text) cssBlocks.push(text)
        continue
      }
      if (tag !== 'script' && tag !== 'template') collectStyles(node.children)
    }
  }
  collectStyles(root.children)
  if (!cssBlocks.length) return undefined

  const tokens = new Map<string, string>()
  const rootBlockRe = /(?:^|[}\s;,]):root(?:\s*,\s*[^{]+)?\s*\{([^{}]*)\}/g
  for (const rawCss of cssBlocks) {
    const cleaned = rawCss.replace(/\/\*[\s\S]*?\*\//g, '')
    let match: RegExpExecArray | null
    while ((match = rootBlockRe.exec(cleaned)) !== null) {
      const body = match[1]
      for (const decl of splitCssDeclarations(body)) {
        const colon = decl.indexOf(':')
        if (colon === -1) continue
        const prop = decl.slice(0, colon).trim()
        const value = decl.slice(colon + 1).trim()
        if (!/^--[\w-]+$/.test(prop) || !value || /<\/style/i.test(value)) continue
        tokens.set(prop, value)
      }
    }
  }
  if (!tokens.size) return undefined
  const lines = [...tokens.entries()].map(([prop, value]) => `  ${prop}: ${value};`)
  return `:root {\n${lines.join('\n')}\n}`
}

/** Deterministic HTML prototype mixer across any rounds. */
export function composeHtml(
  s: Workspace,
  jobs: Job[],
  roundId: string,
  title: string,
  html: string,
  parentIds: string[],
): Workspace {
  const current = requireActiveRound(s, roundId)
  const cleanTitle = validateTitle(title)
  if (
    typeof html !== 'string' ||
    !html.trim() ||
    !safeTextSchema.max(fileSizeLimit).safeParse(html).success ||
    encoder.encode(html).byteLength > fileSizeLimit
  )
    throw new Error('HTML은 1.5MB 이내의 올바른 문서여야 합니다.')
  const { parents, sources } = resolveCrossRoundParents(s, jobs, parentIds, {
    errorMessage: '두 개 이상의 원문에서 화면 요소를 골라 주세요.',
  })
  const content: Artifact = {
    title: cleanTitle,
    summary: '화면 섹션 직접 조합',
    markdown: '',
    parts: [],
    files: { 'index.html': html },
    sources,
  }
  checkSentencePinsInText(s.pins, [htmlVisibleText(html)])
  checkElementPinsInFiles(s.pins, content.files, true)
  return appendMixRound(s, current, parents, 'prototype', '화면 직접 조합', content)
}

/** Deterministic slide deck mixer across any rounds. */
export function composeSlides(
  s: Workspace,
  jobs: Job[],
  roundId: string,
  title: string,
  slides: SlidePiece[],
): Workspace {
  const current = requireActiveRound(s, roundId)
  const cleanTitle = validateTitle(title)
  if (!Array.isArray(slides) || slides.length < 1 || slides.length > maxSlides)
    throw new Error('슬라이드는 1~60장 이내로 조합해 주세요.')
  const parsedSlides: SlideItem[] = []
  const seenIds = new Set<string>()
  for (const entry of slides) {
    const parsed = slideSchema.safeParse(entry.slide)
    if (!parsed.success) throw new Error('슬라이드 형식이 올바르지 않습니다.')
    if (seenIds.has(parsed.data.id)) throw new Error('슬라이드 식별자가 중복됐습니다: ' + parsed.data.id)
    seenIds.add(parsed.data.id)
    parsedSlides.push(parsed.data)
  }
  const { parents, sources } = resolveCrossRoundParents(
    s,
    jobs,
    slides.map((entry) => entry.candidateId),
    { errorMessage: '두 개 이상의 원문에서 슬라이드를 골라 주세요.' },
  )
  const rawOutline = parsedSlides
    .map((slide, idx) => {
      const heading = `## ${idx + 1}. ${slide.title.trim() || '슬라이드 ' + (idx + 1)}`
      return [heading, slide.body.trim()].filter(Boolean).join('\n\n')
    })
    .join('\n\n---\n\n')
  const markdown = rawOutline.length <= bodyLimit ? rawOutline : rawOutline.slice(0, bodyLimit).toWellFormed()
  const content: Artifact = {
    title: cleanTitle,
    summary: `슬라이드 ${parsedSlides.length}장 직접 조합`,
    markdown,
    parts: [],
    files: {},
    sources,
    slides: parsedSlides,
  }
  const slideHaystacks = [
    visibleText(markdown),
    ...parsedSlides.flatMap((slide) => [
      normalizeWhitespace(slide.title),
      visibleText(slide.body),
      normalizeWhitespace(slide.body),
    ]),
  ]
  checkSentencePinsInText(s.pins, slideHaystacks)
  return appendMixRound(s, current, parents, 'slide', '슬라이드 직접 조합', content)
}

const MERMAID_HEADER_RE =
  /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|mindmap|timeline|sankey-beta|xychart-beta|block-beta|packet-beta|kanban|architecture-beta|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment)\b/i

/** Extract logical blocks (header, subgraphs, comment sections, statement groups) from Mermaid code. */
export function extractMermaidBlocks(code: string): DiagramBlock[] {
  if (typeof code !== 'string' || !code.trim() || code.length > diagramLimit) return []
  const lines = code.replace(/\r\n?/g, '\n').split('\n')
  const blocks: DiagramBlock[] = []
  let seq = 0
  let i = 0

  // Skip leading blank/comment lines before header (preserve frontmatter/init directives with header)
  const leading: string[] = []
  while (i < lines.length && (!lines[i].trim() || /^\s*%%/.test(lines[i]))) {
    if (lines[i].trim()) leading.push(lines[i])
    i++
  }
  if (i < lines.length && MERMAID_HEADER_RE.test(lines[i].trim())) {
    const headerLines = [...leading, lines[i]]
    const headerLabel = lines[i].trim().slice(0, 48)
    blocks.push({
      id: `block-${++seq}`,
      label: `선언 · ${headerLabel}`,
      kind: 'header',
      code: headerLines.join('\n').trimEnd(),
    })
    i++
  } else {
    i = 0
  }

  let currentLines: string[] = []
  let currentLabel = ''
  let currentKind: DiagramBlock['kind'] = 'block'

  const flush = () => {
    const joined = currentLines.join('\n').trim()
    if (!joined) {
      currentLines = []
      currentLabel = ''
      currentKind = 'block'
      return
    }
    const firstNonEmpty =
      currentLines
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('%%'))
        ?.slice(0, 44) ?? joined.slice(0, 44)
    blocks.push({
      id: `block-${++seq}`,
      label: currentLabel || firstNonEmpty || `블록 ${seq}`,
      kind: currentKind,
      code: currentLines.join('\n').trimEnd(),
    })
    currentLines = []
    currentLabel = ''
    currentKind = 'block'
  }

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      flush()
      i++
      continue
    }

    // Group `subgraph ... end` (supporting nested subgraphs)
    if (/^subgraph\b/i.test(trimmed)) {
      flush()
      const subLines = [line]
      const rawTitle = trimmed.replace(/^subgraph\s*/i, '').trim()
      const bracketTitle = rawTitle.match(/\[([^\]]+)\]/)?.[1] ?? rawTitle.replace(/^["']|["']$/g, '')
      let depth = 1
      i++
      while (i < lines.length && depth > 0) {
        const next = lines[i]
        const nextTrim = next.trim()
        if (/^subgraph\b/i.test(nextTrim)) depth++
        else if (/^end\b/i.test(nextTrim)) depth--
        subLines.push(next)
        i++
      }
      blocks.push({
        id: `block-${++seq}`,
        label: `서브그래프 · ${(bracketTitle || `그룹 ${seq}`).slice(0, 42)}`,
        kind: 'subgraph',
        code: subLines.join('\n').trimEnd(),
      })
      continue
    }

    // Comment-headed section `%% ...` starts a new logical section
    if (/^%%(?!\{)/.test(trimmed)) {
      if (currentLines.length) flush()
      const title = trimmed.replace(/^%+\s*/, '').trim()
      currentKind = 'section'
      currentLabel = title ? `구간 · ${title.slice(0, 42)}` : ''
      currentLines.push(line)
      i++
      continue
    }

    currentLines.push(line)
    i++
  }
  flush()

  if (!blocks.length && code.trim()) {
    blocks.push({
      id: 'block-1',
      label: '전체 다이어그램',
      kind: 'block',
      code: code.trim(),
    })
  }
  return blocks
}

/** Deterministic diagram (Mermaid/SVG) mixer across any rounds. */
export function composeDiagram(
  s: Workspace,
  jobs: Job[],
  roundId: string,
  title: string,
  code: string,
  parentIds: string[],
  kind: 'mermaid' | 'svg' = 'mermaid',
): Workspace {
  const current = requireActiveRound(s, roundId)
  const cleanTitle = validateTitle(title)
  const cleanCode = typeof code === 'string' ? code.trim() : ''
  if (
    !cleanCode ||
    !safeTextSchema.max(diagramLimit).safeParse(cleanCode).success ||
    encoder.encode(cleanCode).byteLength > diagramLimit
  )
    throw new Error('다이어그램 코드는 200KB 이내의 올바른 텍스트여야 합니다.')
  const { parents, sources } = resolveCrossRoundParents(s, jobs, parentIds, {
    predicate: (doc) => Boolean(doc.diagram?.code.trim()),
    errorMessage: '두 개 이상의 다이어그램 원문에서 요소를 골라 주세요.',
  })
  const fence = kind === 'mermaid' ? '```mermaid\n' + cleanCode + '\n```' : ''
  const content: Artifact = {
    title: cleanTitle,
    summary: '다이어그램 직접 조합',
    markdown: fence,
    parts: [],
    files: {},
    sources,
    diagram: { kind, code: cleanCode },
  }
  checkSentencePinsInText(s.pins, [normalizeWhitespace(cleanTitle), normalizeWhitespace(cleanCode)])
  return appendMixRound(s, current, parents, 'diagram', '다이어그램 직접 조합', content)
}

export type AppNodePiece = { candidateId: string; node: A2UINode }
export type BindConflictStrategy = 'prefer_left' | 'prefer_right' | 'namespace'

/** Flatten top-level or nested A2UI nodes into a map keyed by node ID. */
export function indexA2UINodes(
  nodes: readonly A2UINode[],
  out = new Map<string, A2UINode>(),
): Map<string, A2UINode> {
  for (const node of nodes) {
    out.set(node.id, node)
    if (node.children?.length) indexA2UINodes(node.children, out)
  }
  return out
}

function collectBindPaths(nodes: readonly A2UINode[], out = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.bind) out.add(node.bind)
    if (node.children?.length) collectBindPaths(node.children, out)
  }
  return out
}

function prefixBinds(node: A2UINode, prefix: string): A2UINode {
  const nextBind = node.bind ? `/${prefix}${node.bind}` : undefined
  return {
    ...node,
    ...(nextBind ? { bind: nextBind } : {}),
    ...(node.children?.length ? { children: node.children.map((c) => prefixBinds(c, prefix)) } : {}),
  }
}

function renameNodeIds(node: A2UINode, used: Set<string>, suffix: string): A2UINode {
  let id = node.id
  if (used.has(id)) {
    let n = 1
    while (used.has(`${id}-${suffix}-${n}`)) n++
    id = `${id}-${suffix}-${n}`
  }
  used.add(id)
  return {
    ...node,
    id,
    ...(node.children?.length ? { children: node.children.map((c) => renameNodeIds(c, used, suffix)) } : {}),
  }
}

function readPointerValue(model: Record<string, unknown>, pointer: string): unknown {
  const parts = pointer.split('/').slice(1).filter(Boolean)
  let cur: unknown = model
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur) || !Object.hasOwn(cur, part)) return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

function writePointerValue(model: Record<string, unknown>, pointer: string, value: unknown) {
  const parts = pointer.split('/').slice(1).filter(Boolean)
  if (!parts.length) return
  let cur: Record<string, unknown> = model
  for (const part of parts.slice(0, -1)) {
    if (['__proto__', 'prototype', 'constructor'].includes(part)) return
    const existing = Object.hasOwn(cur, part) ? cur[part] : undefined
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      cur[part] = {}
    }
    cur = cur[part] as Record<string, unknown>
  }
  const leaf = parts.at(-1)!
  if (['__proto__', 'prototype', 'constructor'].includes(leaf)) return
  cur[leaf] = structuredClone(value)
}

/** Deterministic A2UI app composer across rounds (0 LLM calls) with bind-path conflict handling. */
export function composeApp(
  s: Workspace,
  jobs: Job[],
  roundId: string,
  title: string,
  pieces: AppNodePiece[],
  conflictStrategy: BindConflictStrategy = 'prefer_left',
): Workspace {
  const current = requireActiveRound(s, roundId)
  const cleanTitle = validateTitle(title)
  if (!Array.isArray(pieces) || pieces.length < 1 || pieces.length > 400) {
    throw new Error('조합할 앱 컴포넌트는 1~400개 이내여야 합니다.')
  }
  const { parents, sources } = resolveCrossRoundParents(
    s,
    jobs,
    pieces.map((p) => p.candidateId),
    {
      predicate: (doc) => doc.app?.mode === 'a2ui',
      errorMessage: '두 개 이상의 선언적 앱(A2UI) 원문에서 컴포넌트를 골라 주세요.',
    },
  )
  const modelByCandidate = new Map<string, Record<string, unknown>>()
  for (const pid of parents) {
    const c = byId(s, pid)
    const doc = c && !c.rejected ? contentOf(c, jobs) : undefined
    if (doc?.app?.mode === 'a2ui') modelByCandidate.set(pid, doc.app.dataModel)
  }

  const usedIds = new Set<string>()
  const mergedModel: Record<string, unknown> = {}
  const seenBinds = new Map<string, { candidateId: string; value: unknown }>()
  const rootChildren: A2UINode[] = []

  const nsMap = new Map<string, string>()
  parents.forEach((pid, idx) => {
    nsMap.set(pid, `s${idx + 1}`)
  })

  for (const piece of pieces) {
    const sourceModel = modelByCandidate.get(piece.candidateId) ?? {}
    const binds = collectBindPaths([piece.node])
    let nextNode = structuredClone(piece.node)
    const ns = nsMap.get(piece.candidateId) ?? 'src'

    let needsPrefix = false
    for (const bind of binds) {
      const incoming = readPointerValue(sourceModel, bind)
      const existing = seenBinds.get(bind)
      if (!existing) {
        seenBinds.set(bind, { candidateId: piece.candidateId, value: incoming })
        if (incoming !== undefined) writePointerValue(mergedModel, bind, incoming)
      } else if (
        existing.candidateId !== piece.candidateId &&
        JSON.stringify(existing.value) !== JSON.stringify(incoming)
      ) {
        if (conflictStrategy === 'prefer_right') {
          if (incoming !== undefined) writePointerValue(mergedModel, bind, incoming)
          seenBinds.set(bind, { candidateId: piece.candidateId, value: incoming })
        } else if (conflictStrategy === 'namespace') {
          needsPrefix = true
          if (incoming !== undefined) writePointerValue(mergedModel, `/${ns}${bind}`, incoming)
        }
      }
    }
    if (needsPrefix) nextNode = prefixBinds(nextNode, ns)
    nextNode = renameNodeIds(nextNode, usedIds, ns)
    rootChildren.push(nextNode)
  }

  const rootId = usedIds.has('idk-root') ? `idk-root-${Date.now().toString(36)}` : 'idk-root'
  const appDoc: A2UIDocument = {
    mode: 'a2ui',
    catalogVersion: '1.0',
    rootId,
    nodes: [
      {
        id: rootId,
        type: 'Column',
        props: { gap: 'md' },
        children: rootChildren,
      },
    ],
    dataModel: mergedModel,
  }
  const validated = a2uiDocumentSchema.safeParse(appDoc)
  if (!validated.success) {
    throw new Error('조합된 A2UI 앱 구조가 규격을 초과했거나 올바르지 않습니다.')
  }

  // Enforce pinned appNodeId invariants before accepting composition.
  const nodeIndex = indexA2UINodes(validated.data.nodes)
  for (const p of s.pins) {
    const pinnedNodeId = p.element?.appNodeId
    if (!pinnedNodeId) continue
    if (!nodeIndex.has(pinnedNodeId)) {
      throw new Error('고정한 앱 컴포넌트를 남겨 주세요. “' + pinnedNodeId.slice(0, 60) + '”')
    }
  }

  const content: Artifact = {
    title: cleanTitle,
    summary: `앱 컴포넌트 ${rootChildren.length}개 직접 조합`,
    markdown: '',
    parts: [],
    files: {},
    sources,
    app: validated.data,
  }
  return appendMixRound(s, current, parents, 'app', '앱 직접 조합', content)
}
