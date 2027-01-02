import type { ElicitationForm } from './lite.ts'

/** AG-UI compatible streaming event union (zero-runtime module, browser-safe). */
export type AgUiEventType =
  | 'RUN_STARTED'
  | 'STEP_STARTED'
  | 'STEP_FINISHED'
  | 'TEXT_MESSAGE_START'
  | 'TEXT_MESSAGE_CONTENT'
  | 'TEXT_MESSAGE_END'
  | 'REASONING_DELTA'
  | 'TOOL_CALL_START'
  | 'TOOL_CALL_ARGS'
  | 'TOOL_CALL_RESULT'
  | 'STATE_DELTA'
  | 'STATE_SNAPSHOT'
  | 'ELICITATION_REQUESTED'
  | 'RUN_FINISHED'
  | 'RUN_ERROR'

export type AgUiJsonPatchOp = {
  op: 'add' | 'replace' | 'remove'
  path: string
  value?: unknown
}

export type AgUiEvent =
  | { type: 'RUN_STARTED'; runId: string; threadId: string; timestamp: number }
  | { type: 'STEP_STARTED'; runId: string; stepName: string; candidateId?: string }
  | { type: 'STEP_FINISHED'; runId: string; stepName: string; candidateId?: string }
  | { type: 'TEXT_MESSAGE_START'; runId: string; messageId: string; role: 'assistant' }
  | { type: 'TEXT_MESSAGE_CONTENT'; runId: string; messageId: string; delta: string }
  | { type: 'TEXT_MESSAGE_END'; runId: string; messageId: string }
  | { type: 'REASONING_DELTA'; runId: string; delta: string }
  | { type: 'TOOL_CALL_START'; runId: string; toolCallId: string; toolCallName: string; readOnly: boolean }
  | { type: 'TOOL_CALL_ARGS'; runId: string; toolCallId: string; delta: string }
  | { type: 'TOOL_CALL_RESULT'; runId: string; toolCallId: string; summary: string; truncated: boolean }
  | { type: 'STATE_DELTA'; runId: string; patch: AgUiJsonPatchOp[] }
  | {
      type: 'STATE_SNAPSHOT'
      runId: string
      eventSeq: number
      ref?: boolean
      snapshot?: Record<string, unknown>
    }
  | {
      type: 'ELICITATION_REQUESTED'
      runId: string
      elicitationId: string
      eventSeq?: number
      schema?: ElicitationForm
    }
  | { type: 'RUN_FINISHED'; runId: string; outcome: 'succeeded' | 'cancelled' | 'unknown' }
  | { type: 'RUN_ERROR'; runId: string; code: string; message: string }

const AG_UI_EVENT_TYPES = new Set<string>([
  'RUN_STARTED',
  'STEP_STARTED',
  'STEP_FINISHED',
  'TEXT_MESSAGE_START',
  'TEXT_MESSAGE_CONTENT',
  'TEXT_MESSAGE_END',
  'REASONING_DELTA',
  'TOOL_CALL_START',
  'TOOL_CALL_ARGS',
  'TOOL_CALL_RESULT',
  'STATE_DELTA',
  'STATE_SNAPSHOT',
  'ELICITATION_REQUESTED',
  'RUN_FINISHED',
  'RUN_ERROR',
])

export function isAgUiEventType(value: unknown): value is AgUiEventType {
  return typeof value === 'string' && AG_UI_EVENT_TYPES.has(value)
}

/** Max UTF-8 bytes allowed inside a single inline pg_notify payload before spilling to idk_run_events. */
export const AGUI_INLINE_NOTIFY_MAX_BYTES = 5_400
