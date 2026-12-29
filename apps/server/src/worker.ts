import {
  PostProviderError,
  PreflightError,
  UncertainOutcomeError,
  type Payload,
  type StreamDelta,
} from '@idk/contracts'
import { ApiError, errorDetails, logLine } from './errors.ts'
import type { Jobs, Lease, Completion } from './jobs.ts'
import type { Integration, LogSink, Services } from './ports.ts'
import { verifiedOutcome } from './result.ts'
import type { StreamBus } from './stream-bus.ts'

export { logLine }

type StopReason = 'cancel' | 'timeout' | 'shutdown' | 'lost'
type ActiveRun = { interrupt: (reason: StopReason) => void; joined: Promise<void> }
const DRAIN_MS = 10_000
const HEARTBEAT_MS = 5_000
const HEARTBEAT_RETRY_MS = 800
const LOG_FLUSH_DEBOUNCE_MS = 1_200
const MAX_HEARTBEAT_FAILURES = 3
const NOT_CHARGED_CODES = new Set([
  'RUNNER_DISCONNECTED',
  'PREFLIGHT_FAILED',
  'NOT_FOUND',
  'BLOB_UNAVAILABLE',
  'CREDENTIAL_UNAVAILABLE',
])
const fallbackLog: LogSink = {
  error(obj, msg) {
    console.error(msg, JSON.stringify(obj))
  },
  warn(obj, msg) {
    console.warn(msg, JSON.stringify(obj))
  },
}

function complete(payload: Payload, raw: unknown, logs: string[]): Completion {
  const result = verifiedOutcome(payload, raw)
  const { usage, build } = result
  const failed = build?.checks.find((c) => c.status === 'failed')
  if (build) {
    const unknown = build.checks.some((c) => c.status === 'unknown')
    const verified = build.checks.some(
      (c) => c.status === 'passed' && /^(?:build|test|preview|dev|browser(?: .+)?)$/.test(c.name),
    )
    if (failed || build.error || unknown || !verified) {
      build.canApply = false
      delete build.publication
    }
    if (failed || (build.error && !unknown))
      return {
        status: 'failed',
        result,
        usage,
        logs,
        error: logLine(build.error || failed?.name || '검증 실패'),
      }
    if (unknown || !verified)
      return {
        status: 'unknown',
        result,
        usage,
        logs,
        error: logLine(build.error || '검증 결과를 확인할 수 없습니다.'),
      }
  }
  return { status: 'succeeded', result, usage, logs }
}

export class Worker {
  private jobs: Jobs
  private svc: Services
  private integration: Integration
  private limit: number
  private drainMs: number
  private log: LogSink
  private streamBus?: StreamBus
  private active = new Map<string, ActiveRun>()
  private timer?: NodeJS.Timeout
  private polling?: Promise<void>
  private closed = false
  private again = false

  constructor(
    jobs: Jobs,
    svc: Services,
    integration: Integration,
    limit: number,
    logger?: LogSink,
    streamBus?: StreamBus,
    drainMs = DRAIN_MS,
  ) {
    this.jobs = jobs
    this.svc = svc
    this.integration = integration
    this.limit = limit
    this.drainMs = drainMs
    this.log = logger ?? fallbackLog
    this.streamBus = streamBus
  }
  start() {
    this.timer = setInterval(() => this.wake(), 2000)
    this.timer.unref()
    this.wake()
  }
  wake() {
    if (this.closed) return
    if (this.polling) {
      this.again = true
      return
    }
    this.again = false
    this.polling = this.poll()
      .catch((err) => {
        // The next tick will retry. A failed claim may already have committed, so
        // only PostgreSQL can authorize the next job.
        this.log.error({ err: errorDetails(err) }, 'idk: unable to poll the run queue')
      })
      .finally(() => {
        this.polling = undefined
        if (this.again && !this.closed) this.wake()
      })
  }
  cancel(id: string) {
    this.active.get(id)?.interrupt('cancel')
  }
  async stop() {
    this.closed = true
    clearInterval(this.timer)
    await this.polling
    for (const active of this.active.values()) active.interrupt('shutdown')
    await Promise.allSettled(Array.from(this.active.values(), (a) => a.joined))
  }
  private async poll() {
    while (!this.closed && this.active.size < this.limit) {
      const lease = await this.jobs.claim(this.streamBus?.instanceId)
      if (!lease) break
      if (this.closed) {
        await this.jobs.requeue(lease)
        this.streamBus?.notifyUpdate(lease.id, lease.projectId)
        break
      }
      this.streamBus?.notifyUpdate(lease.id, lease.projectId)
      this.dispatch(lease)
    }
  }

  private dispatch(lease: Lease) {
    const ctrl = new AbortController()
    let reason: StopReason | undefined
    const interrupt = (requested: StopReason) => {
      if (reason) return
      reason = requested
      ctrl.abort(new DOMException(requested, 'AbortError'))
    }
    const logs: string[] = []
    let revision = 0,
      saved = 0
    let finished = false
    let heartbeatTimer: NodeJS.Timeout | undefined
    let logFlushTimer: NodeJS.Timeout | undefined
    const scheduleHeartbeat = (delayMs: number) => {
      clearTimeout(heartbeatTimer)
      if (finished) return
      heartbeatTimer = setTimeout(() => {
        void beat()
      }, delayMs)
    }
    const scheduleLogFlush = () => {
      if (logFlushTimer || finished) return
      logFlushTimer = setTimeout(() => {
        logFlushTimer = undefined
        if (!finished && revision !== saved) void beat()
      }, LOG_FLUSH_DEBOUNCE_MS)
    }
    const log = (line: string) => {
      logs.push(logLine(line))
      if (logs.length > 72) logs.shift()
      revision++
      scheduleLogFlush()
    }
    const onStream = this.streamBus
      ? (delta: StreamDelta) => {
          this.streamBus!.pushDelta(lease.id, delta, lease.projectId)
        }
      : undefined
    let reporting = false
    let beatFailures = 0
    const beat = async () => {
      if (reporting || finished) return
      reporting = true
      let succeeded = false
      try {
        const batch = revision
        const dirty = batch !== saved
        const status = await this.jobs.heartbeat(lease, dirty ? [...logs] : undefined)
        beatFailures = 0
        saved = batch
        succeeded = true
        if (dirty) this.streamBus?.notifyUpdate(lease.id)
        if (status !== 'continue') interrupt(status)
      } catch (err) {
        beatFailures++
        this.log.warn(
          { err: errorDetails(err), runId: lease.id, attempt: beatFailures },
          'idk: run heartbeat transient failure',
        )
        if (beatFailures >= MAX_HEARTBEAT_FAILURES) interrupt('lost')
      } finally {
        reporting = false
        if (!finished) {
          scheduleHeartbeat(succeeded ? HEARTBEAT_MS : HEARTBEAT_RETRY_MS)
          if (revision !== saved) scheduleLogFlush()
        }
      }
    }
    const deadline = setTimeout(() => interrupt('timeout'), lease.payload.limits.timeoutSec * 1000)
    const execute = async () => {
      let drain: NodeJS.Timeout | undefined
      let completion: Completion | undefined
      let requeued = false
      let startedRun = false
      try {
        await beat()
        if (ctrl.signal.aborted) {
          if (reason === 'shutdown') {
            await this.jobs.requeue(lease)
            requeued = true
            return
          }
          if (reason === 'cancel') {
            completion = { status: 'cancelled', logs, notCharged: true }
          } else {
            ctrl.signal.throwIfAborted()
          }
        }
        if (!completion) {
          startedRun = true
          const request = this.integration.run(
            {
              services: this.svc,
              userId: lease.userId,
              projectId: lease.projectId,
              runId: lease.id,
              signal: ctrl.signal,
              log,
              onStream,
            },
            lease.payload,
          )
          // Attach a rejection handler so late provider/runner rejections after drainTimeout
          // never become fatal unhandledRejection crashes.
          void request.catch((err) => {
            if (finished) {
              this.log.warn(
                { err: errorDetails(err), runId: lease.id },
                'idk: late rejection after run drain',
              )
            }
          })
          // Cancellation is not completion. Give the runner time to confirm teardown.
          const unconfirmed = Symbol('unconfirmed')
          const drainTimeout = new Promise<typeof unconfirmed>((resolve) => {
            const begin = () => {
              drain = setTimeout(() => resolve(unconfirmed), this.drainMs)
            }
            if (ctrl.signal.aborted) begin()
            else ctrl.signal.addEventListener('abort', begin, { once: true })
          })
          const result = await Promise.race([request, drainTimeout])
          if (result === unconfirmed) {
            completion = {
              status: 'unknown',
              logs,
              error: '중단 후 실제 종료를 확인하지 못했습니다. 재실행하기 전에 확인하세요.',
            }
          } else {
            completion = complete(lease.payload, result, logs)
          }
        }
      } catch (error) {
        const aborted = error instanceof Error && error.name === 'AbortError'
        if (error instanceof UncertainOutcomeError) {
          completion = {
            status: 'unknown',
            logs,
            error: logLine(error.message),
          }
        } else if (error instanceof PostProviderError) {
          completion = {
            status: 'failed',
            logs,
            usage: error.usage,
            error: logLine(error.message),
          }
        } else if (lease.payload.kind === 'publish' && (reason || aborted)) {
          completion = {
            status: 'unknown',
            logs,
            error: '게시 중 연결 또는 실행이 중단되었습니다. 대상에서 게시 여부를 확인하세요.',
          }
        } else if (reason === 'cancel' && aborted) {
          completion = { status: 'cancelled', logs, ...(!startedRun ? { notCharged: true } : {}) }
        } else if (reason) {
          completion = {
            status: 'unknown',
            logs,
            error:
              reason === 'timeout'
                ? '시간 제한을 초과했습니다. 실제 처리 여부를 확인하세요.'
                : reason === 'cancel'
                  ? '중단 중 오류가 발생했습니다. 종료 여부를 확인하세요.'
                  : '실행기 연결이 중단되었습니다. 작업은 자동 재실행되지 않습니다.',
          }
        } else {
          const notCharged =
            error instanceof PreflightError ||
            (error instanceof Error && (error as Error & { notCharged?: boolean }).notCharged === true) ||
            (error instanceof ApiError && NOT_CHARGED_CODES.has(error.code))
          completion = {
            status: 'failed',
            logs,
            error: error instanceof Error ? logLine(error.message) : '작업이 실패했습니다.',
            ...(notCharged ? { notCharged: true } : {}),
          }
        }
      } finally {
        finished = true
        clearTimeout(drain)
        clearTimeout(deadline)
        clearTimeout(heartbeatTimer)
        clearTimeout(logFlushTimer)
      }
      if (requeued || !completion) {
        this.streamBus?.notifyUpdate(lease.id, lease.projectId)
        return
      }
      const stored = await this.jobs.finish(lease, completion)
      if (!stored) {
        this.log.error(
          { runId: lease.id, status: completion.status },
          'idk: run finished after lease expired; completion discarded',
        )
      }
      this.streamBus?.notifyUpdate(lease.id, lease.projectId)
      this.streamBus?.finish(lease.id, lease.projectId)
    }
    const joined = execute()
      .catch((err) => {
        // No invocations on storage errors. Expired leases become explicitly unknown.
        this.log.error({ err: errorDetails(err), runId: lease.id }, 'idk: could not store run completion')
        this.streamBus?.finish(lease.id)
      })
      .finally(() => {
        this.active.delete(lease.id)
        this.wake()
      })
    this.active.set(lease.id, { interrupt, joined })
  }
}
