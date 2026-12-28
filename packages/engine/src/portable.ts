import { z } from 'zod'
import {
  PORTABLE_VERSION,
  actions,
  citationSchema,
  constraintSchema,
  diagramSchema,
  formats,
  mediaAssetSchema,
  proposalSchema,
  safePathSchema,
  safeTextSchema,
  slideSchema,
  strategies,
  tableSchema,
} from '@idk/contracts'
import type { Action, Artifact, Format, Project, Round, Strategy, Workspace } from '@idk/contracts'
import { activeRound, empty } from './index.ts'

export const fileLimit = 6 * 1024 * 1024 - 64 * 1024
const id = z.uuid()
const date = z.iso.datetime({ offset: true })
const text = (n: number) => safeTextSchema.max(n)
const table = z
  .strictObject(tableSchema.shape)
  .pipe(tableSchema)
  .refine((t) => !t.weights || (t.weights.length <= t.columns.length - 1 && t.weights.every((w) => w <= 1e6)))
const citation = z
  .strictObject(citationSchema.shape)
  .pipe(citationSchema)
  .refine((s) => {
    try {
      const u = new URL(s.url)
      return !u.username && !u.password
    } catch {
      return false
    }
  })
const files = z.record(safePathSchema, text(1_500_000)).refine((v) => Object.keys(v).length <= 180)
const artifact = z.strictObject({
  title: text(300),
  summary: text(12000),
  markdown: text(300000),
  parts: z.array(z.strictObject({ label: text(160), value: text(16000) })).max(120),
  files,
  sources: z.array(citation).max(60),
  table: table.optional(),
  assumption: text(12000).optional(),
  proposal: proposalSchema.optional(),
  checks: z
    .array(z.strictObject({ selector: text(500), text: text(200).optional() }))
    .max(24)
    .optional(),
  media: z.array(z.strictObject(mediaAssetSchema.shape)).max(12).optional(),
  diagram: z.strictObject(diagramSchema.shape).optional(),
  slides: z.array(z.strictObject(slideSchema.shape)).max(60).optional(),
})
const candidate = z.strictObject({
  id,
  angle: text(32000),
  content: artifact.optional(),
  rejected: z.boolean().optional(),
  reason: text(6000).optional(),
  notes: text(32000).optional(),
  selected: z.boolean().optional(),
  decision: text(8000).optional(),
})
const conditions = {
  pins: z.array(constraintSchema.extend({ id, candidateId: id.optional() })).max(100),
  excluded: z.array(text(8000)).max(500),
  decisions: z.array(text(8000)).max(300),
}
const pairReview = z.strictObject({
  ids: z.array(id).min(2).max(6),
  answers: z
    .array(
      z.strictObject({
        choice: z.enum(['left', 'right', 'both', 'neither', 'skip']),
        note: text(500),
        leftId: id.optional(),
        rightId: id.optional(),
        criterion: text(200).optional(),
      }),
    )
    .max(15),
  criteria: z.array(text(200)).max(12).optional(),
  adaptive: z.boolean().optional(),
})
const round = z.strictObject({
  nextAlternative: z.number().int().min(0).max(1_000_000).optional(),
  followUp: z
    .strictObject({
      note: text(4000),
      items: z
        .array(z.strictObject({ id, label: text(300), done: z.boolean() }))
        .max(30)
        .refine((items) => unique(items.map((v) => v.id))),
    })
    .optional(),
  id,
  createdAt: date,
  action: z.enum(Object.keys(actions) as [Action, ...Action[]]),
  goal: text(32000),
  change: text(32000),
  format: z.enum(Object.keys(formats) as [Format, ...Format[]]),
  strategy: z.enum(Object.keys(strategies) as [Strategy, ...Strategy[]]),
  parents: z.array(id).max(100),
  candidates: z.array(candidate).min(1).max(6),
  pairReview: pairReview.optional(),
  ...conditions,
  blind: z.boolean(),
  review: text(4000).optional(),
})
const portable = z.strictObject({
  kind: z.literal('idk.project'),
  version: z.literal(PORTABLE_VERSION),
  title: text(160).refine((s) => !!s.trim()),
  active: id,
  rounds: z.array(round).min(1).max(500),
  selection: z.array(id).max(100),
  completed: z.strictObject({ candidateId: id, at: date }).optional(),
  evaluations: z
    .array(
      z.strictObject({
        candidateId: id,
        useful: z.boolean(),
        unexpected: z.boolean(),
        note: text(32000),
        at: date,
      }),
    )
    .max(5000)
    .optional(),
})
type FileData = z.infer<typeof portable>
function unique(ids: string[]) {
  return new Set(ids).size === ids.length
}
function invalid(): never {
  throw new Error('탐색과 후보의 연결이 올바르지 않습니다. 원래 파일을 다시 내보내세요.')
}
function validate(input: unknown): FileData {
  const result = portable.safeParse(input)
  if (!result.success)
    throw new Error('지원하는 idk 프로젝트 파일이 아닙니다. 파일 형식과 버전을 확인하세요.')
  const data = result.data
  const seen = new Set<string>(),
    available = new Set<string>()
  if (!unique(data.rounds.map((r) => r.id)) || !data.rounds.some((r) => r.id === data.active)) invalid()
  for (const r of data.rounds) {
    // A parent always belongs to an earlier round. Imported tickets and execution claims are never accepted.
    if (!unique(r.parents) || !r.parents.every((i) => seen.has(i))) invalid()
    for (const c of r.candidates) {
      if (seen.has(c.id) || (c.selected && (c.rejected || !c.content))) invalid()
      seen.add(c.id)
      if (c.content) available.add(c.id)
    }
    const review = r.pairReview
    if (
      review &&
      (!unique(review.ids) ||
        !review.ids.every((i) => r.candidates.some((c) => c.id === i && c.content)) ||
        review.answers.length > (review.ids.length * (review.ids.length - 1)) / 2)
    )
      invalid()
    if (!unique(r.pins.map((p) => p.id)) || r.pins.some((p) => p.candidateId && !seen.has(p.candidateId)))
      invalid()
  }
  if (
    !available.size ||
    !unique(data.selection) ||
    !data.selection.every((i) => available.has(i)) ||
    (data.completed && !available.has(data.completed.candidateId)) ||
    data.evaluations?.some((e) => !available.has(e.candidateId))
  )
    invalid()
  return data
}
function fits(s: string) {
  if (s.length > fileLimit || new TextEncoder().encode(s).byteLength > fileLimit)
    throw new Error('6MB 미만 파일만 열 수 있습니다. 현재 탐색만 내보내거나 후보별로 저장하세요.')
}
export function readProjectFile(body: string): Pick<Project, 'title' | 'state'> {
  fits(body)
  let parsed: unknown
  try {
    parsed = JSON.parse(body, (key, value) => {
      if (
        ['__proto__', 'prototype', 'constructor'].includes(key) ||
        (typeof value === 'string' && value.includes('\0'))
      )
        throw new Error()
      return value
    })
  } catch {
    throw new Error('읽을 수 없는 프로젝트 파일입니다. UTF-8 JSON 형식인지 확인하세요.')
  }
  const data = validate(parsed)
  const rounds: Round[] = data.rounds.map((r) => ({
    ...r,
    context: [],
    uploads: [],
    urls: [],
    search: false,
    candidates: r.candidates.map((c) =>
      c.content ? c : { ...c, submitError: '원본에 포함된 결과가 없습니다.' },
    ),
  }))
  const active = rounds.find((r) => r.id === data.active)!
  const state: Workspace = {
    ...empty(),
    rounds,
    active: active.id,
    pins: active.pins,
    excluded: active.excluded,
    decisions: active.decisions,
    selection: data.selection,
    completed: data.completed,
    evaluations: data.evaluations,
  }
  fits(JSON.stringify(state))
  return { title: data.title, state }
}
export type FileScope = 'current' | 'all'
export function exportRounds(s: Workspace, scope: FileScope) {
  const current = activeRound(s)
  if (!current) throw new Error('결과가 있는 탐색을 먼저 열어 주세요.')
  return scope === 'all' ? s.rounds : [current]
}
export function writeProjectFile(
  p: Pick<Project, 'title' | 'state'>,
  scope: FileScope,
  results: ReadonlyMap<string, Artifact> = new Map(),
) {
  const s = p.state
  const source = exportRounds(s, scope)
  const all = new Set(source.flatMap((r) => r.candidates.map((c) => c.id)))
  const filled = new Set<string>()
  const rounds = source.map((r) => {
    const { id, createdAt, action, goal, change, format, strategy, blind, review, pairReview } = r
    const { pins, excluded, decisions } = s.active === r.id ? s : r
    const candidates = r.candidates.map((c) => {
      const { id, angle, rejected, reason, notes, selected, decision } = c
      const content = c.content ?? (c.ticket ? results.get(c.ticket) : undefined)
      if (content) filled.add(id)
      const invalidSelection = Boolean(selected && (!content || rejected))
      return {
        id,
        angle,
        rejected,
        reason,
        notes,
        selected: invalidSelection ? undefined : selected,
        decision: invalidSelection ? undefined : decision,
        content,
      }
    })
    return {
      id,
      createdAt,
      action,
      goal,
      change,
      format,
      strategy,
      blind,
      review,
      excluded,
      decisions,
      candidates,
      nextAlternative: r.nextAlternative,
      followUp: r.followUp,
      pairReview: pairReview?.ids.every((i) => candidates.some((c) => c.id === i && c.content))
        ? pairReview
        : undefined,
      pins: pins.map((pin) =>
        pin.candidateId && !all.has(pin.candidateId) ? { ...pin, candidateId: undefined } : pin,
      ),
      parents: r.parents.filter((i) => all.has(i)),
    }
  })
  if (!filled.size) throw new Error('내보낼 수 있는 완성된 후보가 없습니다.')
  const data = validate({
    kind: 'idk.project',
    version: PORTABLE_VERSION,
    title: p.title,
    active: activeRound(s)!.id,
    rounds,
    selection: s.selection.filter((i) => filled.has(i)),
    completed: s.completed && filled.has(s.completed.candidateId) ? s.completed : undefined,
    evaluations: s.evaluations?.filter((e) => filled.has(e.candidateId)),
  })
  const text = JSON.stringify(data)
  // Reject oversized snapshots before offering a download.
  fits(text)
  return text
}
