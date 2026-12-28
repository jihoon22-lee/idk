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
  | 'login'
  | 'rename'
  | 'delete'
  | 'preferences'
  | 'uploads'
  | 'project'

export type Front = 'home' | 'examples' | 'projects' | 'workspace'
