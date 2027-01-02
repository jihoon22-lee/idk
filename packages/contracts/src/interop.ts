import type { PairResponse } from './index.ts'

/** Harmonized cross-project clip format (ici -> idk). */
export type IdkClipItem = {
  id?: string
  label: string
  mimeType: string
  dataBase64: string
  width: number
  height: number
  sha256?: string
  contextPacket?: Record<string, unknown>
}

export type IdkClipV1 = {
  kind: 'idk.clip'
  version: 1
  sourceApp: 'ici'
  sourceVersion?: string
  createdAt: string
  title: string
  goal?: string
  intent?: string
  items: IdkClipItem[]
  diffSpec?: Record<string, unknown>
  targetMode: 'direct' | 'new_round'
}

/** Harmonized live monitoring recipe format (idk -> lens). No static dumps or secrets. */
export type LensRecipeWidget = {
  refId: string
  name: string
  source: 'web' | 'json' | 'feed' | 'formula' | 'webmcp'
  urlTemplate: string
  interval: number
  compact?: boolean
  anchor?: string
  feed?: Record<string, unknown>
  formula?: Record<string, unknown>
  webmcp?: Record<string, unknown>
  rule?: Record<string, unknown>
  style?: Record<string, unknown>
}

export type LensRecipeV1 = {
  kind: 'lens.recipe'
  version: 1
  sourceApp: 'idk'
  meta: {
    title: string
    description?: string
    author?: string
    createdAt: string
    minLensVersion?: string
  }
  placeholders?: Record<string, string>
  widgets: LensRecipeWidget[]
}

/** Serverless blind ballot vote export (.idk.votes.json). */
export type IdkVotesV1 = {
  kind: 'idk.votes'
  version: 1
  ballotId: string
  ballotDigest: string
  voterAlias?: string
  submittedAt: string
  answers: PairResponse[]
}

export type McpScope = 'submit_candidate' | 'read_round_summary' | 'await_pick'

export type McpTokenSummary = {
  id: string
  projectId: string
  label: string
  scopes: McpScope[]
  createdAt: string
  lastUsedAt?: string
  revokedAt?: string
}

export type ExternalBallotSummary = {
  id: string
  ballotId: string
  ballotDigest: string
  voterAlias: string
  submittedAt: string
  answerCount: number
}
