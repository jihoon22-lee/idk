import type { Project } from '@idk/contracts/lite'
import { useApp } from '../state.tsx'

/** Domain-scoped hooks over AppContext so consumers declare narrow dependencies
 * and avoid unsafe `app.project!` non-null assertions. */

export function useProject(): Project {
  const { project } = useApp()
  if (!project) {
    throw new Error('useProject() must only be called when an active project is loaded.')
  }
  return project
}

export function useAuth() {
  const app = useApp()
  return {
    session: app.session,
    signed: app.signed,
    connectAccount: app.connectAccount,
    signOut: app.signOut,
  }
}

export function useRuns() {
  const app = useApp()
  return {
    jobs: app.jobs,
    sending: app.sending,
    launch: app.launch,
    submitExecution: app.submitExecution,
    cancel: app.cancel,
    hydrate: app.hydrate,
    recover: app.recover,
  }
}
