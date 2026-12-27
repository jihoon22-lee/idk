import type { Artifact, Candidate, Options, Payload, Job, Workspace } from '@idk/contracts'
export interface BuildProps {
  state: Workspace
  jobs: Job[]
  candidate: Candidate
  artifact: Artifact
  options: Options
  signedIn: boolean
  openLogin: () => void
  openSettings: () => void
  // revision-safe save, merges settings/sourceContext. Used by source selection
  patch: (updates: Partial<Workspace>) => Promise<void>
  // submit a build or apply or inspect. Idempotent. Caller creates payload via baseJob().
  // Parent sets candidate.buildTicket and .appliedTicket after submission. UI sees updates through jobs.
  submit: (payload: Payload) => Promise<Job>
  // commit edited files as a new version
  onSave: (artifact: Artifact) => Promise<void>
  onRepair: (failure: string) => void
  onToast: (text: string) => void
  // reuse safe preview when a build has output
  preview: (html: string) => React.ReactNode
}
export type SourceProps = Pick<
  BuildProps,
  'state' | 'jobs' | 'options' | 'signedIn' | 'openLogin' | 'openSettings' | 'patch' | 'submit' | 'onToast'
>
