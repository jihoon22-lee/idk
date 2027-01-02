import { strToU8, unzipSync, zipSync } from 'fflate'
import { z } from 'zod'
import {
  PORTABLE_V2,
  PORTABLE_VERSION,
  ZipValidationError,
  actions,
  appArtifactSchema,
  assertSafeZip,
  citationSchema,
  constraintSchema,
  critiqueEntrySchema,
  critiqueRoundMetaSchema,
  diagramSchema,
  elicitationFormSchema,
  formats,
  mediaAssetSchema,
  proposalSchema,
  redactSensitive,
  safePathSchema,
  safeTextSchema,
  slideSchema,
  strategies,
  tableSchema,
  ticketOf,
} from '@idk/contracts'
import type { Action, Artifact, Format, Job, Project, Round, Strategy, Workspace } from '@idk/contracts'
import { activeRound, empty } from './index.ts'

export const fileLimit = 6 * 1024 * 1024 - 64 * 1024
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

// Pure-TS FIPS 180-4 SHA-256 (synchronous & browser-safe for Vite client bundling).
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
])

function sha256Hex(input: string): string {
  const bytes = encoder.encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a,
    h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3)
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('')
}

const ASSET_URI_RE =
  /data:image\/[\w.+-]{1,64}(?:;[\w.-]{1,32}=[\w.+-]{1,64}){0,8};base64,[a-z0-9+/_-]+(?:\r?\n[ \t]*[a-z0-9+/_-]+)*={0,2}/gi
const ASSET_URI_EXACT_RE =
  /^data:image\/[\w.+-]{1,64}(?:;[\w.-]{1,32}=[\w.+-]{1,64}){0,8};base64,[a-z0-9+/_-]+(?:\r?\n[ \t]*[a-z0-9+/_-]+)*={0,2}$/i
const ASSET_KEY_RE = /^idk-asset:[a-f0-9]{24}(?:-[1-9]\d{0,4})?$/
const ASSET_TOKEN_RE = /idk-asset:[\w-]+/g
const MIN_DEDUP_ASSET_CHARS = 256
const MAX_DEDUP_ASSETS = 512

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
  app: appArtifactSchema.optional(),
  critiques: z.array(critiqueEntrySchema).max(24).optional(),
  elicitation: elicitationFormSchema.optional(),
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
  ids: z.array(id).min(2).max(16),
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
    .max(120),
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
  critiqueMeta: critiqueRoundMetaSchema.optional(),
  elicitation: z
    .strictObject({
      form: elicitationFormSchema,
      selections: z.record(z.string().max(80), z.array(z.string().max(80)).max(3)).optional(),
      skipped: z.boolean().optional(),
    })
    .optional(),
  ...conditions,
  blind: z.boolean(),
  review: text(4000).optional(),
})

const assetsSchema = z
  .record(
    z.string().regex(ASSET_KEY_RE),
    safeTextSchema.max(2_000_000).refine((v) => ASSET_URI_EXACT_RE.test(v)),
  )
  .refine((map) => {
    const entries = Object.entries(map)
    if (entries.length > MAX_DEDUP_ASSETS) return false
    let total = 0
    for (const [k, v] of entries) {
      total += k.length + v.length
      if (total > fileLimit) return false
    }
    return true
  })

const evidenceSchema = z.strictObject({
  timeline: z
    .array(
      z.strictObject({
        round: z.number().int().min(1).max(500),
        at: date,
        action: z.enum(Object.keys(actions) as [Action, ...Action[]]),
        decisions: z.array(text(8000)).max(300),
      }),
    )
    .max(500),
  checksSummary: z
    .array(
      z.strictObject({
        candidateId: id,
        passed: z.number().int().min(0).max(500),
        failed: z.number().int().min(0).max(500),
        checks: z
          .array(
            z.strictObject({
              name: text(200),
              status: z.enum(['passed', 'failed', 'unknown', 'skipped']),
            }),
          )
          .max(64),
      }),
    )
    .max(3000),
})

export type PortableEvidence = z.infer<typeof evidenceSchema>

const basePortableFields = {
  kind: z.literal('idk.project'),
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
}

const portableV1 = z.strictObject({
  ...basePortableFields,
  version: z.literal(PORTABLE_VERSION),
})

const portableV2 = z.strictObject({
  ...basePortableFields,
  version: z.literal(PORTABLE_V2),
  assets: assetsSchema.optional(),
  evidence: evidenceSchema.optional(),
})

const portable = z.discriminatedUnion('version', [portableV1, portableV2])
type FileData = z.infer<typeof portable>
type PortableRound = z.infer<typeof round>

function unique(ids: string[]) {
  return new Set(ids).size === ids.length
}
function invalid(): never {
  throw new Error('탐색과 후보의 연결이 올바르지 않습니다. 원래 파일을 다시 내보내세요.')
}
function oversized(): never {
  throw new Error('6MB 미만 파일만 열 수 있습니다. 현재 탐색만 내보내거나 후보별로 저장하세요.')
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
    if (review) {
      const reviewIdSet = new Set(review.ids)
      const validAnswers = review.answers.every(
        (ans) =>
          (ans.leftId === undefined && ans.rightId === undefined) ||
          (typeof ans.leftId === 'string' &&
            typeof ans.rightId === 'string' &&
            ans.leftId !== ans.rightId &&
            reviewIdSet.has(ans.leftId) &&
            reviewIdSet.has(ans.rightId)),
      )
      if (
        !unique(review.ids) ||
        !review.ids.every((i) => available.has(i)) ||
        review.answers.length > (review.ids.length * (review.ids.length - 1)) / 2 ||
        !validAnswers
      )
        invalid()
    }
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
  if (data.version === PORTABLE_V2 && data.evidence) {
    if (data.evidence.checksSummary.some((entry) => !available.has(entry.candidateId))) invalid()
  }
  return data
}

function fits(s: string) {
  if (s.length > fileLimit || encoder.encode(s).byteLength > fileLimit) oversized()
}

function mapRoundStrings(
  rounds: PortableRound[],
  transform: (value: string, maxLen: number) => string,
): PortableRound[] {
  return rounds.map((r) => ({
    ...r,
    pins: r.pins.map((pin) => ({
      ...pin,
      value: transform(pin.value, 16000),
      ...(pin.element ? { element: { ...pin.element, html: transform(pin.element.html, 30000) } } : {}),
    })),
    candidates: r.candidates.map((c) => {
      if (!c.content) return c
      const a = c.content
      const mappedFiles: Record<string, string> = {}
      for (const [k, v] of Object.entries(a.files)) mappedFiles[k] = transform(v, 1_500_000)
      return {
        ...c,
        content: {
          ...a,
          summary: transform(a.summary, 12000),
          markdown: transform(a.markdown, 300000),
          files: mappedFiles,
          parts: a.parts.map((part) => ({ ...part, value: transform(part.value, 16000) })),
          ...(a.media
            ? {
                media: a.media.map((m) => ({
                  ...m,
                  src: transform(m.src, 2_000_000),
                })),
              }
            : {}),
          ...(a.diagram && a.diagram.kind === 'svg'
            ? { diagram: { ...a.diagram, code: transform(a.diagram.code, 200_000) } }
            : {}),
          ...(a.slides
            ? {
                slides: a.slides.map((sl) => ({
                  ...sl,
                  body: transform(sl.body, 20000),
                  ...(sl.notes !== undefined ? { notes: transform(sl.notes, 10000) } : {}),
                  ...(sl.visual !== undefined ? { visual: transform(sl.visual, 1_500_000) } : {}),
                })),
              }
            : {}),
        },
      }
    }),
  }))
}

function deduplicateAssets(rounds: PortableRound[]): {
  rounds: PortableRound[]
  assets: Record<string, string>
} {
  const reserved = new Set<string>()
  mapRoundStrings(rounds, (value) => {
    for (const match of value.matchAll(ASSET_TOKEN_RE)) reserved.add(match[0])
    return value
  })
  const uriToToken = new Map<string, string>()
  const assets: Record<string, string> = {}
  let assetBytes = 0

  const nextRounds = mapRoundStrings(rounds, (value) =>
    value.replace(ASSET_URI_RE, (uri) => {
      if (uri.length < MIN_DEDUP_ASSET_CHARS) return uri
      const existing = uriToToken.get(uri)
      if (existing) return existing
      if (uriToToken.size >= MAX_DEDUP_ASSETS) return uri
      const base = 'idk-asset:' + sha256Hex(uri).slice(0, 24)
      let token = base
      let suffix = 0
      while (reserved.has(token) || Object.hasOwn(assets, token)) {
        token = `${base}-${++suffix}`
      }
      if (assetBytes + token.length + uri.length > fileLimit) return uri
      assetBytes += token.length + uri.length
      uriToToken.set(uri, token)
      assets[token] = uri
      return token
    }),
  )
  return { rounds: nextRounds, assets }
}

function expandAssets(rounds: PortableRound[], assets?: Record<string, string>): PortableRound[] {
  if (!assets || !Object.keys(assets).length) return rounds
  let expandedBytes = encoder.encode(JSON.stringify(rounds)).byteLength
  if (expandedBytes > fileLimit) oversized()

  return mapRoundStrings(rounds, (value, maxLen) => {
    if (!value.includes('idk-asset:')) return value
    let fieldLen = value.length
    return value.replace(ASSET_TOKEN_RE, (token) => {
      if (!Object.hasOwn(assets, token)) return token
      const original = assets[token]
      const delta = original.length - token.length
      fieldLen += delta
      expandedBytes += delta
      if (expandedBytes > fileLimit || fieldLen > maxLen) oversized()
      return original
    })
  })
}

function sanitizeEvidenceText(value: string): string {
  return redactSensitive(value, {
    maxInputLength: 64_000,
    stripControls: false,
    redactEmailsAndPaths: true,
  })
}

function buildEvidence(
  source: Round[],
  state: Workspace,
  filled: ReadonlySet<string>,
  jobs?: Job[],
): PortableEvidence {
  const jobByTicket = new Map<string, Job>()
  for (const job of jobs ?? []) {
    const ticket = ticketOf(job)
    if (ticket && !jobByTicket.has(ticket)) jobByTicket.set(ticket, job)
  }
  const timeline: PortableEvidence['timeline'] = source.map((r, index) => ({
    round: index + 1,
    at: r.createdAt,
    action: r.action,
    decisions: (state.active === r.id ? state.decisions : r.decisions).map((d) =>
      sanitizeEvidenceText(d).slice(0, 8000),
    ),
  }))
  const checksSummary: PortableEvidence['checksSummary'] = []
  for (const r of source) {
    for (const c of r.candidates) {
      if (!filled.has(c.id) || !c.buildTicket) continue
      const buildChecks = jobByTicket.get(c.buildTicket)?.result?.build?.checks
      if (!buildChecks?.length) continue
      const checks = buildChecks.slice(0, 64).map((chk) => ({
        name: sanitizeEvidenceText(chk.name).slice(0, 200),
        status: chk.status,
      }))
      checksSummary.push({
        candidateId: c.id,
        passed: checks.filter((chk) => chk.status === 'passed').length,
        failed: checks.filter((chk) => chk.status === 'failed').length,
        checks,
      })
    }
  }
  return { timeline, checksSummary }
}

export type PortableReadResult = Pick<Project, 'title' | 'state'> & {
  evidence?: PortableEvidence
}

export function readProjectFile(body: string): PortableReadResult {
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
  const restoredRounds = data.version === PORTABLE_V2 ? expandAssets(data.rounds, data.assets) : data.rounds
  const rounds: Round[] = restoredRounds.map((r) => ({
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
  const evidence = data.version === PORTABLE_V2 ? data.evidence : undefined
  return evidence ? { title: data.title, state, evidence } : { title: data.title, state }
}

/** Merge rounds from an imported portable file into an existing workspace as fresh UUID-remapped branches.
 * Never imports execution tickets, build permissions, source connections, or overrides existing user decisions. */
export function mergePortableRounds(
  baseState: Workspace,
  incomingState: Workspace,
): { state: Workspace; addedRounds: number; addedCandidates: number } {
  const newUuid = () =>
    globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
          const r = (Math.random() * 16) | 0
          return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16)
        })
  const incomingRounds = incomingState.rounds ?? []
  if (!incomingRounds.length) throw new Error('합류할 탐색 회차가 없습니다.')
  if (baseState.rounds.length + incomingRounds.length > 500)
    throw new Error('프로젝트당 최대 500회차까지만 보관할 수 있습니다.')

  const roundMap = new Map<string, string>()
  const candMap = new Map<string, string>()
  for (const r of incomingRounds) {
    roundMap.set(r.id, newUuid())
    for (const c of r.candidates) candMap.set(c.id, newUuid())
  }

  let addedCandidates = 0
  const remappedRounds: Round[] = incomingRounds.map((r) => {
    const mappedCandidates = r.candidates.map((c) => {
      addedCandidates++
      return {
        id: candMap.get(c.id)!,
        angle: c.angle,
        content: c.content,
        rejected: c.rejected,
        reason: c.reason,
        notes: c.notes,
        selected: c.selected,
        decision: c.decision,
        submitError: c.content ? undefined : (c.submitError ?? '원본에 포함된 결과가 없습니다.'),
      }
    })
    const mappedPairReview = r.pairReview
      ? {
          ...r.pairReview,
          ids: r.pairReview.ids.map((oldId) => candMap.get(oldId) ?? oldId),
          answers: r.pairReview.answers.map((ans) => ({
            ...ans,
            leftId: ans.leftId ? (candMap.get(ans.leftId) ?? ans.leftId) : undefined,
            rightId: ans.rightId ? (candMap.get(ans.rightId) ?? ans.rightId) : undefined,
          })),
        }
      : undefined
    const mappedFollowUp = r.followUp
      ? {
          note: r.followUp.note,
          items: r.followUp.items.map((item) => ({ ...item, id: newUuid() })),
        }
      : undefined
    return {
      id: roundMap.get(r.id)!,
      createdAt: r.createdAt,
      action: r.action,
      goal: r.goal,
      change: r.change,
      format: r.format,
      strategy: r.strategy,
      parents: r.parents.flatMap((pid) => {
        const mapped = candMap.get(pid)
        return mapped ? [mapped] : []
      }),
      candidates: mappedCandidates,
      pins: r.pins.map((p) => ({
        ...p,
        id: newUuid(),
        candidateId: p.candidateId ? candMap.get(p.candidateId) : undefined,
      })),
      excluded: [...r.excluded],
      decisions: [...r.decisions],
      context: [],
      blind: r.blind,
      review: r.review,
      uploads: [],
      urls: [],
      search: false,
      nextAlternative: r.nextAlternative,
      followUp: mappedFollowUp,
      pairReview: mappedPairReview,
    }
  })

  const remappedEvals = (incomingState.evaluations ?? []).flatMap((ev) => {
    const mappedId = candMap.get(ev.candidateId)
    return mappedId ? [{ ...ev, candidateId: mappedId }] : []
  })
  const mergedEvals = [...(baseState.evaluations ?? []), ...remappedEvals].slice(-5000)
  const targetActive = roundMap.get(incomingState.active) ?? remappedRounds.at(-1)!.id
  const nextState: Workspace = {
    ...baseState,
    rounds: [...baseState.rounds, ...remappedRounds],
    active: targetActive,
    evaluations: mergedEvals.length ? mergedEvals : undefined,
  }
  return { state: nextState, addedRounds: remappedRounds.length, addedCandidates }
}

export type FileScope = 'current' | 'all'
export type PortableWriteOptions = {
  version?: 1 | 2
  includeEvidence?: boolean
  jobs?: Job[]
}
export type PortableBundleOptions = {
  compressed?: boolean
  includeEvidence?: boolean
  jobs?: Job[]
  version?: 1 | 2
}
export type PortableBundle = {
  bytes: Uint8Array
  filename: string
  mime: string
  stats: {
    rawBytes: number
    finalBytes: number
    dedupedAssets: number
  }
}

export function exportRounds(s: Workspace, scope: FileScope) {
  const current = activeRound(s)
  if (!current) throw new Error('결과가 있는 탐색을 먼저 열어 주세요.')
  return scope === 'all' ? s.rounds : [current]
}

function serializeProject(
  p: Pick<Project, 'title' | 'state'>,
  scope: FileScope,
  results: ReadonlyMap<string, Artifact>,
  opts?: PortableWriteOptions,
): { text: string; rawBytes: number; dedupedAssets: number } {
  const s = p.state
  const source = exportRounds(s, scope)
  const all = new Set(source.flatMap((r) => r.candidates.map((c) => c.id)))
  const filled = new Set<string>()
  const rounds: PortableRound[] = source.map((r) => {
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
      pairReview: pairReview?.ids.every((i) => filled.has(i)) ? pairReview : undefined,
      pins: pins.map((pin) =>
        pin.candidateId && !all.has(pin.candidateId) ? { ...pin, candidateId: undefined } : pin,
      ),
      parents: r.parents.filter((i) => all.has(i)),
    }
  })
  if (!filled.size) throw new Error('내보낼 수 있는 완성된 후보가 없습니다.')

  const version = opts?.version ?? (opts?.includeEvidence ? PORTABLE_V2 : PORTABLE_VERSION)
  const basePayload = {
    kind: 'idk.project' as const,
    title: p.title,
    active: activeRound(s)!.id,
    rounds,
    selection: s.selection.filter((i) => filled.has(i)),
    completed: s.completed && filled.has(s.completed.candidateId) ? s.completed : undefined,
    evaluations: s.evaluations?.filter((e) => filled.has(e.candidateId)),
  }

  let payload: unknown
  let dedupedAssets = 0
  const rawBytes = encoder.encode(JSON.stringify({ ...basePayload, version })).byteLength

  if (version === PORTABLE_V2) {
    const { rounds: dedupedRounds, assets } = deduplicateAssets(rounds)
    dedupedAssets = Object.keys(assets).length
    const evidence = opts?.includeEvidence ? buildEvidence(source, s, filled, opts.jobs) : undefined
    payload = {
      ...basePayload,
      version: PORTABLE_V2,
      rounds: dedupedRounds,
      ...(dedupedAssets ? { assets } : {}),
      ...(evidence ? { evidence } : {}),
    }
  } else {
    payload = {
      ...basePayload,
      version: PORTABLE_VERSION,
    }
  }

  const data = validate(payload)
  const text = JSON.stringify(data)
  // Reject oversized snapshots before offering a download.
  fits(text)
  return { text, rawBytes, dedupedAssets }
}

export function writeProjectFile(
  p: Pick<Project, 'title' | 'state'>,
  scope: FileScope,
  results: ReadonlyMap<string, Artifact> = new Map(),
  opts?: PortableWriteOptions,
): string {
  return serializeProject(p, scope, results, opts).text
}

export function writeProjectBundle(
  p: Pick<Project, 'title' | 'state'>,
  scope: FileScope,
  results: ReadonlyMap<string, Artifact> = new Map(),
  opts?: PortableBundleOptions,
): PortableBundle {
  const compressed = opts?.compressed ?? false
  const version = opts?.version ?? (compressed || opts?.includeEvidence ? PORTABLE_V2 : PORTABLE_VERSION)
  const { text, rawBytes, dedupedAssets } = serializeProject(p, scope, results, {
    version,
    includeEvidence: opts?.includeEvidence,
    jobs: opts?.jobs,
  })
  const safeBase = p.title.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'project'
  const jsonBytes = strToU8(text)
  if (compressed) {
    const zipped = zipSync({ 'project.json': jsonBytes }, { level: 6 })
    return {
      bytes: zipped,
      filename: safeBase + '.idk.zip',
      mime: 'application/zip',
      stats: {
        rawBytes,
        finalBytes: zipped.byteLength,
        dedupedAssets,
      },
    }
  }
  return {
    bytes: jsonBytes,
    filename: safeBase + '.idk.json',
    mime: 'application/json',
    stats: {
      rawBytes,
      finalBytes: jsonBytes.byteLength,
      dedupedAssets,
    },
  }
}

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
  )
}

export function readProjectBundle(input: string | Uint8Array): PortableReadResult {
  if (typeof input === 'string') return readProjectFile(input)
  if (!(input instanceof Uint8Array) || input.byteLength === 0)
    throw new Error('읽을 수 없는 프로젝트 파일입니다. UTF-8 JSON 형식인지 확인하세요.')
  if (input.byteLength > fileLimit) oversized()

  if (isZipMagic(input)) {
    let seenProjectJson = false
    let unpacked: Record<string, Uint8Array>
    try {
      assertSafeZip(input, {
        maxScanEntries: 1024,
        maxEntryBytes: fileLimit,
        maxTotalBytes: fileLimit,
        maxAcceptedEntries: 1,
        accept: (name) => name === 'project.json',
      })
      unpacked = unzipSync(input, {
        filter(entry) {
          if (entry.name !== 'project.json') return false
          if (seenProjectJson) throw new Error('duplicate')
          const effectiveSize = Math.max(entry.originalSize, entry.size)
          if (effectiveSize > fileLimit) throw new Error('oversized')
          seenProjectJson = true
          return true
        },
      })
    } catch (err) {
      if (
        (err instanceof ZipValidationError && err.reason === 'oversized') ||
        (err instanceof Error && err.message === 'oversized')
      )
        oversized()
      throw new Error('압축된 idk 프로젝트 파일을 열 수 없습니다. 파일 형식을 확인하세요.')
    }
    const content = unpacked['project.json']
    if (!content) throw new Error('압축 파일 안에 project.json이 없습니다.')
    if (content.byteLength > fileLimit) oversized()
    let jsonText: string
    try {
      jsonText = decoder.decode(content)
    } catch {
      throw new Error('읽을 수 없는 프로젝트 파일입니다. UTF-8 JSON 형식인지 확인하세요.')
    }
    return readProjectFile(jsonText)
  }

  let jsonText: string
  try {
    jsonText = decoder.decode(input)
  } catch {
    throw new Error('읽을 수 없는 프로젝트 파일입니다. UTF-8 JSON 형식인지 확인하세요.')
  }
  return readProjectFile(jsonText)
}
