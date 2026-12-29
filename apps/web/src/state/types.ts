export type StreamBuffer = {
  text: string
  reasoning: string
  startedAt: number
  seq: number
}

export type StreamPreview = Pick<StreamBuffer, 'text' | 'reasoning' | 'startedAt'>

export type Overlay =
  | 'import'
  | 'export'
  | 'direct'
  | 'notebook'
  | 'checkpoints'
  | 'account'
  | 'settings'
  | 'search'
  | 'palette'
  | 'login'
  | 'rename'
  | 'delete'
  | 'preferences'
  | 'uploads'
  | 'project'

export type Front = 'home' | 'examples' | 'projects' | 'workspace'

export type WorkspaceView = 'compare' | 'pairs' | 'map' | 'build'

export type ToastTone = 'info' | 'good' | 'warn' | 'error'

export type ToastAction = {
  label: string
  run: () => void
}

export type ToastOptions = {
  tone?: ToastTone
  action?: ToastAction
  duration?: number
}

export type ToastItem = {
  id: string
  message: string
  tone: ToastTone
  action?: ToastAction
  duration: number
  createdAt: number
}

export type UpdateOptions = {
  undoLabel?: string
  skipUndo?: boolean
  silentUndo?: boolean
  tone?: ToastTone
}
