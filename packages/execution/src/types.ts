import type { AcceptanceCriterion, EvalGateSummary } from '@idk/contracts'
/** Version 1 of the runner's host-only API. No credentials cross this boundary. */
export type Source = { kind: 'local' | 'github'; ref: string }
export type ExecutionOptions = { signal: AbortSignal; onLog?: (line: string) => void }
export type Location = 'local' | 'cloud'
export type BuildCommands = {
  build?: string[]
  test?: string[]
  dev?: string[]
  port?: number
}
export type InputFiles = Record<string, string>
export type SourceRequest = { owner: string; source: Source; paths?: string[] }
export type InspectResult = { files: InputFiles; digest: string; paths: string[]; truncated: boolean }
export type BrowserCheck = { selector: string; text?: string }
export type CaptureState = 'loading' | 'empty' | 'error' | 'long'
export type BuildRequest = {
  owner: string
  source?: Source
  files: InputFiles
  location: Location
  commands?: BuildCommands
  sourceDigest?: string
  cloudConsent?: boolean
  deletePaths?: string[]
  checks?: BrowserCheck[]
  captureStates?: CaptureState[]
  acceptance?: AcceptanceCriterion[]
}
export type Check = {
  name: string
  status: 'passed' | 'failed' | 'skipped' | 'unknown'
  detail?: string
}
export type A11yViolationSummary = { id: string; impact: string; help: string; count: number }
export type BrowserAuditResult = {
  checks: Check[]
  screenshots?: { desktop?: string; mobile?: string }
  stateScreenshots?: Partial<Record<CaptureState, string>>
  consoleErrors?: string[]
  brokenImages?: string[]
  a11yViolations?: A11yViolationSummary[]
  evalGate?: EvalGateSummary
}
export type Destination = { name: string; seal: string }
export type Publication = {
  git?: Destination & { paths: string[]; parented?: boolean }
  site?: Destination
}
export type Destinations = { git?: string; site?: { root: string; base: string } }
export type PublishRequest = BuildReference & {
  channel: 'git' | 'site'
  seal: string
  gitMode?: 'orphan' | 'parented'
}
export type PublishApproval = (summary: string, buildId: string) => Promise<void>
export type BuildResult = {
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
export type BuildReference = { owner: string; buildId: string }
export type ApplyRequest = BuildReference & { paths?: string[] }
export type ApplyResult = { applied: string[]; digest: string }
export interface Executor {
  inspectSource(request: SourceRequest, options: ExecutionOptions): Promise<InspectResult>
  build(request: BuildRequest, options: ExecutionOptions): Promise<BuildResult>
  apply(request: ApplyRequest, options: ExecutionOptions): Promise<ApplyResult>
  archive(request: BuildReference, options: ExecutionOptions): Promise<Uint8Array>
}
export type ExecutionConfig = {
  destinations?: Destinations
  stateDir: string
  localRoots: string[]
  image: string
  dockerBin: string
  memoryMiB?: number
  storageMiB?: number
  maxBuilds?: number
  registryCacheMiB?: number
  registryMaxMiB?: number
  registryMaxRequests?: number
  timeoutMs: number
  maxParallel: number
  browserBin?: string
  cloud?: { token: string; teamId: string; projectId: string }
}
