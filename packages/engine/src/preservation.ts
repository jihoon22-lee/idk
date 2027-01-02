import { createHash } from 'node:crypto'
import { selectAll } from 'css-select'
import { isTag, isText, type Element as Tag } from 'domhandler'
import { parseDocument } from 'htmlparser2'
import { normalizeWhitespace, visibleText } from './markdown.ts'
import type { A2UINode, Artifact, ElementPin, Generation, PinStatus } from '@idk/contracts'

function findA2UINode(nodes: readonly A2UINode[], nodeId: string): A2UINode | undefined {
  for (const node of nodes) {
    if (node.id === nodeId) return node
    if (node.children?.length) {
      const hit = findA2UINode(node.children, nodeId)
      if (hit) return hit
    }
  }
  return undefined
}

type Files = Record<string, string>
const maxFile = 1_500_000
const maxMarkdown = 300_000
const maxOutput = 12 * 1024 ** 2
const asset =
  /data:image\/[\w.+-]{1,64}(?:;[\w.-]{1,32}=[\w.+-]{1,64}){0,8};base64,([a-z0-9+/_-]+(?:\r?\n[ \t]*[a-z0-9+/_-]+)*={0,2})/gi
const reference = /idk-asset:[\w-]+/g

function checkSize(ok: boolean) {
  if (!ok)
    throw new Error(
      '보존할 파일, 이미지 또는 고정 항목의 수나 크기가 너무 큽니다. 범위를 줄여 다시 시도하세요.',
    )
}

function mapFiles(files: Files, transform: (value: string) => string): Files {
  const entries = Object.entries(files)
  checkSize(entries.length <= 180)
  return Object.fromEntries(
    entries.map(([name, value]) => {
      checkSize(value.length <= maxFile)
      const result = transform(value)
      checkSize(result.length <= maxFile)
      return [name, result]
    }),
  )
}

// Only transform fields sent as content. Routing, file names and IDs must stay unchanged.
function mapMaterial(g: Generation, files: Files, transform: (value: string) => string) {
  return {
    generation: {
      ...g,
      goal: transform(g.goal),
      change: transform(g.change),
      angle: transform(g.angle),
      decisions: g.decisions.map(transform),
      excluded: g.excluded.map(transform),
      context: g.context.map(transform),
      pins: g.pins.map((p) => ({
        ...p,
        value: transform(p.value),
        ...(p.element ? { element: { ...p.element, html: transform(p.element.html) } } : {}),
      })),
      parents: g.parents.map((p) => ({
        ...p,
        title: transform(p.title),
        summary: transform(p.summary),
        markdown: transform(p.markdown),
        files: mapFiles(p.files, transform),
        ...(p.table
          ? {
              table: {
                ...p.table,
                columns: p.table.columns.map(transform),
                rows: p.table.rows.map((row) => row.map(transform)),
              },
            }
          : {}),
        ...(p.sources
          ? {
              sources: p.sources.map((s) => ({
                ...s,
                title: transform(s.title),
                ...(s.quote ? { quote: transform(s.quote) } : {}),
              })),
            }
          : {}),
        ...(p.media
          ? {
              media: p.media.map((m) => ({
                ...m,
                src: transform(m.src),
                alt: transform(m.alt),
              })),
            }
          : {}),
        ...(p.diagram
          ? {
              diagram: {
                ...p.diagram,
                code: transform(p.diagram.code),
              },
            }
          : {}),
        ...(p.slides
          ? {
              slides: p.slides.map((s) => ({
                ...s,
                title: transform(s.title),
                body: transform(s.body),
                ...(s.notes !== undefined ? { notes: transform(s.notes) } : {}),
                ...(s.visual !== undefined ? { visual: transform(s.visual) } : {}),
              })),
            }
          : {}),
      })),
    },
    files: mapFiles(files, transform),
  }
}

function visitMaterial(g: Generation, files: Files, visit: (value: string) => void) {
  visit(g.goal)
  visit(g.change)
  visit(g.angle)
  for (const d of g.decisions) visit(d)
  for (const e of g.excluded) visit(e)
  for (const c of g.context) visit(c)
  for (const p of g.pins) {
    visit(p.value)
    if (p.element) visit(p.element.html)
  }
  for (const p of g.parents) {
    visit(p.title)
    visit(p.summary)
    visit(p.markdown)
    const parentFiles = Object.values(p.files)
    checkSize(parentFiles.length <= 180)
    for (const v of parentFiles) {
      checkSize(v.length <= maxFile)
      visit(v)
    }
    if (p.table) {
      for (const col of p.table.columns) visit(col)
      for (const row of p.table.rows) for (const cell of row) visit(cell)
    }
    if (p.sources) {
      for (const s of p.sources) {
        visit(s.title)
        if (s.quote) visit(s.quote)
      }
    }
    if (p.media) {
      for (const m of p.media) {
        visit(m.src)
        visit(m.alt)
      }
    }
    if (p.diagram) {
      visit(p.diagram.code)
    }
    if (p.slides) {
      for (const s of p.slides) {
        visit(s.title)
        visit(s.body)
        if (s.notes !== undefined) visit(s.notes)
        if (s.visual !== undefined) visit(s.visual)
      }
    }
  }
  const extraFiles = Object.values(files)
  checkSize(extraFiles.length <= 180)
  for (const v of extraFiles) {
    checkSize(v.length <= maxFile)
    visit(v)
  }
}

/** Each generation keeps its own reversible map. Tokens in the original text are reserved. */
export function prepareMaterial(
  g: Generation,
  files: Files,
): {
  generation: Generation
  files: Files
  restore: (a: Artifact) => Artifact
} {
  checkSize(g.parents.length <= 6 && g.pins.length <= 50)
  let bytes = 0
  const reserved = new Set<string>()
  let hasDataAsset = false
  visitMaterial(g, files, (value) => {
    bytes += Buffer.byteLength(value)
    checkSize(bytes <= 2 * maxOutput)
    if (value.includes('idk-asset:')) {
      for (const match of value.matchAll(reference)) {
        reserved.add(match[0])
        checkSize(reserved.size <= 4096)
      }
    }
    if (!hasDataAsset && /data:image\//i.test(value)) hasDataAsset = true
  })
  const aliases = new Map<string, string>()
  const originals = new Map<string, string>()
  const prepared = hasDataAsset
    ? mapMaterial(g, files, (text) =>
        /data:image\//i.test(text)
          ? text.replace(asset, (uri, data: string) => {
              if (data.length < 256) return uri
              const cached = aliases.get(uri)
              if (cached) return cached
              checkSize(aliases.size < 1024)
              const base = 'idk-asset:' + createHash('sha256').update(uri).digest('hex').slice(0, 24)
              let marker = base
              let suffix = 0
              while (reserved.has(marker) || originals.has(marker)) marker = base + '-' + ++suffix
              aliases.set(uri, marker)
              originals.set(marker, uri)
              return marker
            })
          : text,
      )
    : { generation: g, files }
  function restore(a: Artifact): Artifact {
    let total = 0
    // Count expansions before allocating them. A model may repeat one marker thousands of times.
    const recover = (text: string, limit: number) => {
      let size = text.length
      total += Buffer.byteLength(text)
      checkSize(size <= limit && total <= maxOutput)
      return text.replace(reference, (token) => {
        if (reserved.has(token)) return token
        const original = originals.get(token)
        if (!original)
          throw new Error(
            '원본을 찾을 수 없는 이미지 식별자가 있어 결과를 보류했습니다. 이미지를 확인하고 다시 시도하세요.',
          )
        const extra = original.length - token.length
        total += extra
        size += extra
        checkSize(size <= limit && total <= maxOutput)
        return original
      })
    }
    return {
      ...a,
      title: recover(a.title, maxMarkdown),
      summary: recover(a.summary, maxMarkdown),
      markdown: recover(a.markdown, maxMarkdown),
      ...(a.assumption !== undefined ? { assumption: recover(a.assumption, maxMarkdown) } : {}),
      parts: a.parts.map((part) => ({
        ...part,
        label: recover(part.label, maxMarkdown),
        value: recover(part.value, maxMarkdown),
      })),
      ...(a.table
        ? {
            table: {
              ...a.table,
              columns: a.table.columns.map((col) => recover(col, maxMarkdown)),
              rows: a.table.rows.map((row) => row.map((cell) => recover(cell, maxMarkdown))),
            },
          }
        : {}),
      ...(a.media
        ? {
            media: a.media.map((m) => ({
              ...m,
              src: recover(m.src, maxFile),
              alt: recover(m.alt, maxMarkdown),
            })),
          }
        : {}),
      ...(a.diagram
        ? {
            diagram: {
              ...a.diagram,
              code: recover(a.diagram.code, maxFile),
            },
          }
        : {}),
      ...(a.slides
        ? {
            slides: a.slides.map((s) => ({
              ...s,
              title: recover(s.title, maxMarkdown),
              body: recover(s.body, maxMarkdown),
              ...(s.notes !== undefined ? { notes: recover(s.notes, maxMarkdown) } : {}),
              ...(s.visual !== undefined ? { visual: recover(s.visual, maxFile) } : {}),
            })),
          }
        : {}),
      files: mapFiles(a.files, (v) => recover(v, maxFile)),
    }
  }
  return { ...prepared, restore }
}

type Root = ReturnType<typeof parseDocument>
type Node = Root['children'][number]
type Document = { source: string; root: Root }
type Patch = { start: number; end: number; text: string }
type Target = { selector: string; snapshot: Document; tag: Tag }
const omitted = new Set(['script', 'style', 'textarea', 'object', 'iframe'])
const standalone = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])
const isAssetRef = (value: string) => /^idk-asset:[\w-]+$/.test(value)
const runtimeAttribute = (key: string, value: string, tagName?: string) =>
  /^on|^value$/i.test(key) ||
  (/^src/i.test(key) && !(tagName === 'img' && /^src$/i.test(key) && isAssetRef(value))) ||
  value.length > 1024

function hold(reason: string): never {
  throw new Error('고정한 항목을 확인하지 못해 결과를 보류했습니다. ' + reason)
}

function parse(source: string): Document {
  checkSize(source.length <= maxFile)
  // Refuse very large or deeply nested markup before recursive selector traversal.
  let starts = 0
  for (let i = source.indexOf('<'); i !== -1; i = source.indexOf('<', i + 1)) checkSize(++starts <= 50_000)
  const root = parseDocument(source, {
    withStartIndices: true,
    withEndIndices: true,
    recognizeSelfClosing: true,
    lowerCaseAttributeNames: false,
  })
  const visit = (children: Node[], level: number) => {
    checkSize(level <= 100)
    for (const node of children) if (isTag(node)) visit(node.children, level + 1)
  }
  visit(root.children, 0)
  return { source, root }
}

function target(pin: ElementPin): Target {
  const selector = pin.selector.trim()
  checkSize(selector.length <= 1200 && pin.html.length <= 30_000)
  // The preview emits escaped IDs, data attributes and direct nth-child paths.
  // Exclude alternate selectors and relational pseudo-classes for an unambiguous target.
  const base = selector.replace(/\\[^\r\n]/g, 'x').replace(/:nth-child\([1-9]\d{0,5}\)/g, '')
  if (!base || /[\0\r\n:(),+*~]/.test(base) || base.split('>').length > 64)
    hold('요소의 선택자를 다시 지정해 주세요.')
  const snapshot = parse(pin.html.trim())
  const [tag] = snapshot.root.children
  if (
    !tag ||
    !isTag(tag) ||
    snapshot.root.children.length !== 1 ||
    omitted.has(tag.name) ||
    tag.startIndex !== 0 ||
    tag.endIndex !== snapshot.source.length - 1
  )
    hold('선택한 요소가 잘렸거나 하나의 HTML 요소가 아닙니다. 더 작은 요소를 고정하세요.')
  return { selector, snapshot, tag }
}

function selected(doc: Document, selector: string) {
  let matches: Tag[]
  try {
    matches = selectAll<Node, Tag>(selector, doc.root.children)
  } catch {
    hold('요소의 선택자를 다시 지정해 주세요.')
  }
  if (matches.length > 1) hold('같은 선택자에 여러 요소가 있습니다. 고유한 요소를 지정해 주세요.')
  if (matches.length || !selector.startsWith('body:nth-child(2) > ')) return matches[0]

  // A browser can insert html/head/body around a fragment. Walk the exact path
  // captured by the picker while retaining the real offsets of the source nodes.
  const first = selectAll<Node, Tag>('body', doc.root.children)
  if (first.length > 1) hold('HTML 본문이 여러 개입니다.')
  let scope = first[0] ?? selectAll<Node, Tag>('html', doc.root.children)[0] ?? doc.root
  let implicit = !first.length
  for (const step of selector.split(' > ').slice(1)) {
    const part = /^([\w-]+):nth-child\(([1-9]\d*)\)$/.exec(step)
    if (!part) return
    const entries = scope.children.filter(isTag)
    let i = 0
    if (implicit) {
      while (entries[i] && /^(?:head|base|link|meta|title|script|style|template)$/.test(entries[i].name)) i++
      implicit = false
    }
    const next = entries[i + Number(part[2]) - 1]
    if (!next || next.name !== part[1]) return
    scope = next
  }
  return scope
}

// Preview snapshots omit executable controls and large attributes. Never overwrite
// these with a sanitized copy, nor import executable code from a pin.
function children(tag: Tag) {
  return tag.children.filter((n) =>
    isTag(n) ? !omitted.has(n.name) : isText(n) && !/^\s*\n\s*$/.test(n.data),
  )
}
const bound = /^(?:id|data-.+|name|for|href|action|formaction|xlink:href)$/i
function carriesBehavior(node: Node): boolean {
  if (!isTag(node)) return false
  return (
    omitted.has(node.name) ||
    Object.entries(node.attribs).some(([k, v]) => runtimeAttribute(k, v, node.name) || bound.test(k)) ||
    node.children.some(carriesBehavior)
  )
}
function bounds(source: string, tag: Tag) {
  const start = tag.startIndex!,
    end = tag.endIndex! + 1
  if (
    tag.startIndex === null ||
    tag.endIndex === null ||
    end > source.length ||
    source[start] !== '<' ||
    source[end - 1] !== '>'
  )
    hold('HTML의 경계가 불분명합니다. 요소의 닫는 태그를 확인하세요.')
  if (standalone.has(tag.name) || source[end - 2] === '/') return { start, open: end, close: end }
  const close = source.lastIndexOf('</', end - 1)
  const open = tag.children[0]?.startIndex ?? close
  if (
    open <= start ||
    close < open ||
    source[open - 1] !== '>' ||
    source
      .slice(close + 2, end - 1)
      .trim()
      .toLowerCase() !== tag.name
  )
    hold('HTML 태그가 닫히지 않았거나 여러 요소가 겹쳐 있습니다.')
  return { start, open, close }
}

function fix(doc: Document, live: Tag, pin: Document, want: Tag, patches: Patch[]) {
  if (live.name !== want.name) hold('요소 종류가 바뀌었습니다. 원본과 새 화면을 비교해 주세요.')
  const here = bounds(doc.source, live),
    there = bounds(pin.source, want)
  const attrs = Object.entries(want.attribs).filter(([k, v]) => !runtimeAttribute(k, v, want.name))
  const current = Object.entries(live.attribs)
  const keep = (k: string, v: string) =>
    runtimeAttribute(k, v, live.name) || (bound.test(k) && !Object.hasOwn(want.attribs, k))
  const changed =
    attrs.some(([k, v]) => live.attribs[k] !== v) ||
    current.some(([k, v]) => !keep(k, v) && !Object.hasOwn(want.attribs, k))
  if (changed) {
    if (
      attrs.some(
        ([k, v]) =>
          bound.test(k) &&
          live.attribs[k] !== v &&
          (Object.hasOwn(live.attribs, k) || /^(?:href|action|formaction|xlink:href)$/i.test(k)),
      )
    )
      hold('요소에 연결된 동작이나 식별자가 바뀌어 안전하게 복원할 수 없습니다.')
    const visible = new Set(attrs.map(([key]) => key))
    const runtime = current.filter(([k, v]) => keep(k, v) && !visible.has(k))
    const escaped = [...attrs, ...runtime]
      .map(([k, v]) => {
        if (!/^[\w.:-]+$/.test(k)) hold('이 속성의 원문을 확인할 수 없습니다.')
        return (
          ' ' + k + '="' + v.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;') + '"'
        )
      })
      .join('')
    patches.push({
      start: here.start,
      end: here.open,
      text: '<' + want.name + escaped + (doc.source[here.open - 2] === '/' ? '/>' : '>'),
    })
  }
  const before = children(live),
    after = children(want)
  const sameShape =
    before.length === after.length &&
    before.every((n, i) => {
      const next = after[i]
      return isTag(n) ? isTag(next) && n.name === next.name : isText(next)
    })
  if (!sameShape) {
    if (live.children.some(carriesBehavior) || want.children.some(carriesBehavior))
      hold('내부 구조가 바뀌어 기존 동작을 유지한 채 복원할 수 없습니다. 더 작은 요소를 선택하세요.')
    patches.push({ start: here.open, end: here.close, text: pin.source.slice(there.open, there.close) })
    return
  }
  for (let i = 0; i < before.length; i++) {
    const current = before[i],
      expected = after[i]
    if (isTag(current) && isTag(expected)) fix(doc, current, pin, expected, patches)
    else if (isText(current) && isText(expected) && current.data !== expected.data) {
      patches.push({
        start: current.startIndex!,
        end: current.endIndex! + 1,
        text: pin.source.slice(expected.startIndex!, expected.endIndex! + 1),
      })
    }
  }
}

function apply(source: string, patches: Patch[]) {
  const chunks: string[] = []
  let offset = 0
  for (const patch of patches.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (patch.start < offset) {
      if (patch.end <= offset) continue // The containing pin will be checked again below.
      hold('고정한 요소의 복원 범위가 겹칩니다.')
    }
    chunks.push(source.slice(offset, patch.start), patch.text)
    offset = patch.end
  }
  chunks.push(source.slice(offset))
  checkSize(chunks.reduce((n, v) => n + v.length, 0) <= maxFile)
  return chunks.join('')
}

function dynamicOnly(nodes: Tag[]) {
  return !nodes.some(
    (n) =>
      !omitted.has(n.name) &&
      n.name !== 'title' &&
      n.name !== 'noscript' &&
      (['img', 'input', 'button', 'a', 'video', 'canvas', 'select'].includes(n.name) ||
        n.children.some((c) => isText(c) && c.data.trim())),
  )
}

const MAX_RUNTIME_CHECKS = 24
const MAX_CHECK_SELECTOR = 500
const MAX_CHECK_TEXT = 200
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
const SKIP_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'object', 'iframe'])

function cleanCheckPrefix(raw: string, max: number): string {
  const compact = raw.replace(/\0/g, '').replace(/\s+/g, ' ').trim()
  const clipped = compact.length > max ? compact.slice(0, max).trimEnd() : compact
  return clipped.toWellFormed()
}

function visibleTextFromPinHtml(html: string): string {
  const root = parseDocument(html, { recognizeSelfClosing: true })
  const chunks: string[] = []
  const walk = (nodes: Node[]) => {
    for (const node of nodes) {
      if (isText(node)) {
        if (node.data) chunks.push(node.data)
      } else if (isTag(node) && !SKIP_TEXT_TAGS.has(node.name)) {
        walk(node.children)
        if (!INLINE_HTML_TAGS.has(node.name)) chunks.push(' ')
      }
    }
  }
  walk(root.children)
  return cleanCheckPrefix(chunks.join(''), MAX_CHECK_TEXT)
}

/** Convert pinned UI elements into bounded Chromium BrowserCheck assertions for runtime DOM verification. */
export function elementPinsToChecks(
  elements: readonly ElementPin[],
  existing: readonly { selector: string; text?: string }[] = [],
): { selector: string; text?: string }[] {
  const out: { selector: string; text?: string }[] = []
  const seen = new Set<string>()
  const push = (selector: string, text?: string) => {
    if (out.length >= MAX_RUNTIME_CHECKS) return
    const cleanSel = selector.replace(/\0/g, '').trim().toWellFormed()
    if (!cleanSel || cleanSel.length > MAX_CHECK_SELECTOR) return
    const cleanTxt = text ? cleanCheckPrefix(text, MAX_CHECK_TEXT) : undefined
    const key = cleanSel + '\0' + (cleanTxt ?? '')
    if (seen.has(key)) return
    seen.add(key)
    out.push(cleanTxt ? { selector: cleanSel, text: cleanTxt } : { selector: cleanSel })
  }
  for (const check of existing) push(check.selector, check.text)
  for (const el of elements) {
    const selector = el.selector.replace(/\0/g, '').trim().toWellFormed()
    if (!selector || selector.length > MAX_CHECK_SELECTOR) continue
    const text = visibleTextFromPinHtml(el.html)
    push(selector, text || undefined)
  }
  return out
}

function stripTaskMarkers(markdown: string): string {
  let fence: string | null = null
  return markdown
    .split('\n')
    .map((line) => {
      const m = /^(\s*)(`{3,}|~{3,})/.exec(line)
      if (m) {
        const marker = m[2][0]
        if (!fence) fence = marker
        else if (fence === marker && new RegExp(`^\\s*${marker}{3,}\\s*$`).test(line)) fence = null
        return line
      }
      if (fence) return line
      return line.replace(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[[ xX]\]\s+/, '$1')
    })
    .join('\n')
}

function sentenceCheck(g: Generation, a: Artifact) {
  const cache = new Map<string, string>()
  function plain(text: string) {
    checkSize(text.length <= maxMarkdown)
    if (!cache.has(text)) cache.set(text, visibleText(text))
    return cache.get(text)!
  }
  function hasSentence(text: string, phrase: string) {
    if (plain(text).includes(phrase)) return true
    if (text.includes('[')) return plain(stripTaskMarkers(text)).includes(phrase)
    return false
  }
  return (value: string, owner?: string) => {
    const phrase = normalizeWhitespace(value)
    if (!phrase) hold('고정할 문장을 다시 선택하세요.')
    if (hasSentence(a.markdown, phrase)) return true
    const parent =
      g.parents.find((p) => p.id === owner) ?? (!owner && g.parents.length === 1 ? g.parents[0] : undefined)
    if (parent && hasSentence(parent.markdown, phrase)) return false
    if (
      [a.title, a.summary, ...(a.table?.columns ?? []), ...(a.table?.rows.flat() ?? [])].some(
        (s) => normalizeWhitespace(s).includes(phrase) || plain(s).includes(phrase),
      )
    )
      return true
    if (a.parts.some((part) => hasSentence(part.value, phrase))) return true
    if (
      a.diagram?.code &&
      (normalizeWhitespace(a.diagram.code).includes(phrase) || hasSentence(a.diagram.code, phrase))
    )
      return true
    if (a.slides?.some((slide) => hasSentence(slide.title, phrase) || hasSentence(slide.body, phrase)))
      return true
    return false
  }
}

/** Verify fixed content, without mutating the recorded candidate or the incoming artifact. */
export function ensurePins(
  g: Generation,
  a: Artifact,
): { artifact: Artifact; warnings: string[]; pinStatuses: PinStatus[] } {
  checkSize(g.pins.length <= 50)
  const files = mapFiles(a.files, (v) => v)
  const sentence = sentenceCheck(g, a)
  const warnings = new Set<string>()
  const runtimePins: ElementPin[] = []
  const pinStatuses: PinStatus[] = g.pins.map((p) => ({
    id: p.id,
    label: p.label,
    status: 'unverified',
    detail: '자동 검증 대상이 아닌 고정 조건입니다.',
  }))
  const byFile = new Map<string, { index: number; element: ElementPin }[]>()
  for (const [index, p] of g.pins.entries()) {
    if (p.element?.appNodeId) {
      if (a.app?.mode === 'a2ui') {
        const hit = findA2UINode(a.app.nodes, p.element.appNodeId)
        if (!hit) {
          pinStatuses[index] = {
            id: p.id,
            label: p.label,
            status: 'violated',
            detail: `고정한 앱 컴포넌트(${p.element.appNodeId})가 결과에서 누락되었습니다.`,
          }
          warnings.add(`고정한 앱 컴포넌트(${p.element.appNodeId})가 누락되었습니다.`)
        } else {
          pinStatuses[index] = { id: p.id, label: p.label, status: 'verified' }
        }
      } else {
        warnings.add('출력 형식이 달라 고정한 앱 컴포넌트를 확인할 수 없습니다.')
        pinStatuses[index] = {
          id: p.id,
          label: p.label,
          status: 'unverified',
          detail: '출력 형식이 달라 고정한 앱 컴포넌트를 확인할 수 없습니다.',
        }
      }
      continue
    }
    if (p.label === '문장') {
      if (sentence(p.value, p.candidateId)) {
        pinStatuses[index] = { id: p.id, label: p.label, status: 'verified' }
      } else if (
        g.format === 'code' ||
        g.format === 'prototype' ||
        g.format === 'diagram' ||
        g.format === 'image'
      ) {
        warnings.add('출력 형식이 달라 고정한 문장을 확인할 수 없습니다. 결과를 직접 확인하세요.')
        pinStatuses[index] = {
          id: p.id,
          label: p.label,
          status: 'unverified',
          detail: '출력 형식이 달라 고정한 문장을 확인할 수 없습니다.',
        }
      } else {
        hold('고정한 문장이 본문에서 변경되거나 누락되었습니다. 문장을 유지하거나 고정을 해제하세요.')
      }
    }
    if (!p.element) continue
    const { file } = p.element
    if (
      !['code', 'prototype'].includes(g.format) ||
      !/\.html?$/i.test(file) ||
      (g.format === 'code' &&
        !Object.hasOwn(files, file) &&
        !Object.keys(files).some((n) => /\.html?$/i.test(n)))
    ) {
      warnings.add('출력 형식이 달라 고정한 화면 요소의 HTML을 확인할 수 없습니다. 결과를 직접 확인하세요.')
      pinStatuses[index] = {
        id: p.id,
        label: p.label,
        status: 'unverified',
        detail: '출력 형식이 달라 고정한 화면 요소의 HTML을 확인할 수 없습니다.',
      }
      if (g.format === 'code' && /\.html?$/i.test(file)) runtimePins.push(p.element)
      continue
    }
    if (!Object.hasOwn(files, file)) hold('고정한 요소가 있는 HTML 파일을 찾을 수 없습니다.')
    const group = byFile.get(file) ?? []
    group.push({ index, element: p.element })
    byFile.set(file, group)
  }
  for (const [file, group] of byFile) {
    const doc = parse(files[file])
    const nodes = selectAll<Node, Tag>('*', doc.root.children)
    const scripted = nodes.some((n) => n.name === 'script')
    const shell = scripted && dynamicOnly(nodes)
    const checked: { index: number; goal: Target; repaired: boolean }[] = []
    const patches: Patch[] = []
    for (const entry of group) {
      const goal = target(entry.element)
      const live = selected(doc, goal.selector)
      if (shell) {
        warnings.add(
          '스크립트가 만드는 화면에서 고정한 요소를 확인할 수 없습니다. 실행 화면을 직접 확인하세요.',
        )
        pinStatuses[entry.index] = {
          id: g.pins[entry.index].id,
          label: g.pins[entry.index].label,
          status: 'unverified',
          detail: '스크립트가 만드는 화면에서 고정한 요소를 확인할 수 없습니다.',
        }
        runtimePins.push(entry.element)
        continue
      }
      if (!live) hold('고정한 화면 요소를 찾을 수 없습니다. 선택자를 확인하거나 고정을 해제하세요.')
      for (let node = live.parent; node; node = node.parent) {
        if (isTag(node) && ['template', 'noscript', 'iframe', 'object'].includes(node.name))
          hold('고정한 요소를 실제 화면의 HTML에서 확인할 수 없습니다.')
      }
      const media = selectAll<Node, Tag>('img,video,audio,canvas', goal.snapshot.root.children)
      if (media.some((node) => node.name !== 'img' || !isAssetRef(node.attribs.src ?? '')))
        warnings.add(
          '화면 요소에 포함된 미디어는 원본과 같은지 확인할 수 없습니다. 실행 화면을 직접 확인하세요.',
        )
      const beforePatches = patches.length
      fix(doc, live, goal.snapshot, goal.tag, patches)
      checked.push({ index: entry.index, goal, repaired: patches.length > beforePatches })
    }
    if (!patches.length) {
      for (const item of checked) {
        pinStatuses[item.index] = {
          id: g.pins[item.index].id,
          label: g.pins[item.index].label,
          status: 'verified',
        }
      }
      if (scripted && checked.length)
        warnings.add('고정한 요소의 정적 HTML만 확인했습니다. 스크립트 실행 후의 화면과 동작도 확인하세요.')
      continue
    }
    const updated = parse(apply(doc.source, patches))
    for (const item of checked) {
      const result = selected(updated, item.goal.selector)
      if (!result) hold('복원 후 요소를 찾을 수 없습니다.')
      const remaining: Patch[] = []
      fix(updated, result, item.goal.snapshot, item.goal.tag, remaining)
      if (remaining.length) hold('고정한 요소의 내용이 서로 충돌합니다. 유지할 항목을 확인하세요.')
    }
    for (const item of checked) {
      pinStatuses[item.index] = item.repaired
        ? {
            id: g.pins[item.index].id,
            label: g.pins[item.index].label,
            status: 'repaired',
            detail: (file + '에서 변경된 고정 요소를 복원했습니다.').slice(0, 400),
          }
        : {
            id: g.pins[item.index].id,
            label: g.pins[item.index].label,
            status: 'verified',
          }
    }
    files[file] = updated.source
    warnings.add(
      file + '에서 변경된 고정 요소의 원래 문구 또는 마크업을 복원했습니다. 실행 화면에서 동작도 확인하세요.',
    )
  }
  const mergedChecks = runtimePins.length ? elementPinsToChecks(runtimePins, a.checks ?? []) : undefined
  return {
    artifact: mergedChecks?.length ? { ...a, files, checks: mergedChecks } : { ...a, files },
    warnings: [...warnings],
    pinStatuses,
  }
}
