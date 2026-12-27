import type { Payload } from '@idk/contracts'
import type { Jobs, Lease, Completion } from './jobs.ts'
import type { Integration, Services } from './ports.ts'
import { verifiedOutcome } from './result.ts'

type StopReason = 'cancel' | 'timeout' | 'shutdown' | 'lost'
type ActiveRun = { interrupt: (reason: StopReason) => void; joined: Promise<void> }
const DRAIN_MS = 10_000

// Keep run logs bounded and strip common credential formats before logging to the user's history.
export function logLine(raw: string) {
  return String(raw)
    .slice(0, 4096)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/idkr_[a-f0-9]{64}/gi, '[redacted]')
    .replace(
      /((?:authorization|api[_-]?key|passw(?:or)?d|secret|(?:(?:access|refresh|id)[_-]?)?token|cookie|prompt)\b['"]?\s*[:=]\s*)[^\n]+/gi,
      '$1[redacted]',
    )
    .replace(/(bearer\s+|sk-|gh[pousr]_|github_pat_|AIza)[^\s"'&,;]+/gi, '$1[redacted]')
    .replace(/(https?:\/\/)[^/ \t]*@/gi, '$1[redacted]@')
    .slice(0, 1200)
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
  private active = new Map<string, ActiveRun>()
  private timer?: NodeJS.Timeout
  private polling?: Promise<void>
  private closed = false
  private again = false

  constructor(jobs: Jobs, svc: Services, integration: Integration, limit: number) {
    this.jobs = jobs
    this.svc = svc
    this.integration = integration
    this.limit = limit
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
      .catch(() => {
        // The next tick will retry. A failed claim may already have committed, so
        // only PostgreSQL can authorize the next job.
        console.error('idk: unable to poll the run queue')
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
      const lease = await this.jobs.claim()
      if (!lease) break
      if (this.closed) {
        await this.jobs.finish(lease, {
          status: 'unknown',
          logs: [],
          error: '서버가 종료되어 작업을 시작하지 못했습니다.',
        })
        break
      }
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
    const log = (line: string) => {
      logs.push(logLine(line))
      if (logs.length > 72) logs.shift()
      revision++
    }
    let reporting = false
    const beat = async () => {
      if (reporting) return
      reporting = true
      try {
        const batch = revision
        const status = await this.jobs.heartbeat(lease, batch !== saved ? [...logs] : undefined)
        saved = batch
        if (status !== 'continue') interrupt(status)
      } catch {
        interrupt('lost')
      } finally {
        reporting = false
      }
    }
    const deadline = setTimeout(() => interrupt('timeout'), lease.payload.limits.timeoutSec * 1000)
    const heartbeat = setInterval(() => {
      void beat()
    }, 800)
    const execute = async () => {
      let drain: NodeJS.Timeout | undefined
      let completion: Completion
      try {
        await beat()
        ctrl.signal.throwIfAborted()
        const request = this.integration.run(
          {
            services: this.svc,
            userId: lease.userId,
            projectId: lease.projectId,
            runId: lease.id,
            signal: ctrl.signal,
            log,
          },
          lease.payload,
        )
        // Cancellation is not completion. Give the runner time to confirm teardown.
        const unconfirmed = Symbol('unconfirmed')
        const drainTimeout = new Promise<typeof unconfirmed>((resolve) => {
          const begin = () => {
            drain = setTimeout(() => resolve(unconfirmed), DRAIN_MS)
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
      } catch (error) {
        const aborted = error instanceof Error && error.name === 'AbortError'
        if (lease.payload.kind === 'publish' && (reason || aborted)) {
          completion = {
            status: 'unknown',
            logs,
            error: '게시 중 연결 또는 실행이 중단되었습니다. 대상에서 게시 여부를 확인하세요.',
          }
        } else if (reason === 'cancel' && aborted) {
          completion = { status: 'cancelled', logs }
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
          completion = {
            status: 'failed',
            logs,
            error: error instanceof Error ? logLine(error.message) : '작업이 실패했습니다.',
          }
        }
      } finally {
        clearTimeout(drain)
        clearTimeout(deadline)
        clearInterval(heartbeat)
      }
      await this.jobs.finish(lease, completion)
    }
    const joined = execute()
      .catch(() => {
        // No invocations on storage errors. Expired leases become explicitly unknown.
        console.error('idk: could not store run completion', lease.id)
      })
      .finally(() => {
        this.active.delete(lease.id)
        this.wake()
      })
    this.active.set(lease.id, { interrupt, joined })
  }
}
