export type { UsageReport } from './usage.ts'
export { applyEdits, editsBetween, allowedKey, type Edit } from './delta.ts'
export { assertSafeZip, ZipValidationError, type ZipBounds } from './zip.ts'
export { redactSensitive, type RedactOptions } from './redact.ts'
export { PreflightError, PostProviderError, UncertainOutcomeError } from './errors.ts'
import { z } from 'zod'

// A release can change without requiring a new runner wire protocol.
export const RELEASE = '0.2.0'
export const VERSION = 1 as const
export const WIRE_VERSION = VERSION
export const STATE_VERSION = 1 as const
export const PORTABLE_VERSION = 1 as const
export const PORTABLE_V2 = 2 as const
export const formats = {
  idea: '아이디어',
  plan: '제품 기획',
  prototype: 'UI·UX',
  document: '글쓰기',
  research: '정보 조사',
  decision: '비교·결정',
  data: '데이터',
  code: '개발',
  image: '이미지',
  diagram: '다이어그램',
  slide: '슬라이드',
} as const
export type Format = keyof typeof formats
export const strategies = {
  varied: '여러 방향',
  single: '단일 탐색',
  models: '모델 비교',
  team: '역할 분담',
  opposing: '반대 관점',
  converge: '세부 조정',
} as const
export type Strategy = keyof typeof strategies
export const proposalSchema = z
  .object({
    format: z.enum(Object.keys(formats) as [Format, ...Format[]]),
    strategy: z.enum(['varied', 'single', 'team', 'opposing', 'converge']),
    angles: z.array(z.string().trim().min(1).max(600)).min(1).max(6),
  })
  .refine(
    (v) =>
      (v.strategy === 'single') === (v.angles.length === 1) && new Set(v.angles).size === v.angles.length,
  )
export type Proposal = z.infer<typeof proposalSchema>
export const actions = {
  propose: '탐색 방향 추천',
  discuss: 'AI에게 질문',
  new: '새 탐색',
  refine: '이어서 개선',
  other: '다른 거',
  keep: '이것만 유지',
  rethink: '전제부터 다시',
  reset: '처음부터 다시',
  branch: '분기',
  mix: '조합',
  implement: '구현',
  repair: '오류 수정',
  edit: '직접 편집',
} as const
export type Action = keyof typeof actions
export type Location = 'local' | 'cloud'
export type Source = { kind: 'local' | 'github'; ref: string }
export type Via = 'server' | 'runner'
export type Role = 'planner' | 'designer' | 'developer' | 'reviewer'
export type Route = { via: Via; provider: string; model: string; reasoning?: string; auth?: 'oauth' | 'host' }
export type CoreCapability =
  | 'images'
  | 'files'
  | 'tools'
  | 'streaming'
  | 'cancel'
  | 'resume'
  | 'usage'
  | 'cost'
  | 'reasoning'
  | 'tokenLimit'
export type ExtendedCapability = 'structuredOutput' | 'promptCaching' | 'webSearch' | 'imageGeneration'
export type Capability = CoreCapability | ExtendedCapability
export type Connection = {
  id: string
  via: Via
  auth?: Route['auth']
  name: string
  kind: 'api' | 'harness'
  available: boolean
  models: string[]
  capabilities: Record<CoreCapability, boolean> & Partial<Record<ExtendedCapability, boolean>>
  pricing?: Record<
    string,
    { input: number; output: number; cachedInput?: number; source?: 'env' | 'catalog' | 'builtin' }
  >
}
export interface Options {
  release?: string
  version: 1
  providers: Connection[]
  runner: { connected: boolean; label?: string; paired: boolean; release?: string }
  server: { local: boolean; cloud: boolean; search: boolean }
  remote?: { local: boolean; cloud: boolean; search: boolean }
}
export type Attachment = { id: string; name: string; mimeType: string; size: number }
export type Citation = { url: string; title: string; quote?: string }
export type ElementPin = { selector: string; html: string; file: string }
export type Constraint = {
  id: string
  label: string
  value: string
  candidateId?: string
  element?: ElementPin
}
export type Part = { label: string; value: string }
export type Chart = { columns: string[]; rows: string[][]; weights?: number[] }
export type MediaAsset = {
  src: string
  alt: string
  width?: number
  height?: number
  prompt?: string
}
export type DiagramData = {
  kind: 'mermaid' | 'svg'
  code: string
}
export type SlideLayout = 'cover' | 'content' | 'two-column' | 'quote' | 'metric' | 'image'
export type SlideItem = {
  id: string
  title: string
  body: string
  notes?: string
  layout?: SlideLayout
  visual?: string
}
export type PinStatus = {
  id: string
  label: string
  status: 'verified' | 'repaired' | 'unverified' | 'violated'
  detail?: string
}
export type Artifact = {
  proposal?: Proposal
  title: string
  summary: string
  markdown: string
  parts: Part[]
  files: Record<string, string>
  sources: Citation[]
  table?: Chart
  assumption?: string
  checks?: { selector: string; text?: string }[]
  media?: MediaAsset[]
  diagram?: DiagramData
  slides?: SlideItem[]
}
export type Usage = {
  input?: number
  output?: number
  costUsd?: number
  cachedInput?: number
  reasoningTokens?: number
  durationMs?: number
}
export type Check = { name: string; status: 'passed' | 'failed' | 'unknown' | 'skipped'; detail?: string }
export type Inspect = { paths: string[]; truncated: boolean; digest: string }
export const channelSchema = z.enum(['git', 'site'])
export type Channel = z.infer<typeof channelSchema>
export const publicationTarget = z.object({
  name: z.string().min(1).max(800),
  seal: z.string().regex(/^[0-9a-f]{64}$/),
})
export const publicationSchema = z.object({
  git: publicationTarget
    .extend({
      paths: z.array(z.string().min(1).max(500)).min(1).max(4096),
      parented: z.boolean().optional(),
    })
    .optional(),
  site: publicationTarget.extend({ name: z.url({ protocol: /^https$/ }).max(800) }).optional(),
})
export type Publication = z.infer<typeof publicationSchema>
export type A11yViolationSummary = { id: string; impact: string; help: string; count: number }
export type Build = {
  publication?: Publication
  buildId: string
  checks: Check[]
  diff: string
  preview?: string
  changedPaths: string[]
  canApply: boolean
  location: Location
  sourceDigest?: string
  previewTruncated?: boolean
  error?: string
  screenshots?: { desktop?: string; mobile?: string }
  consoleErrors?: string[]
  brokenImages?: string[]
  a11yViolations?: A11yViolationSummary[]
}
export type StreamDelta = { text?: string; reasoning?: string }
export type Outcome = {
  usage?: Usage
  artifact?: Artifact
  build?: Build
  inspect?: Inspect
  published?: { channel: Channel; buildId: string; seal: string; revision?: string }
  applied?: { applied: string[]; digest: string }
  sourceDigest?: string
  warnings?: string[]
  pinStatuses?: PinStatus[]
  model?: string
}
export type Job = {
  /** Index entries carry no executable payload, attachment, logs or artifact body. */
  deferred?: boolean
  caption?: string
  abstract?: string
  id: string
  projectId: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'
  error?: string
  payload: Record<string, unknown>
  result?: Outcome
  logs: string[]
  createdAt: string
  updatedAt: string
  cancelRequested: boolean
}
export type Candidate = {
  id: string
  angle: string
  route?: Route
  ticket?: string
  buildTicket?: string
  appliedTicket?: string
  // Manual edits and samples live here. Model outputs stay immutable in the job store.
  content?: Artifact
  rejected?: boolean
  reason?: string
  selected?: boolean
  notes?: string
  decision?: string
  submitError?: string
}
export type Exchange = { question: string; at: string; ticket: string; parents: string[] }
export type PairChoice = 'left' | 'right' | 'both' | 'neither' | 'skip'
export type PairResponse = {
  choice: PairChoice
  note: string
  leftId?: string
  rightId?: string
  criterion?: string
}
export type PairReview = {
  ids: string[]
  answers: PairResponse[]
  criteria?: string[]
  adaptive?: boolean
}
export type FollowUp = { note: string; items: { id: string; label: string; done: boolean }[] }
export type Round = {
  nextAlternative?: number
  followUp?: FollowUp
  pairReview?: PairReview
  id: string
  createdAt: string
  action: Action
  goal: string
  change: string
  format: Format
  strategy: Strategy
  parents: string[]
  candidates: Candidate[]
  pins: Constraint[]
  excluded: string[]
  decisions: string[]
  context: string[]
  blind: boolean
  review?: string
  chat?: Exchange[]
  uploads: Attachment[]
  urls: string[]
  search: boolean
  projectFiles?: { source: Source; paths: string[]; digest: string }
}
export type Budget = {
  scope: 'project' | 'exploration'
  maxTokens?: number
  maxCostUsd?: number
  maxSeconds?: number
}
export type Settings = {
  location: Location
  via: Via
  strategy: Strategy
  count: number
  blind: boolean
  route?: Route
  roles: Partial<Record<Role, Route>>
  alternatives: Route[]
  maxTokens?: number
  timeoutSec: number
  budget?: Budget
  source?: Source
  autoPersonalize: boolean
}
export type Workspace = {
  version: 1
  rounds: Round[]
  active: string
  settings: Settings
  pins: Constraint[]
  excluded: string[]
  decisions: string[]
  context: string[]
  selection: string[]
  draft: string
  hypothesis?: string
  sourceContext?: { source: Source; paths: string[]; digest: string }
  sample?: string
  unconfirmed?: Dispatch[]
  completed?: { candidateId: string; at: string }
  evaluations?: { candidateId: string; useful: boolean; unexpected: boolean; note: string; at: string }[]
}
export type Bucket = 'active' | 'archive' | 'trash'
export type ProjectSummary = {
  rounds: number
  candidates: number
  progress: 'empty' | 'exploring' | 'decided'
  format?: Format
  caption: string
  next?: string
  pins: number
  decisions: number
}
export type ProjectInfo = {
  id: string
  title: string
  revision: number
  updatedAt: string
  starred?: boolean
  bucket?: Bucket
  info?: ProjectSummary
}
export type Checkpoint = {
  id: string
  name: string
  createdAt: string
  revision: number
  kind: 'manual' | 'recovery' | 'automatic'
  rounds: number
}
export type ProjectMatch = {
  id: string
  title: string
  label: string
  roundId?: string
  candidateId?: string
}

export type Project = ProjectInfo & { state: Workspace }
export type Session = {
  user: { id: string; email: string } | null
  mode: 'self' | 'public'
  canRegister: boolean
  openrouter: boolean
}
export const ticketOf = (run: Job) => String(run.payload.ticket ?? '')
export const isActive = (run: Pick<Job, 'status'>) => run.status === 'queued' || run.status === 'running'
const id = z.string().min(1).max(100)
export const safeTextSchema = z.string().refine((s) => !s.includes('\0') && s.isWellFormed())
export const safePathSchema = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.includes('\\') &&
      !/^[a-zA-Z]:/.test(p) &&
      !/[\0\r\n]/.test(p) &&
      p.isWellFormed() &&
      !p
        .split('/')
        .some((f) => !f || ['.', '..', '.git', '__proto__', 'prototype', 'constructor'].includes(f)),
  )
const safePath = safePathSchema
const files = z.record(safePath, safeTextSchema.max(1_500_000)).refine((v) => Object.keys(v).length <= 180)
export const citationSchema = z.object({
  url: z.url({ protocol: /^https$/ }).max(2048),
  title: safeTextSchema.max(500),
  quote: safeTextSchema.max(1200).optional(),
})
export const tableSchema = z
  .object({
    columns: z.array(safeTextSchema.max(1000)).min(2).max(24),
    rows: z
      .array(z.array(safeTextSchema.max(1000)).max(24))
      .min(1)
      .max(1000),
    weights: z.array(z.number().nonnegative()).max(23).optional(),
  })
  .refine((t) => t.rows.every((row) => row.length === t.columns.length))
export const mediaAssetSchema = z.object({
  src: safeTextSchema.max(2_000_000),
  alt: safeTextSchema.max(500),
  width: z.number().int().positive().max(16384).optional(),
  height: z.number().int().positive().max(16384).optional(),
  prompt: safeTextSchema.max(4000).optional(),
})
export const diagramSchema = z.object({
  kind: z.enum(['mermaid', 'svg']),
  code: safeTextSchema.max(200_000),
})
export const slideSchema = z.object({
  id: safeTextSchema.min(1).max(100),
  title: safeTextSchema.max(300),
  body: safeTextSchema.max(20_000),
  notes: safeTextSchema.max(10_000).optional(),
  layout: z.enum(['cover', 'content', 'two-column', 'quote', 'metric', 'image']).optional(),
  visual: safeTextSchema.max(1_500_000).optional(),
})
export const pinStatusSchema = z.object({
  id,
  label: safeTextSchema.max(160),
  status: z.enum(['verified', 'repaired', 'unverified', 'violated']),
  detail: safeTextSchema.max(400).optional(),
})
export const usageSchema = z.object({
  input: z.number().int().nonnegative().optional(),
  output: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  cachedInput: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
})
const source = z.object({ kind: z.enum(['local', 'github']), ref: z.string().trim().min(1).max(2048) })
const route = z.object({
  provider: id,
  model: z.string().max(250),
  via: z.enum(['server', 'runner']),
  reasoning: z.string().max(26).optional(),
  auth: z.enum(['oauth', 'host']).optional(),
})
const part = z.object({ label: safeTextSchema.max(160), value: safeTextSchema.max(16000) })
const element = z.object({
  selector: safeTextSchema.max(1200),
  html: safeTextSchema.max(30000),
  file: safePath,
})
const pin = part.extend({ id, candidateId: id.optional(), element: element.optional() })
const check = z.object({ selector: safeTextSchema.max(500), text: safeTextSchema.max(200).optional() })
export const artifactSchema = z
  .object({
    title: safeTextSchema.max(300),
    summary: safeTextSchema.max(12000),
    markdown: safeTextSchema.max(300000),
    assumption: safeTextSchema.max(12000).optional(),
    proposal: proposalSchema.optional(),
    files,
    parts: z.array(part).max(120),
    sources: z.array(citationSchema).max(60),
    table: tableSchema.optional(),
    checks: z.array(check).max(24).optional(),
    media: z.array(mediaAssetSchema).max(12).optional(),
    diagram: diagramSchema.optional(),
    slides: z.array(slideSchema).max(60).optional(),
  })
  .refine(
    (a) =>
      !!(
        a.summary.trim() ||
        a.markdown.trim() ||
        Object.keys(a.files).length ||
        a.table ||
        a.media?.length ||
        a.diagram?.code.trim() ||
        a.slides?.length
      ),
  )
export { files as artifactFilesSchema, pin as constraintSchema, part as partSchema, check as checkSchema }
const paths = z.array(safePath).max(180)
const args = z.array(z.string().max(1024)).min(1).max(48)
const common = z.object({
  version: z.literal(VERSION),
  ticket: id,
  explorationId: id,
  via: z.enum(['runner', 'server']),
  limits: z.object({
    timeoutSec: z.number().int().min(5).max(1800),
    maxTokens: z.number().int().min(256).max(500000).optional(),
    maxCostUsd: z.number().positive().optional(),
  }),
  budget: z
    .object({
      scope: z.enum(['project', 'exploration']),
      explorationId: id,
      maxTokens: z.number().positive().optional(),
      maxCostUsd: z.number().positive().optional(),
      maxSeconds: z.number().positive().optional(),
    })
    .optional(),
  estimate: z
    .object({
      tokens: z.number().nonnegative(),
      costUsd: z.number().nonnegative().optional(),
      seconds: z.number().nonnegative(),
    })
    .optional(),
})
const binding = z.strictObject({ candidateId: z.uuid(), revision: z.number().int().positive() }).optional()
export const jobSchema = z.discriminatedUnion('kind', [
  common.extend({ kind: z.literal('inspect'), source }),
  common
    .extend({
      kind: z.literal('publish'),
      via: z.literal('runner'),
      channel: channelSchema,
      buildId: z.uuid(),
      runId: z.uuid(),
      seal: publicationTarget.shape.seal,
      confirmed: z.literal(true),
      gitMode: z.enum(['orphan', 'parented']).optional(),
    })
    .strict(),
  common.extend({ kind: z.literal('apply'), binding, buildId: id, paths: paths.optional() }),
  common.extend({
    kind: z.literal('build'),
    binding,
    source: source.optional(),
    sourceDigest: id.optional(),
    location: z.enum(['local', 'cloud']),
    files,
    cloudConsent: z.boolean(),
    checks: z.array(check).max(24).optional(),
    deletePaths: paths.optional(),
    commands: z
      .object({
        build: args.optional(),
        test: args.optional(),
        dev: args.optional(),
        port: z.number().int().min(1).max(65535).optional(),
      })
      .optional(),
  }),
  common.extend({
    kind: z.literal('generate'),
    route,
    conversation: z
      .array(z.object({ question: z.string().max(6000), answer: z.string().max(8000) }))
      .max(4)
      .optional(),
    goal: z.string().max(32000),
    change: z.string().max(32000),
    action: z.enum(Object.keys(actions) as [Action, ...Action[]]),
    format: z.enum(Object.keys(formats) as [Format, ...Format[]]),
    strategy: z.enum(Object.keys(strategies) as [Strategy, ...Strategy[]]),
    angle: z.string().min(1).max(1000),
    role: z.enum(['planner', 'designer', 'developer', 'reviewer']),
    count: z.number().int().positive().max(6),
    pins: z.array(pin).max(50),
    excluded: z.array(z.string().max(4000)).max(80),
    decisions: z.array(z.string().max(8000)).max(80),
    context: z.array(z.string().max(3000)).max(100),
    uploads: z.array(id).max(10),
    parents: z
      .array(
        z.object({
          id,
          title: z.string().max(300),
          summary: z.string().max(12000),
          markdown: z.string().max(300000),
          files,
          table: tableSchema.optional(),
          sources: z.array(citationSchema).max(60).optional(),
          media: z.array(mediaAssetSchema).max(12).optional(),
          diagram: diagramSchema.optional(),
          slides: z.array(slideSchema).max(60).optional(),
        }),
      )
      .max(6),
    urls: z.array(z.url({ protocol: /^https$/ }).max(2048)).max(6),
    search: z.boolean(),
    projectFiles: z.object({ source, paths, digest: id }).optional(),
    sourceConsent: z.boolean().optional(),
  }),
])
export type Payload = z.infer<typeof jobSchema>
export type ExecutionRequest = Extract<Payload, { kind: 'build' | 'apply' }>
/** The enqueue transaction and client projection must advance the same immutable candidate. */
export function bindExecution(state: Workspace, request: ExecutionRequest): Workspace | undefined {
  const binding = request.binding
  if (!binding || state?.active !== request.explorationId || !Array.isArray(state.rounds)) return
  const round = state.rounds.find((r) => r?.id === state.active)
  if (!round || !Array.isArray(round.candidates)) return
  const candidate = round.candidates.find((c) => c?.id === binding.candidateId)
  if (!candidate || candidate.rejected || (request.kind === 'apply' && !candidate.buildTicket)) return
  const next =
    request.kind === 'build'
      ? { ...candidate, buildTicket: request.ticket, appliedTicket: undefined }
      : { ...candidate, appliedTicket: request.ticket }
  return {
    ...state,
    rounds: state.rounds.map((r) =>
      r === round ? { ...r, candidates: r.candidates.map((c) => (c === candidate ? next : c)) } : r,
    ),
  }
}
export type Generation = Extract<Payload, { kind: 'generate' }>
type Identity = 'ticket' | 'route' | 'via' | 'role' | 'angle'
export type Dispatch = {
  request: Omit<Generation, Identity | 'parents'>
  targets: Pick<Generation, Identity>[]
  parentIds: string[]
}
export type BuildPayload = Extract<Payload, { kind: 'build' }>
export type RunInput = {
  user: string
  project: string
  payload: Payload
  uploads: { name: string; mimeType: string; data: string }[]
}
export type RunnerInfo = {
  release?: string
  protocol?: number
  label: string
  providers: Omit<Connection, 'via'>[]
  local: boolean
  cloud: boolean
  search: boolean
}
