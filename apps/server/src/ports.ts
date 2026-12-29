import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { ProjectInfo as ContractProjectInfo, Session, StreamDelta } from '@idk/contracts'
import type { StreamBus } from './stream-bus.ts'

export type ServerMode = Session['mode']
export type User = NonNullable<Session['user']>
export type { Session }
export type ProjectInfo = Pick<ContractProjectInfo, 'id' | 'title' | 'revision' | 'updatedAt'>
export interface Project extends ProjectInfo {
  state: Record<string, unknown>
}
export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'
export interface Run {
  id: string
  projectId: string
  status: RunStatus
  payload: Record<string, unknown>
  result?: unknown
  error?: string
  logs: string[]
  createdAt: string
  updatedAt: string
  cancelRequested: boolean
}
export interface UploadInfo {
  id: string
  name: string
  mimeType: string
  size: number
}
export interface Services {
  mode: ServerMode
  origin: string
  sql: Pool
  requireUser(req: FastifyRequest): Promise<User>
  getOpenRouterKey(userId: string): Promise<string | undefined>
  getUpload(
    userId: string,
    id: string,
  ): Promise<{
    name: string
    mimeType: string
    bytes: Uint8Array
  }>
  getProject(userId: string, id: string): Promise<Project>
  getRun(userId: string, id: string): Promise<Run>
}
export interface RunContext {
  services: Services
  userId: string
  projectId: string
  runId: string
  signal: AbortSignal
  log(line: string): void
  onStream?: (delta: StreamDelta) => void
}
export interface LogSink {
  error(obj: Record<string, unknown>, msg: string): void
  warn(obj: Record<string, unknown>, msg: string): void
}

export interface Integration {
  register(app: FastifyInstance, svc: Services, streamBus?: StreamBus): Promise<void>
  run(ctx: RunContext, payload: Record<string, unknown>): Promise<unknown>
  close?(): void | Promise<void>
}
