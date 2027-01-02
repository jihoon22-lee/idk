import type { AstLanguage, AstMixPlan, AstUnit, AstUnitKind, Artifact, Job, Workspace } from '@idk/contracts'
import { safePathSchema, safeTextSchema } from '@idk/contracts'
import { activeRound, byId, contentOf, now, uid } from './index.ts'
import { fileSizeLimit } from './composition.ts'

export type AstConflict = {
  key: string
  path: string
  name: string
  left: AstUnit
  right: AstUnit
}

export class AstConflictError extends Error {
  readonly conflicts: AstConflict[]
  constructor(conflicts: AstConflict[]) {
    super(
      `동일한 이름의 구조 단위가 충돌했습니다 (${conflicts.map((c) => c.name).join(', ')}). 충돌 해결 방식을 선택해 주세요.`,
    )
    this.name = 'AstConflictError'
    this.conflicts = conflicts
  }
}

export function detectAstLanguage(path: string): AstLanguage | undefined {
  const ext = path.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'ts'
    case 'tsx':
      return 'tsx'
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'js'
    case 'jsx':
      return 'jsx'
    case 'css':
      return 'css'
    case 'html':
    case 'htm':
      return 'html'
    case 'json':
      return 'json'
    case 'py':
      return 'py'
    case 'rs':
      return 'rs'
    default:
      return undefined
  }
}

function stableHashHex(input: string): string {
  // Pure-TS browser-safe dual FNV-1a hash (no node:crypto dependency).
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b1
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= c + i
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

function stableUnitId(path: string, kind: AstUnitKind, name: string, code: string): string {
  const hash = stableHashHex(code).slice(0, 8)
  return `${path}:${kind}:${name}:${hash}`
}

function lineOffsets(source: string): number[] {
  const starts = [0]
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') starts.push(i + 1)
  }
  return starts
}

function lineAt(starts: number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (starts[mid]! <= offset) lo = mid + 1
    else hi = mid - 1
  }
  return Math.max(1, hi + 1)
}

function findMatchingBraceEnd(source: string, openIdx: number): number {
  let depth = 0
  let quote: string | null = null
  let lineComment = false
  let blockComment = false
  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i]!
    const next = source[i + 1]
    if (lineComment) {
      if (ch === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false
        i++
      }
      continue
    }
    if (quote) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && next === '/') {
      lineComment = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      blockComment = true
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return source.length
}

function inferJsKind(name: string, rawKind: string): AstUnitKind {
  if (rawKind === 'class') return 'class'
  if (rawKind === 'interface' || rawKind === 'type') return 'type'
  if (rawKind === 'const' || rawKind === 'let' || rawKind === 'var') {
    if (/^use[A-Z]/.test(name)) return 'hook'
    if (/^[A-Z]/.test(name)) return 'component'
    return 'const'
  }
  if (/^use[A-Z]/.test(name)) return 'hook'
  if (/^[A-Z]/.test(name)) return 'component'
  return 'function'
}

function extractJsTsUnits(
  candidateId: string,
  path: string,
  language: AstLanguage,
  source: string,
): AstUnit[] {
  const units: AstUnit[] = []
  const starts = lineOffsets(source)
  const enc = new TextEncoder()
  const push = (kind: AstUnitKind, name: string, start: number, end: number, exported: boolean) => {
    const code = source.slice(start, end).trimEnd()
    if (!code.trim()) return
    units.push({
      id: stableUnitId(path, kind, name, code),
      candidateId,
      path,
      language,
      kind,
      name,
      startByte: enc.encode(source.slice(0, start)).byteLength,
      endByte: enc.encode(source.slice(0, end)).byteLength,
      startLine: lineAt(starts, start),
      endLine: lineAt(starts, Math.max(start, end - 1)),
      code,
      dependsOn: [],
      exported,
    })
  }

  let cursor = 0
  while (cursor < source.length) {
    const lineStart = cursor
    const lineEnd = source.indexOf('\n', cursor)
    const rawEnd = lineEnd === -1 ? source.length : lineEnd + 1
    const line = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd)
    const trimmed = line.trim()

    if (!trimmed || trimmed.startsWith('//')) {
      cursor = rawEnd
      continue
    }

    // Import statement (single or multi-line)
    if (/^import\b/.test(trimmed)) {
      let end = rawEnd
      if (!/;/.test(trimmed) && !/from\s+['"][^'"]+['"]/.test(trimmed)) {
        const semi = source.indexOf(';', lineStart)
        const fromIdx = source.indexOf('from ', lineStart)
        if (fromIdx !== -1 && (semi === -1 || fromIdx < semi)) {
          const nl = source.indexOf('\n', fromIdx)
          end = nl === -1 ? source.length : nl + 1
        } else if (semi !== -1) {
          end = semi + 1
        }
      }
      const modMatch = /from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/.exec(source.slice(lineStart, end))
      const name = modMatch?.[1] ?? modMatch?.[2] ?? `import-${units.length + 1}`
      push('import', name, lineStart, end, false)
      cursor = end
      continue
    }

    // Declarations: function, class, interface, type, const/let/var
    const declRe =
      /^(export\s+(?:default\s+)?)?(?:async\s+)?(function\*?|class|interface|type|const|let|var)\s+([A-Za-z_$][\w$]*)/
    const match = declRe.exec(trimmed)
    if (match) {
      const exported = Boolean(match[1])
      const rawKind = match[2]!.replace('*', '')
      const name = match[3]!
      const kind = inferJsKind(name, rawKind)
      let end = rawEnd
      const braceIdx = source.indexOf('{', lineStart)
      const semiIdx = source.indexOf(';', lineStart)
      const nlAfter = lineEnd === -1 ? source.length : lineEnd
      if (braceIdx !== -1 && braceIdx <= nlAfter && (semiIdx === -1 || braceIdx < semiIdx)) {
        end = findMatchingBraceEnd(source, braceIdx)
        if (source[end] === ';') end++
      } else if (rawKind === 'type' || rawKind === 'const' || rawKind === 'let' || rawKind === 'var') {
        // Multi-line arrow/object/union without brace on line 1
        const nextBrace = source.indexOf('{', lineStart)
        const nextNl = source.indexOf('\n\n', lineStart)
        if (
          nextBrace !== -1 &&
          nextBrace < (nextNl === -1 ? source.length : nextNl) &&
          (semiIdx === -1 || nextBrace < semiIdx)
        ) {
          end = findMatchingBraceEnd(source, nextBrace)
          if (source[end] === ';') end++
        } else if (semiIdx !== -1 && semiIdx < (nextNl === -1 ? source.length : nextNl)) {
          end = semiIdx + 1
        }
      }
      push(kind, name, lineStart, end, exported)
      cursor = Math.max(rawEnd, end)
      continue
    }

    if (/^export\b/.test(trimmed)) {
      push('export', `export-${units.length + 1}`, lineStart, rawEnd, true)
    }
    cursor = rawEnd
  }

  return attachDependencies(units)
}

function extractCssUnits(candidateId: string, path: string, source: string): AstUnit[] {
  const units: AstUnit[] = []
  const starts = lineOffsets(source)
  const enc = new TextEncoder()
  const ruleRe = /([^{};/\n][^{}]*)\{/g
  let match: RegExpExecArray | null
  while ((match = ruleRe.exec(source)) !== null) {
    const start = match.index
    const open = start + match[0].length - 1
    const end = findMatchingBraceEnd(source, open)
    const selector = match[1]!.trim().replace(/\s+/g, ' ').slice(0, 80)
    const kind: AstUnitKind = selector === ':root' ? 'css_root_tokens' : 'css_rule'
    const code = source.slice(start, end).trim()
    units.push({
      id: stableUnitId(path, kind, selector, code),
      candidateId,
      path,
      language: 'css',
      kind,
      name: selector || `rule-${units.length + 1}`,
      startByte: enc.encode(source.slice(0, start)).byteLength,
      endByte: enc.encode(source.slice(0, end)).byteLength,
      startLine: lineAt(starts, start),
      endLine: lineAt(starts, Math.max(start, end - 1)),
      code,
      dependsOn: [],
      exported: false,
    })
    ruleRe.lastIndex = end
  }
  return units
}

function extractHtmlUnits(candidateId: string, path: string, source: string): AstUnit[] {
  const units: AstUnit[] = []
  const starts = lineOffsets(source)
  const enc = new TextEncoder()
  const tagRe = /<(header|nav|main|section|aside|footer)\b([^>]*)>[\s\S]*?<\/\1>/gi
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(source)) !== null) {
    const start = match.index
    const end = start + match[0].length
    const tag = match[1]!.toLowerCase()
    const idMatch = /\b(?:id|data-idk)=["']([^"']+)["']/.exec(match[2] ?? '')
    const name = idMatch?.[1] ?? `${tag}-${units.length + 1}`
    const code = match[0]
    units.push({
      id: stableUnitId(path, 'html_section', name, code),
      candidateId,
      path,
      language: 'html',
      kind: 'html_section',
      name,
      startByte: enc.encode(source.slice(0, start)).byteLength,
      endByte: enc.encode(source.slice(0, end)).byteLength,
      startLine: lineAt(starts, start),
      endLine: lineAt(starts, Math.max(start, end - 1)),
      code,
      dependsOn: [],
      exported: false,
    })
  }
  return units
}

function extractPyUnits(candidateId: string, path: string, source: string): AstUnit[] {
  const units: AstUnit[] = []
  const lines = source.split('\n')
  const enc = new TextEncoder()
  let offset = 0
  const offsets: number[] = []
  for (const line of lines) {
    offsets.push(offset)
    offset += line.length + 1
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (/^(?:import|from)\s+/.test(trimmed)) {
      const start = offsets[i]!
      const end = start + line.length
      units.push({
        id: stableUnitId(path, 'import', trimmed.slice(0, 60), line),
        candidateId,
        path,
        language: 'py',
        kind: 'import',
        name: trimmed.slice(0, 60),
        startByte: enc.encode(source.slice(0, start)).byteLength,
        endByte: enc.encode(source.slice(0, end)).byteLength,
        startLine: i + 1,
        endLine: i + 1,
        code: line,
        dependsOn: [],
        exported: false,
      })
      i++
      continue
    }
    const defMatch = /^(async\s+)?(def|class)\s+([A-Za-z_]\w*)/.exec(line)
    if (defMatch) {
      const kind: AstUnitKind = defMatch[2] === 'class' ? 'class' : 'function'
      const name = defMatch[3]!
      let j = i + 1
      while (j < lines.length && (!lines[j]!.trim() || /^\s+/.test(lines[j]!))) j++
      while (j > i + 1 && !lines[j - 1]!.trim()) j--
      const start = offsets[i]!
      const code = lines.slice(i, j).join('\n')
      units.push({
        id: stableUnitId(path, kind, name, code),
        candidateId,
        path,
        language: 'py',
        kind,
        name,
        startByte: enc.encode(source.slice(0, start)).byteLength,
        endByte: enc.encode(source.slice(0, start + code.length)).byteLength,
        startLine: i + 1,
        endLine: j,
        code,
        dependsOn: [],
        exported: !name.startsWith('_'),
      })
      i = j
      continue
    }
    i++
  }
  return attachDependencies(units)
}

function extractRustUnits(candidateId: string, path: string, source: string): AstUnit[] {
  const units: AstUnit[] = []
  const starts = lineOffsets(source)
  const enc = new TextEncoder()
  const re = /^(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(use|fn|struct|enum|impl)\s+([^;{\n]+)/gm
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    const start = match.index
    const exported = Boolean(match[1])
    const kw = match[2]!
    const rest = match[3]!.trim()
    let kind: AstUnitKind = 'function'
    let end = source.indexOf('\n', start)
    if (end === -1) end = source.length
    if (kw === 'use') {
      kind = 'import'
      const semi = source.indexOf(';', start)
      if (semi !== -1) end = semi + 1
    } else {
      kind = kw === 'struct' || kw === 'enum' || kw === 'impl' ? 'class' : 'function'
      const brace = source.indexOf('{', start)
      if (brace !== -1) {
        end = findMatchingBraceEnd(source, brace)
      }
    }
    const name = rest.split(/[(<:{ ]/)[0]?.trim() || `${kw}-${units.length + 1}`
    const code = source.slice(start, end).trimEnd()
    units.push({
      id: stableUnitId(path, kind, name, code),
      candidateId,
      path,
      language: 'rs',
      kind,
      name,
      startByte: enc.encode(source.slice(0, start)).byteLength,
      endByte: enc.encode(source.slice(0, end)).byteLength,
      startLine: lineAt(starts, start),
      endLine: lineAt(starts, Math.max(start, end - 1)),
      code,
      dependsOn: [],
      exported,
    })
    re.lastIndex = Math.max(re.lastIndex, end)
  }
  return attachDependencies(units)
}

function attachDependencies(units: AstUnit[]): AstUnit[] {
  const names = new Set(units.filter((u) => u.kind !== 'import' && u.kind !== 'export').map((u) => u.name))
  return units.map((u) => {
    if (u.kind === 'import' || u.kind === 'export') return u
    const deps: string[] = []
    for (const target of names) {
      if (target === u.name || target.length < 2) continue
      const re = new RegExp(`\\b${target.replace(/\$/g, '\\$')}\\b`)
      if (re.test(u.code)) deps.push(target)
    }
    return { ...u, dependsOn: deps }
  })
}

/** Deterministic structural unit extractor (zero WASM / zero eval / CSP-safe). */
export function extractAstUnits(candidateId: string, path: string, source: string): AstUnit[] {
  if (!source.trim() || source.length > fileSizeLimit) return []
  const lang = detectAstLanguage(path)
  if (!lang) return []
  if (lang === 'css') return extractCssUnits(candidateId, path, source)
  if (lang === 'html') return extractHtmlUnits(candidateId, path, source)
  if (lang === 'py') return extractPyUnits(candidateId, path, source)
  if (lang === 'rs') return extractRustUnits(candidateId, path, source)
  if (lang === 'json') {
    const enc = new TextEncoder()
    return [
      {
        id: stableUnitId(path, 'const', 'root', source),
        candidateId,
        path,
        language: 'json',
        kind: 'const',
        name: 'root',
        startByte: 0,
        endByte: enc.encode(source).byteLength,
        startLine: 1,
        endLine: source.split('\n').length,
        code: source.trim(),
        dependsOn: [],
        exported: true,
      },
    ]
  }
  return extractJsTsUnits(candidateId, path, lang, source)
}

/** Union and deduplicate JS/TS import declarations by module specifier. */
export function mergeImportDeclarations(imports: readonly string[]): string[] {
  const byModule = new Map<
    string,
    {
      defaultImport?: string
      namespaceImport?: string
      named: Set<string>
      typeOnly: boolean
      sideEffect: boolean
    }
  >()
  const passthrough: string[] = []
  const seenPass = new Set<string>()

  for (const raw of imports) {
    const line = raw.trim().replace(/;$/, '')
    if (!line) continue
    const sideMatch = /^import\s+['"]([^'"]+)['"]$/.exec(line)
    if (sideMatch) {
      const mod = sideMatch[1]!
      const entry = byModule.get(mod) ?? { named: new Set(), typeOnly: false, sideEffect: true }
      entry.sideEffect = true
      byModule.set(mod, entry)
      continue
    }
    const fullMatch = /^import\s+(type\s+)?([\s\S]+?)\s+from\s+['"]([^'"]+)['"]$/.exec(line)
    if (!fullMatch) {
      if (!seenPass.has(line)) {
        seenPass.add(line)
        passthrough.push(raw.trim())
      }
      continue
    }
    const isType = Boolean(fullMatch[1])
    const clause = fullMatch[2]!.trim()
    const mod = fullMatch[3]!
    const key = isType ? `type:${mod}` : mod
    const entry = byModule.get(key) ?? { named: new Set(), typeOnly: isType, sideEffect: false }
    const nsMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clause)
    if (nsMatch) {
      entry.namespaceImport = nsMatch[1]!
    } else {
      const braceMatch = /\{([\s\S]*)\}/.exec(clause)
      if (braceMatch) {
        for (const spec of braceMatch[1]!.split(',')) {
          const clean = spec.trim()
          if (clean) entry.named.add(clean)
        }
        const beforeBrace = clause.slice(0, braceMatch.index).trim().replace(/,\s*$/, '').trim()
        if (beforeBrace) entry.defaultImport = beforeBrace
      } else {
        entry.defaultImport = clause
      }
    }
    byModule.set(key, entry)
  }

  const out: string[] = []
  for (const [key, entry] of byModule.entries()) {
    const mod = entry.typeOnly ? key.slice(5) : key
    const parts: string[] = []
    if (entry.defaultImport) parts.push(entry.defaultImport)
    if (entry.namespaceImport) parts.push(`* as ${entry.namespaceImport}`)
    if (entry.named.size) parts.push(`{ ${[...entry.named].sort().join(', ')} }`)
    if (!parts.length && entry.sideEffect) {
      out.push(`import '${mod}'`)
    } else if (parts.length) {
      out.push(`import ${entry.typeOnly ? 'type ' : ''}${parts.join(', ')} from '${mod}'`)
    }
  }
  return [...out, ...passthrough]
}

/** Deterministic structural AST code mixer (0 LLM calls) with import union, conflict detection & lineage. */
export function composeAstCode(s: Workspace, jobs: Job[], roundId: string, plan: AstMixPlan): Workspace {
  const current = activeRound(s)
  if (!current || current.id !== roundId) throw new Error('조합을 시작한 탐색을 다시 여세요.')
  const title = plan.title.trim()
  if (!title || title.length > 240) throw new Error('제목을 1~240자 이내로 입력해 주세요.')
  if (!plan.files.length || plan.files.length > 180) {
    throw new Error('조합할 파일은 1~180개 이내여야 합니다.')
  }

  const parentSet = new Set<string>()
  const artifacts = new Map<string, Artifact>()
  const loadArtifact = (candidateId: string): Artifact => {
    const cached = artifacts.get(candidateId)
    if (cached) return cached
    const c = byId(s, candidateId)
    const doc = c && !c.rejected ? contentOf(c, jobs) : undefined
    if (!doc) throw new Error('조합할 후보 원문을 찾을 수 없습니다.')
    artifacts.set(candidateId, doc)
    return doc
  }

  const outFiles: Record<string, string> = {}
  const conflicts: AstConflict[] = []

  for (const fileSpec of plan.files) {
    if (!safePathSchema.safeParse(fileSpec.path).success) {
      throw new Error(`허용되지 않는 파일 경로입니다: ${fileSpec.path}`)
    }
    if (fileSpec.strategy === 'whole_file') {
      if (!fileSpec.sourceCandidateId) throw new Error(`원본 후보를 지정해 주세요: ${fileSpec.path}`)
      const doc = loadArtifact(fileSpec.sourceCandidateId)
      const content = doc.files[fileSpec.path]
      if (content === undefined) throw new Error(`파일을 찾을 수 없습니다: ${fileSpec.path}`)
      outFiles[fileSpec.path] = content
      parentSet.add(fileSpec.sourceCandidateId)
      continue
    }

    // Gather all units matching selectedUnitIds across candidate files
    const selectedSet = new Set(fileSpec.selectedUnitIds ?? [])
    if (!selectedSet.size) continue
    const pickedUnits: AstUnit[] = []
    for (const r of s.rounds) {
      for (const c of r.candidates) {
        if (c.rejected) continue
        const doc = contentOf(c, jobs)
        const src = doc?.files[fileSpec.path]
        if (!src) continue
        for (const u of extractAstUnits(c.id, fileSpec.path, src)) {
          if (selectedSet.has(u.id)) {
            pickedUnits.push(u)
            parentSet.add(c.id)
          }
        }
      }
    }

    // Detect duplicate symbol names across different candidates
    const byName = new Map<string, AstUnit[]>()
    for (const u of pickedUnits) {
      if (u.kind === 'import' || u.kind === 'export' || u.kind === 'css_rule') continue
      const group = byName.get(u.name) ?? []
      group.push(u)
      byName.set(u.name, group)
    }

    const customBlocks: string[] = []
    const skipIds = new Set<string>()
    for (const [name, group] of byName.entries()) {
      if (group.length < 2) continue
      const first = group[0]!
      const second = group[1]!
      if (first.code.trim() === second.code.trim()) {
        for (let k = 1; k < group.length; k++) skipIds.add(group[k]!.id)
        continue
      }
      const conflictKey = `${fileSpec.path}:${name}`
      const resolution = fileSpec.conflictResolutions?.[conflictKey]
      if (!resolution) {
        conflicts.push({ key: conflictKey, path: fileSpec.path, name, left: first, right: second })
        continue
      }
      if (resolution === 'left') {
        for (let k = 1; k < group.length; k++) skipIds.add(group[k]!.id)
      } else if (resolution === 'right') {
        skipIds.add(first.id)
      } else if (resolution === 'both') {
        // Keep both verbatim
      } else if (typeof resolution === 'object' && typeof resolution.custom === 'string') {
        for (const u of group) skipIds.add(u.id)
        customBlocks.push(resolution.custom)
      }
    }

    const imports: string[] = []
    const bodyBlocks: string[] = []
    for (const u of pickedUnits) {
      if (skipIds.has(u.id)) continue
      if (u.kind === 'import') imports.push(u.code)
      else bodyBlocks.push(u.code)
    }

    const lang = detectAstLanguage(fileSpec.path)
    const isJsTs = lang === 'ts' || lang === 'tsx' || lang === 'js' || lang === 'jsx'
    const mergedImports = isJsTs ? mergeImportDeclarations(imports) : [...new Set(imports)]
    const combined = [
      ...mergedImports,
      ...(mergedImports.length && bodyBlocks.length ? [''] : []),
      ...bodyBlocks,
      ...customBlocks,
    ]
      .join('\n\n')
      .replace(/\n{3,}/g, '\n\n')
    if (!safeTextSchema.max(fileSizeLimit).safeParse(combined).success) {
      throw new Error(`조합된 파일이 1.5MB 한도를 초과했습니다: ${fileSpec.path}`)
    }
    outFiles[fileSpec.path] = combined
  }

  if (conflicts.length) throw new AstConflictError(conflicts)
  const parents = [...parentSet]
  if (parents.length < 2) throw new Error('두 개 이상의 후보에서 구조 단위를 골라 주세요.')

  const mergedSources = parents.flatMap((pid) => artifacts.get(pid)?.sources ?? []).slice(0, 60)
  const content: Artifact = {
    title,
    summary: `AST 구조 조합 · ${Object.keys(outFiles).length}개 파일`,
    markdown: '',
    parts: [],
    files: outFiles,
    sources: mergedSources,
  }

  // Enforce sentence pins against combined code text
  for (const p of s.pins) {
    if (p.label !== '문장') continue
    const phrase = p.value.replace(/\s+/g, ' ').trim()
    if (!phrase) continue
    const ok = Object.values(outFiles).some((txt) => txt.replace(/\s+/g, ' ').includes(phrase))
    if (!ok) throw new Error('고정한 문장을 남겨 주세요. “' + phrase.slice(0, 60) + '”')
  }

  const round = {
    id: uid(),
    createdAt: now(),
    action: 'mix' as const,
    change: 'AST 구조 조합',
    goal: current.goal,
    parents,
    format: 'code' as const,
    strategy: 'single' as const,
    blind: false,
    candidates: [{ id: uid(), angle: 'AST 구조 조합', content }],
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
