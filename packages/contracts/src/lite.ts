export type { UsageReport } from './usage.ts'
export type { AgUiEvent, AgUiEventType, AgUiJsonPatchOp } from './agui.ts'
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
export { applyEdits, editsBetween, allowedKey, type Edit } from './delta.ts'
export { assertSafeZip, ZipValidationError, type ZipBounds } from './zip.ts'
export { redactSensitive, type RedactOptions } from './redact.ts'
export { PreflightError, PostProviderError, UncertainOutcomeError } from './errors.ts'
export type {
  A2UIDocument,
  A2UINode,
  A2UINodeType,
  AcceptanceCriterion,
  AcceptanceResult,
  AgentCardSummary,
  AppArtifactData,
  Artifact,
  AstMixPlan,
  AstUnit,
  AstUnitKind,
  Attachment,
  Bucket,
  Build,
  BuildPayload,
  CandidatePlacement,
  Capability,
  Candidate,
  CaptureState,
  Channel,
  Chart,
  Check,
  Checkpoint,
  Citation,
  Connection,
  Constraint,
  CoreCapability,
  CritiqueEntry,
  CritiqueRoundMeta,
  DiagramData,
  Dispatch,
  ElementPin,
  ElicitationCardOption,
  ElicitationForm,
  EvalGateSummary,
  Exchange,
  ExecutionRequest,
  ExplorationPreset,
  ExplorationPresetConfig,
  ExtendedCapability,
  FollowUp,
  Generation,
  Job,
  Location,
  MapElitesCellCoord,
  MapElitesSpace,
  McpAppManifest,
  McpResourceContext,
  McpResourceSummary,
  MediaAsset,
  Options,
  Outcome,
  PairChoice,
  PairResponse,
  PairReview,
  Part,
  Payload,
  PinStatus,
  PreferenceHypothesis,
  ProbeResult,
  Project,
  ProjectInfo,
  ProjectMatch,
  ProjectSummary,
  Proposal,
  ReplayStep,
  Role,
  Round,
  Route,
  RunInput,
  RunnerCapabilities,
  RunnerInfo,
  SemanticAxis,
  Session,
  Settings,
  SlideItem,
  SlideLayout,
  Source,
  StreamDelta,
  Usage,
  Via,
  WebVitalsMetrics,
  Workspace,
  WorktreeRaceConfig,
  WorktreeRaceSlot,
  WorktreeRaceSlotResult,
} from './index.ts'
import type { ExecutionRequest, Job, Workspace } from './index.ts'

// A release can change without requiring a new runner wire protocol.
export const RELEASE = '0.4.0'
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
  app: '인터랙티브 앱',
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
  critique: '교차 비평',
  synthesize: '비평 반영 합성',
  elicit: '사전 선택 질문',
} as const
export type Action = keyof typeof actions

export const A2UI_NODE_TYPES = [
  'Surface',
  'Column',
  'Row',
  'Grid',
  'Card',
  'Text',
  'Heading',
  'Button',
  'TextField',
  'Select',
  'Toggle',
  'Slider',
  'Badge',
  'Table',
  'Metric',
  'Progress',
  'Tabs',
  'ChartBar',
  'ChartLine',
  'Divider',
] as const

export const GENERATION_JOB_KINDS = ['generate', 'critique', 'synthesize', 'elicit'] as const
export type GenerationJobKind = (typeof GENERATION_JOB_KINDS)[number]
export const BILLABLE_JOB_KINDS = ['generate', 'critique', 'synthesize', 'elicit', 'race'] as const
export type BillableJobKind = (typeof BILLABLE_JOB_KINDS)[number]
export const isBillableJobKind = (kind: string): kind is BillableJobKind =>
  (BILLABLE_JOB_KINDS as readonly string[]).includes(kind)
export const isGenerationPayload = (
  payload: import('./index.ts').Payload,
): payload is import('./index.ts').Generation =>
  (GENERATION_JOB_KINDS as readonly string[]).includes(payload.kind)

export const ticketOf = (run: Job) => String(run.payload.ticket ?? '')
export const isActive = (run: Pick<Job, 'status'>) => run.status === 'queued' || run.status === 'running'

/** Model-level detection for native image generation endpoints (shared across engine, providers, and web UI). */
export function supportsImageModel(providerId: string, model: string): boolean {
  const m = model.trim().toLowerCase()
  if (!m) return false
  if (providerId === 'openai') {
    return /^(?:gpt-image|dall-e|chatgpt-image)/i.test(m)
  }
  if (providerId === 'gemini') {
    return /(?:imagen|image)/i.test(m)
  }
  if (providerId === 'openrouter') {
    return /(?:gpt-image|dall-e|imagen|flux|stable-diffusion|stabilityai|black-forest-labs|ideogram|recraft|seedream|-image\b|\/image)/i.test(
      m,
    )
  }
  return false
}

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
