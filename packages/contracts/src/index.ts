export type { UsageReport } from './usage.ts'
export type { AgUiEvent, AgUiEventType, AgUiJsonPatchOp } from './agui.ts'
export { AGUI_INLINE_NOTIFY_MAX_BYTES, isAgUiEventType } from './agui.ts'
export { applyEdits, editsBetween, allowedKey, type Edit } from './delta.ts'
export { assertSafeZip, ZipValidationError, type ZipBounds } from './zip.ts'
export { redactSensitive, type RedactOptions } from './redact.ts'
export { PreflightError, PostProviderError, UncertainOutcomeError } from './errors.ts'
export {
  A2UI_NODE_TYPES,
  BILLABLE_JOB_KINDS,
  isBillableJobKind,
  isGenerationPayload,
  RELEASE,
  VERSION,
  WIRE_VERSION,
  STATE_VERSION,
  PORTABLE_VERSION,
  PORTABLE_V2,
  formats,
  strategies,
  actions,
  ticketOf,
  isActive,
  bindExecution,
  supportsImageModel,
  type BillableJobKind,
  type Format,
  type Strategy,
  type Action,
} from './lite.ts'
import {
  A2UI_NODE_TYPES,
  actions,
  formats,
  strategies,
  VERSION,
  type Action,
  type Format,
  type Strategy,
} from './lite.ts'
import { z } from 'zod'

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
  modelCapabilities?: Record<string, Partial<Record<Capability, boolean>>>
  pricing?: Record<
    string,
    { input: number; output: number; cachedInput?: number; source?: 'env' | 'catalog' | 'builtin' }
  >
}
export type ProbeResult = {
  id: string
  available: boolean
  version?: string
  status: 'unconfigured' | 'configured' | 'handshake' | 'error'
  detail?: string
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
export type ElementPin = { selector: string; html: string; file: string; appNodeId?: string }
export type A2UINodeType = (typeof A2UI_NODE_TYPES)[number]
export type A2UINode = {
  id: string
  type: A2UINodeType
  props?: Record<string, string | number | boolean | null | string[] | number[]>
  bind?: string
  action?: { name: string; payload?: Record<string, string | number | boolean> }
  children?: A2UINode[]
}
export type A2UIDocument = {
  mode: 'a2ui'
  catalogVersion: '1.0'
  rootId: string
  nodes: A2UINode[]
  dataModel: Record<string, unknown>
}
export type McpAppCapability = 'state_sync' | 'theme_tokens' | 'emit_event' | 'read_context'
export type McpAppManifest = {
  mode: 'mcp_app'
  entryHtml: string
  capabilities: McpAppCapability[]
  declaredActions: { name: string; label: string; schema: Record<string, unknown> }[]
  preferredHeight?: number
  resourceUri?: string
}
export type AppArtifactData = A2UIDocument | McpAppManifest
export type AgentCardSummary = {
  id: string
  name: string
  description: string
  url: string
  protocolVersion: string
  capabilities: {
    streaming: boolean
    pushNotifications: boolean
    stateTransitionHistory: boolean
  }
  skills: { id: string; name: string; tags: string[] }[]
  digest: string
}
export type CritiqueEntry = {
  criticCandidateId: string
  targetCandidateId: string
  strengths: string[]
  weaknesses: string[]
  concreteFixes: string[]
  ticket: string
}
export type CritiqueRoundMeta = {
  mode: 'reciprocal' | 'panel'
  sourceCandidateIds: string[]
  critiques: CritiqueEntry[]
  synthesizedCandidateId?: string
  showReasoningAfterPick: boolean
}
export type ElicitationCardOption = {
  id: string
  title: string
  summary: string
  previewHint?: {
    layout: 'compact' | 'spacious' | 'split' | 'editorial' | 'data'
    accentHex?: string
  }
  tradeoff?: string
}
export type ElicitationForm = {
  id: string
  questions: {
    id: string
    prompt: string
    kind: 'single' | 'multi'
    options: ElicitationCardOption[]
    allowOther: boolean
  }[]
  expiresInSec?: number
}
export type McpResourceSummary = {
  sourceId: string
  uri: string
  name: string
  mimeType?: string
  size?: number
}
export type McpResourceContext = {
  sourceId: string
  uri: string
  name: string
  mimeType?: string
  text: string
  truncated?: boolean
}
export type RunnerCapabilities = {
  mcpRead?: boolean
  agui?: boolean
  a2a?: boolean
  astMerge?: boolean
  worktreeRace?: boolean
}
export type AstUnitKind =
  | 'import'
  | 'export'
  | 'function'
  | 'component'
  | 'hook'
  | 'class'
  | 'type'
  | 'const'
  | 'css_rule'
  | 'css_root_tokens'
  | 'html_section'
export type AstLanguage = 'ts' | 'tsx' | 'js' | 'jsx' | 'css' | 'html' | 'json' | 'py' | 'rs'
export type AstUnit = {
  id: string
  candidateId: string
  path: string
  language: AstLanguage
  kind: AstUnitKind
  name: string
  startByte: number
  endByte: number
  startLine: number
  endLine: number
  code: string
  dependsOn: string[]
  exported: boolean
}
export type AstMixPlan = {
  title: string
  baseCandidateId?: string
  files: {
    path: string
    strategy: 'whole_file' | 'unit_pick' | 'mergiraf_3way'
    sourceCandidateId?: string
    selectedUnitIds?: string[]
    conflictResolutions?: Record<string, 'left' | 'right' | 'both' | { custom: string }>
  }[]
}
export type SemanticAxis = {
  id: string
  label: string
  lowLabel: string
  highLabel: string
  source: 'manual' | 'heuristic' | 'ai_suggested'
  min: number
  max: number
}
export type MapElitesCellCoord = { x: number; y: number }
export type CandidatePlacement = {
  candidateId: string
  xValue: number
  yValue: number
  origin: 'manual' | 'heuristic' | 'ai_suggested'
  updatedAt: string
}
export type MapElitesSpace = {
  gridSize: 3 | 4 | 5 | 6
  xAxis: SemanticAxis
  yAxis: SemanticAxis
  placements: Record<string, CandidatePlacement>
  fitnessMetric: 'pair_rating' | 'checks_passed' | 'manual_only'
}
export type PreferenceHypothesisStatus = 'pending' | 'accepted_round' | 'promoted_long_term' | 'dismissed'
export type PreferenceHypothesis = {
  id: string
  statement: string
  evidence: {
    pairAnswerIndices: number[]
    noteQuotes: string[]
    confidence: 'low' | 'medium' | 'high'
  }
  status: PreferenceHypothesisStatus
  createdAt: string
  resolvedAt?: string
}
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
  app?: AppArtifactData
  critiques?: CritiqueEntry[]
  elicitation?: ElicitationForm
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
export const captureStates = ['loading', 'empty', 'error', 'long'] as const
export type CaptureState = (typeof captureStates)[number]
export const captureStateSchema = z.enum(captureStates)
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
  stateScreenshots?: Partial<Record<CaptureState, string>>
  consoleErrors?: string[]
  brokenImages?: string[]
  a11yViolations?: A11yViolationSummary[]
  evalGate?: EvalGateSummary
}
export type ReplayStep = {
  id: string
  atMs: number
  kind: 'click' | 'input' | 'change' | 'key' | 'scroll' | 'a2ui_action'
  selector?: string
  appNodeId?: string
  role?: string
  label?: string
  value?: string
  key?: string
  scrollY?: number
}
export type AcceptanceCriterion = {
  id: string
  label: string
  steps?: ReplayStep[]
  assertSelector?: string
  assertText?: string
}
export type AcceptanceResult = {
  id: string
  label: string
  status: 'passed' | 'failed' | 'unknown'
  screenshot?: string
  detail?: string
}
export type WebVitalsMetrics = {
  lcpMs?: number
  cls?: number
  domNodes: number
  jsBytes: number
}
export type EvalGateSummary = {
  vitals?: WebVitalsMetrics
  securityChecks?: Check[]
  acceptanceResults?: AcceptanceResult[]
  replaySteps?: ReplayStep[]
}
export type WorktreeRaceSlot = {
  candidateId: string
  route: Route
  angle: string
  maxCostUsd?: number
  maxTokens?: number
}
export type WorktreeRaceConfig = {
  sandbox: 'docker' | 'e2b' | 'daytona'
  networkMode: 'none' | 'registry_only'
  maxIterations: number
  slots: WorktreeRaceSlot[]
}
export type WorktreeRaceSlotResult = {
  candidateId: string
  label: string
  status: 'passed' | 'failed' | 'cancelled' | 'unknown'
  diff: string
  changedPaths: string[]
  checks: Check[]
  preview?: string
  usage?: Usage
  cleanup: 'passed' | 'unknown'
  error?: string
}
export type StreamDelta = { text?: string; reasoning?: string; agui?: import('./agui.ts').AgUiEvent }
export type Outcome = {
  usage?: Usage
  artifact?: Artifact
  build?: Build
  inspect?: Inspect
  published?: { channel: Channel; buildId: string; seal: string; revision?: string }
  applied?: { applied: string[]; digest: string }
  race?: { raceId: string; slots: WorktreeRaceSlotResult[]; cleanup: 'passed' | 'unknown' }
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
  critiqueMeta?: CritiqueRoundMeta
  elicitation?: { form: ElicitationForm; selections?: Record<string, string[]>; skipped?: boolean }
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
  mapElites?: MapElitesSpace
  hypotheses?: PreferenceHypothesis[]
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
  candidates?: number
  pins?: number
  decisions?: number
}
export type ProjectMatch = {
  id: string
  title: string
  label: string
  roundId?: string
  candidateId?: string
}

export type ExplorationPresetConfig = {
  format?: Format
  strategy?: Strategy
  count?: number
  angles?: string[]
  pairCriteria?: string[]
  checkItems?: string[]
}

export type ExplorationPreset = {
  id: string
  name: string
  config: ExplorationPresetConfig
  createdAt: string
  updatedAt: string
}

export type Project = ProjectInfo & { state: Workspace }
export type Session = {
  user: { id: string; email: string } | null
  mode: 'self' | 'public'
  canRegister: boolean
  openrouter: boolean
}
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
  appNodeId: safeTextSchema
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9_-]+$/)
    .optional(),
})
const pin = part.extend({ id, candidateId: id.optional(), element: element.optional() })
const check = z.object({ selector: safeTextSchema.max(500), text: safeTextSchema.max(200).optional() })

function countA2UINodes(nodes: readonly A2UINode[], depth = 1): { count: number; maxDepth: number } {
  let count = 0
  let maxDepth = depth
  for (const node of nodes) {
    count++
    if (node.children?.length) {
      const child = countA2UINodes(node.children, depth + 1)
      count += child.count
      if (child.maxDepth > maxDepth) maxDepth = child.maxDepth
    }
  }
  return { count, maxDepth }
}

const a2uiScalarProp = z.union([
  safeTextSchema.max(4000),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(safeTextSchema.max(400)).max(100),
  z.array(z.number().finite()).max(100),
])

export const a2uiNodeSchema: z.ZodType<A2UINode> = z.lazy(() =>
  z.strictObject({
    id: safeTextSchema
      .min(1)
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/),
    type: z.enum(A2UI_NODE_TYPES),
    props: z.record(z.string().max(40), a2uiScalarProp).optional(),
    bind: safeTextSchema
      .regex(/^\/[a-zA-Z0-9_/-]*$/)
      .max(160)
      .optional(),
    action: z
      .strictObject({
        name: safeTextSchema.regex(/^[a-zA-Z0-9._-]+$/).max(80),
        payload: z
          .record(z.string().max(40), z.union([safeTextSchema.max(400), z.number().finite(), z.boolean()]))
          .optional(),
      })
      .optional(),
    children: z.array(a2uiNodeSchema).max(60).optional(),
  }),
)

export const a2uiDocumentSchema = z
  .strictObject({
    mode: z.literal('a2ui'),
    catalogVersion: z.literal('1.0'),
    rootId: safeTextSchema
      .min(1)
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/),
    nodes: z.array(a2uiNodeSchema).min(1).max(400),
    dataModel: z.record(z.string().max(120), z.unknown()).refine((model) => {
      try {
        return new TextEncoder().encode(JSON.stringify(model)).byteLength <= 256 * 1024
      } catch {
        return false
      }
    }),
  })
  .refine((doc) => {
    const { count, maxDepth } = countA2UINodes(doc.nodes)
    return count <= 400 && maxDepth <= 12
  })

export const mcpAppManifestSchema = z.strictObject({
  mode: z.literal('mcp_app'),
  entryHtml: safePathSchema,
  capabilities: z.array(z.enum(['state_sync', 'theme_tokens', 'emit_event', 'read_context'])).max(4),
  declaredActions: z
    .array(
      z.strictObject({
        name: safeTextSchema
          .min(1)
          .max(80)
          .regex(/^[a-zA-Z0-9._-]+$/),
        label: safeTextSchema.min(1).max(120),
        schema: z.record(z.string().max(80), z.unknown()),
      }),
    )
    .max(32),
  preferredHeight: z.number().int().min(120).max(4000).optional(),
  resourceUri: safeTextSchema
    .regex(/^ui:\/\/[a-zA-Z0-9._/-]+$/)
    .max(400)
    .optional(),
})

export const appArtifactSchema = z.discriminatedUnion('mode', [a2uiDocumentSchema, mcpAppManifestSchema])

export const a2aCardSchema = z.strictObject({
  id,
  name: safeTextSchema.min(1).max(120),
  description: safeTextSchema.max(1000),
  url: z.url({ protocol: /^https?$/ }).max(1024),
  protocolVersion: z.string().min(1).max(32),
  capabilities: z.object({
    streaming: z.boolean(),
    pushNotifications: z.boolean(),
    stateTransitionHistory: z.boolean(),
  }),
  skills: z
    .array(
      z.object({
        id: safeTextSchema.min(1).max(80),
        name: safeTextSchema.min(1).max(120),
        tags: z.array(safeTextSchema.max(40)).max(12),
      }),
    )
    .max(32),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
})

export const critiqueEntrySchema = z.strictObject({
  criticCandidateId: id,
  targetCandidateId: id,
  strengths: z.array(safeTextSchema.max(600)).max(12),
  weaknesses: z.array(safeTextSchema.max(600)).max(12),
  concreteFixes: z.array(safeTextSchema.max(800)).max(12),
  ticket: id,
})

export const critiqueRoundMetaSchema = z.strictObject({
  mode: z.enum(['reciprocal', 'panel']),
  sourceCandidateIds: z.array(id).min(2).max(6),
  critiques: z.array(critiqueEntrySchema).max(24),
  synthesizedCandidateId: id.optional(),
  showReasoningAfterPick: z.boolean(),
})

export const elicitationOptionSchema = z.strictObject({
  id: safeTextSchema.min(1).max(80),
  title: safeTextSchema.min(1).max(120),
  summary: safeTextSchema.max(300),
  previewHint: z
    .strictObject({
      layout: z.enum(['compact', 'spacious', 'split', 'editorial', 'data']),
      accentHex: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
    })
    .optional(),
  tradeoff: safeTextSchema.max(240).optional(),
})

export const elicitationFormSchema = z.strictObject({
  id: safeTextSchema.min(1).max(100),
  questions: z
    .array(
      z.strictObject({
        id: safeTextSchema.min(1).max(80),
        prompt: safeTextSchema.min(1).max(300),
        kind: z.enum(['single', 'multi']),
        options: z.array(elicitationOptionSchema).min(2).max(3),
        allowOther: z.boolean(),
      }),
    )
    .min(1)
    .max(3),
  expiresInSec: z.number().int().min(30).max(3600).optional(),
})

export const mcpResourceContextSchema = z.strictObject({
  sourceId: safeTextSchema.min(1).max(80),
  uri: safeTextSchema.min(1).max(1024),
  name: safeTextSchema.min(1).max(240),
  mimeType: safeTextSchema.max(120).optional(),
  text: safeTextSchema.max(131_072),
  truncated: z.boolean().optional(),
})

export const replayStepSchema = z.strictObject({
  id: safeTextSchema.min(1).max(80),
  atMs: z.number().nonnegative().max(3_600_000),
  kind: z.enum(['click', 'input', 'change', 'key', 'scroll', 'a2ui_action']),
  selector: safeTextSchema.max(500).optional(),
  appNodeId: safeTextSchema.max(80).optional(),
  role: safeTextSchema.max(60).optional(),
  label: safeTextSchema.max(120).optional(),
  value: safeTextSchema.max(1000).optional(),
  key: safeTextSchema.max(40).optional(),
  scrollY: z.number().finite().min(0).max(100_000).optional(),
})

export const acceptanceCriterionSchema = z.strictObject({
  id: safeTextSchema.min(1).max(80),
  label: safeTextSchema.min(1).max(160),
  steps: z.array(replayStepSchema).max(40).optional(),
  assertSelector: safeTextSchema.max(500).optional(),
  assertText: safeTextSchema.max(200).optional(),
})

export const evalGateSummarySchema = z.strictObject({
  vitals: z
    .strictObject({
      lcpMs: z.number().nonnegative().optional(),
      cls: z.number().nonnegative().optional(),
      domNodes: z.number().int().nonnegative(),
      jsBytes: z.number().int().nonnegative(),
    })
    .optional(),
  securityChecks: z
    .array(
      z.strictObject({
        name: safeTextSchema.max(160),
        status: z.enum(['passed', 'failed', 'unknown', 'skipped']),
        detail: safeTextSchema.max(600).optional(),
      }),
    )
    .max(32)
    .optional(),
  acceptanceResults: z
    .array(
      z.strictObject({
        id: safeTextSchema.max(80),
        label: safeTextSchema.max(160),
        status: z.enum(['passed', 'failed', 'unknown']),
        screenshot: safeTextSchema.max(400_000).optional(),
        detail: safeTextSchema.max(600).optional(),
      }),
    )
    .max(12)
    .optional(),
  replaySteps: z.array(replayStepSchema).max(100).optional(),
})

export const runnerCapabilitiesSchema = z
  .object({
    mcpRead: z.boolean().optional(),
    agui: z.boolean().optional(),
    a2a: z.boolean().optional(),
    astMerge: z.boolean().optional(),
    worktreeRace: z.boolean().optional(),
  })
  .strict()

export const semanticAxisSchema = z.strictObject({
  id: safeTextSchema.min(1).max(80),
  label: safeTextSchema.min(1).max(80),
  lowLabel: safeTextSchema.min(1).max(60),
  highLabel: safeTextSchema.min(1).max(60),
  source: z.enum(['manual', 'heuristic', 'ai_suggested']),
  min: z.number().finite(),
  max: z.number().finite(),
})

export const mapElitesSpaceSchema = z.strictObject({
  gridSize: z.union([z.literal(3), z.literal(4), z.literal(5), z.literal(6)]),
  xAxis: semanticAxisSchema,
  yAxis: semanticAxisSchema,
  placements: z.record(
    id,
    z.strictObject({
      candidateId: id,
      xValue: z.number().min(0).max(100),
      yValue: z.number().min(0).max(100),
      origin: z.enum(['manual', 'heuristic', 'ai_suggested']),
      updatedAt: z.iso.datetime({ offset: true }),
    }),
  ),
  fitnessMetric: z.enum(['pair_rating', 'checks_passed', 'manual_only']),
})

export const preferenceHypothesisStatusSchema = z.enum([
  'pending',
  'accepted_round',
  'promoted_long_term',
  'dismissed',
])

export const preferenceHypothesisSchema = z.strictObject({
  id,
  statement: safeTextSchema.min(1).max(400),
  evidence: z.strictObject({
    pairAnswerIndices: z.array(z.number().int().nonnegative()).max(64),
    noteQuotes: z.array(safeTextSchema.max(300)).max(12),
    confidence: z.enum(['low', 'medium', 'high']),
  }),
  status: preferenceHypothesisStatusSchema,
  createdAt: z.iso.datetime({ offset: true }),
  resolvedAt: z.iso.datetime({ offset: true }).optional(),
})

export const hypothesisResolveInputSchema = z.strictObject({
  status: z.enum(['accepted_round', 'promoted_long_term', 'dismissed']),
})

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
    app: appArtifactSchema.optional(),
    critiques: z.array(critiqueEntrySchema).max(24).optional(),
    elicitation: elicitationFormSchema.optional(),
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
        a.slides?.length ||
        a.app ||
        a.critiques?.length ||
        a.elicitation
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
const generationFields = {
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
        app: appArtifactSchema.optional(),
      }),
    )
    .max(6),
  urls: z.array(z.url({ protocol: /^https$/ }).max(2048)).max(6),
  search: z.boolean(),
  imageSize: z
    .string()
    .regex(/^\d{2,4}x\d{2,4}$/)
    .optional(),
  projectFiles: z.object({ source, paths, digest: id }).optional(),
  sourceConsent: z.boolean().optional(),
  a2aCardDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  mcpResources: z.array(mcpResourceContextSchema).max(16).optional(),
  critiqueTargetId: id.optional(),
  acceptedCritiques: z.array(critiqueEntrySchema).max(24).optional(),
  knownHypotheses: z.array(preferenceHypothesisSchema).max(40).optional(),
}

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
    captureStates: z.array(captureStateSchema).max(4).optional(),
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
  common.extend({ kind: z.literal('generate'), ...generationFields }),
  common.extend({ kind: z.literal('critique'), ...generationFields }),
  common.extend({ kind: z.literal('synthesize'), ...generationFields }),
  common.extend({ kind: z.literal('elicit'), ...generationFields }),
  common.extend({
    kind: z.literal('race'),
    via: z.literal('runner'),
    binding,
    source: z.strictObject({ kind: z.literal('local'), ref: z.string().trim().min(1).max(2048) }),
    sourceDigest: id,
    sandbox: z.enum(['docker', 'e2b', 'daytona']),
    networkMode: z.enum(['none', 'registry_only']).default('none'),
    maxIterations: z.number().int().min(1).max(20).default(6),
    slots: z
      .array(
        z.strictObject({
          candidateId: z.uuid(),
          route,
          angle: z.string().min(1).max(600),
          maxCostUsd: z.number().positive().optional(),
          maxTokens: z.number().int().min(1024).max(500_000).optional(),
        }),
      )
      .min(2)
      .max(4),
    commands: z.object({
      build: args.optional(),
      test: args.optional(),
    }),
    checks: z.array(check).max(24).optional(),
    acceptance: z.array(acceptanceCriterionSchema).max(12).optional(),
    confirmed: z.literal(true),
  }),
])
export type Payload = z.infer<typeof jobSchema>
export type RacePayload = Extract<Payload, { kind: 'race' }>
export type ExecutionRequest = Extract<Payload, { kind: 'build' | 'apply' }>
export type Generation = Extract<Payload, { kind: 'generate' | 'critique' | 'synthesize' | 'elicit' }>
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
export const presetConfigSchema = z.strictObject({
  format: z.enum(Object.keys(formats) as [Format, ...Format[]]).optional(),
  strategy: z.enum(Object.keys(strategies) as [Strategy, ...Strategy[]]).optional(),
  count: z.number().int().min(1).max(6).optional(),
  angles: z.array(safeTextSchema.trim().min(1).max(240)).max(6).optional(),
  pairCriteria: z.array(safeTextSchema.trim().min(1).max(120)).max(12).optional(),
  checkItems: z.array(safeTextSchema.trim().min(1).max(300)).max(30).optional(),
})

export const presetInputSchema = z.strictObject({
  name: safeTextSchema.trim().min(1).max(80),
  config: presetConfigSchema,
})

export type RunnerInfo = {
  release?: string
  protocol?: number
  label: string
  providers: Omit<Connection, 'via'>[]
  local: boolean
  cloud: boolean
  search: boolean
  capabilities?: RunnerCapabilities
}

export type {
  ExternalBallotSummary,
  IdkClipItem,
  IdkClipV1,
  IdkVotesV1,
  LensRecipeV1,
  LensRecipeWidget,
  McpScope,
  McpTokenSummary,
} from './interop.ts'

export const idkClipItemSchema = z.strictObject({
  id: safeTextSchema.min(1).max(120).optional(),
  label: safeTextSchema.trim().min(1).max(200),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  dataBase64: z
    .string()
    .min(1)
    .max(8 * 1024 * 1024),
  width: z.number().int().min(1).max(16384),
  height: z.number().int().min(1).max(16384),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  contextPacket: z.record(z.string(), z.unknown()).optional(),
})

export const idkClipV1Schema = z.strictObject({
  kind: z.literal('idk.clip'),
  version: z.literal(1),
  sourceApp: z.literal('ici'),
  sourceVersion: safeTextSchema.max(40).optional(),
  createdAt: safeTextSchema.min(1).max(64),
  title: safeTextSchema.trim().min(1).max(200),
  goal: safeTextSchema.max(2000).optional(),
  intent: safeTextSchema.max(1000).optional(),
  items: z.array(idkClipItemSchema).min(1).max(6),
  diffSpec: z.record(z.string(), z.unknown()).optional(),
  targetMode: z.enum(['direct', 'new_round']),
})

export const lensRecipeWidgetSchema = z.strictObject({
  refId: safeTextSchema.min(1).max(120),
  name: safeTextSchema.trim().min(1).max(160),
  source: z.enum(['web', 'json', 'feed', 'formula', 'webmcp']),
  urlTemplate: safeTextSchema.min(1).max(2000),
  interval: z.number().int().min(10).max(86_400),
  compact: z.boolean().optional(),
  anchor: safeTextSchema.max(200).optional(),
  feed: z.record(z.string(), z.unknown()).optional(),
  formula: z.record(z.string(), z.unknown()).optional(),
  webmcp: z.record(z.string(), z.unknown()).optional(),
  rule: z.record(z.string(), z.unknown()).optional(),
  style: z.record(z.string(), z.unknown()).optional(),
})

export const lensRecipeV1Schema = z.strictObject({
  kind: z.literal('lens.recipe'),
  version: z.literal(1),
  sourceApp: z.literal('idk'),
  meta: z.strictObject({
    title: safeTextSchema.trim().min(1).max(200),
    description: safeTextSchema.max(1000).optional(),
    author: safeTextSchema.max(120).optional(),
    createdAt: safeTextSchema.min(1).max(64),
    minLensVersion: safeTextSchema.max(40).optional(),
  }),
  placeholders: z.record(z.string(), safeTextSchema.max(400)).optional(),
  widgets: z.array(lensRecipeWidgetSchema).min(1).max(32),
})

export const pairVoteAnswerSchema = z.strictObject({
  choice: z.enum(['left', 'right', 'both', 'neither', 'skip']),
  note: safeTextSchema.max(2000),
  leftId: safeTextSchema.min(1).max(120).optional(),
  rightId: safeTextSchema.min(1).max(120).optional(),
  criterion: safeTextSchema.max(120).optional(),
})

export const idkVotesV1Schema = z.strictObject({
  kind: z.literal('idk.votes'),
  version: z.literal(1),
  ballotId: safeTextSchema.min(1).max(120),
  ballotDigest: z.string().regex(/^[a-f0-9]{64}$/i),
  voterAlias: safeTextSchema.trim().min(1).max(80).optional(),
  submittedAt: safeTextSchema.min(1).max(64),
  answers: z.array(pairVoteAnswerSchema).min(1).max(200),
})

export const mcpScopeSchema = z.enum(['submit_candidate', 'read_round_summary', 'await_pick'])
