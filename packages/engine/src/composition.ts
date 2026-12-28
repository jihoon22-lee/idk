import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Artifact, Constraint, Job, Round, Workspace } from '@idk/contracts'
import { activeRound, contentOf, now, uid } from './index.ts'
import { normalizeWhitespace, visibleText } from './markdown.ts'

export type Piece = { candidateId: string; text: string }
export const bodyLimit = 300_000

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

/** A manual composition has no model, build or dispatch. Only the source documents
 * that contributed to it are parents. The original comparison stays editable. */
export function composeDocument(
  s: Workspace,
  jobs: Job[],
  roundId: string,
  title: string,
  pieces: Piece[],
): Workspace {
  const current = activeRound(s)
  if (!current || current.id !== roundId) throw new Error('조합을 시작한 탐색을 다시 여세요.')
  const parents = [...new Set(pieces.map((piece) => piece.candidateId))]
  if (parents.length < 2 || parents.length > 6) throw new Error('두 개 이상의 원문에서 문단을 골라 주세요.')
  if (!title.trim() || title.trim().length > 240 || pieces.some((piece) => !piece.text.trim()))
    throw new Error('제목과 각 문단의 내용을 확인하세요.')
  const markdown = pieces.map((piece) => piece.text).join('\n\n')
  if (markdown.length > bodyLimit || markdown.includes('\0') || title.includes('\0'))
    throw new Error('본문은 30만 자 이내로 작성하세요.')
  const references = new Map<string, Artifact['sources'][number]>()
  for (const id of parents) {
    const c = current.candidates.find((c) => c.id === id && !c.rejected)
    const doc = c && contentOf(c, jobs)
    if (!doc || doc.table || Object.keys(doc.files).length || !(doc.summary.trim() || doc.markdown.trim()))
      throw new Error('조합할 수 있는 원문을 다시 선택하세요.')
    for (const source of doc.sources)
      references.set(JSON.stringify([source.url, source.title, source.quote]), source)
  }
  if (references.size > 60) throw new Error('참고 자료가 60개를 넘습니다. 조합하는 원문 수를 줄이세요.')
  const content: Artifact = {
    title: title.trim(),
    markdown,
    summary: '',
    parts: [],
    files: {},
    sources: [...references.values()],
  }
  requireSentences(s.pins, content)
  const change = '문단 직접 조합'
  const round: Round = {
    id: uid(),
    createdAt: now(),
    action: 'mix',
    change,
    goal: current.goal,
    parents,
    format: 'document',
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
