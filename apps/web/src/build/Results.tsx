import { useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  LoaderCircle,
  Play,
  Terminal,
} from 'lucide-react'
import { isActive, type Build, type Check as Stage, type Job, type Payload } from '@idk/contracts'
import { baseJob, uid } from '@idk/engine'
import { cancel } from '../api.ts'
import { failText, Modal } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import type { BuildProps } from '../buildProps.ts'
import { messages, sourceOf } from './shared.ts'

const labels: Record<string, string> = {
  install: '의존성 준비',
  build: '빌드',
  test: '테스트',
  preview: '미리보기',
  dev: '개발 서버',
  cleanup: '실행 환경 정리',
  cloud: '클라우드',
  execution: '실행',
}
const statuses: Record<Stage['status'], string> = {
  passed: '통과',
  failed: '실패',
  skipped: '생략',
  unknown: '미확인',
}
const icons = { passed: CircleCheck, failed: CircleAlert, skipped: CircleMinus, unknown: CircleHelp }
const statusTone: Record<Stage['status'], string> = {
  passed: 'bld-passed text-good',
  failed: 'bld-failed text-error',
  skipped: 'bld-skipped text-muted',
  unknown: 'bld-unknown text-caution',
}

export function Results({
  job,
  openRun,
  repair,
  onError,
  viewPreview,
  viewDiff,
  publication,
}: {
  publication?: ReactNode
  job?: Job
  openRun: () => void
  repair: (note: string) => void
  onError: (message: string) => void
  viewPreview: () => void
  viewDiff: () => void
}) {
  const [stopping, setStopping] = useState(false)
  if (!job)
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted">
        <Terminal size={28} strokeWidth={1.5} className="text-accent mb-2" />
        <strong className="font-semibold text-ink text-[15px]">실행 기록이 없습니다</strong>
        <p className="m-0 max-w-[35ch] break-keep">격리된 작업 사본으로 빌드와 테스트를 확인해 보세요.</p>
        <button type="button" className={btn('secondary', 'sm', 'mt-2')} onClick={openRun}>
          <Play size={15} />
          실행 설정
        </button>
      </div>
    )
  const build = job.result?.build
  const problem =
    build?.error ||
    job.error ||
    (job.status === 'unknown' || job.status === 'failed' ? '실행 결과를 확인할 수 없습니다.' : '')
  const failed = (build?.checks ?? []).filter((s) => s.status === 'failed' || s.status === 'unknown')
  const logs = job.logs.join('\n')
  const retryNote = [
    '다음 빌드 결과를 참고해 구현을 수정해 주세요.',
    problem,
    ...failed.map((s) => s.name + ' · ' + (s.detail ?? s.status)),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 3000)
  async function stop(id: string) {
    setStopping(true)
    try {
      await cancel(id)
    } catch (e) {
      onError(failText(e))
    } finally {
      setStopping(false)
    }
  }
  return (
    <div className="flex flex-col flex-1 min-h-0 gap-4 overflow-auto overscroll-contain p-4.5 @max-[500px]:p-3">
      <div className="flex items-center justify-between gap-2.5 min-w-0" role="status">
        <strong className="flex items-center gap-2 min-w-0 text-sm font-semibold text-ink">
          {isActive(job) && <LoaderCircle size={16} className="spin text-accent shrink-0" />}
          {job.cancelRequested && isActive(job)
            ? '중단 확인 중'
            : problem
              ? '결과 확인 필요'
              : messages[job.status]}
        </strong>
        {isActive(job) ? (
          <button
            type="button"
            className={btn('secondary', 'sm')}
            disabled={job.cancelRequested || stopping}
            onClick={() => void stop(job.id)}
          >
            중단 요청
          </button>
        ) : (
          <span className="text-xs text-muted">
            {job.payload.location === 'cloud' ? '클라우드' : '로컬'} ·{' '}
            {new Date(job.createdAt).toLocaleString('ko-KR')}
          </span>
        )}
      </div>
      {problem && (
        <div className="flex flex-col gap-2 min-w-0">
          <p className={ui.noticeError} role="alert">
            {problem}
          </p>
          <div>
            <button
              type="button"
              className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
              onClick={() => repair(retryNote)}
            >
              오류 수정 요청 작성
              <ArrowRight size={15} />
            </button>
          </div>
        </div>
      )}
      {build && (
        <div className="bld-steps divide-y divide-line">
          {build.checks.map((check, i) => {
            const Icon = icons[check.status]
            return (
              <div className={'flex items-start gap-3 py-3 first:pt-0 ' + statusTone[check.status]} key={i}>
                <Icon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="flex-1 min-w-0 font-semibold text-ink [overflow-wrap:anywhere]">
                  {labels[check.name] ?? check.name.replace(/^browser /, '화면 ')}
                  {check.detail && (
                    <small className="block mt-0.5 text-xs font-normal text-muted whitespace-pre-wrap">
                      {check.detail}
                    </small>
                  )}
                </span>
                <strong className="text-xs font-semibold shrink-0">{statuses[check.status]}</strong>
              </div>
            )
          })}
        </div>
      )}
      {build && (
        <div className="flex items-center justify-end flex-wrap gap-2">
          <button
            type="button"
            className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
            onClick={viewDiff}
          >
            변경 {build.changedPaths.length}개<ChevronRight size={15} />
          </button>
          {build.preview && (
            <button type="button" className={btn('secondary', 'sm')} onClick={viewPreview}>
              미리보기
            </button>
          )}
        </div>
      )}
      {publication}
      {logs && (
        <div>
          <p className="m-0 font-semibold text-[13px] text-ink">실행 로그</p>
          <pre
            className="mt-2 max-h-60 overflow-auto rounded-md border border-line bg-soft px-4 py-3 font-mono text-xs leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere]"
            tabIndex={0}
          >
            {logs}
          </pre>
        </div>
      )}
    </div>
  )
}

export function ApplyDialog({
  context,
  job,
  build,
  close,
  onRequest,
}: {
  context: BuildProps
  job: Job
  build: Build
  close: () => void
  onRequest: (p: Payload) => Promise<void>
}) {
  const [selection, choose] = useState<string[]>([])
  const [confirmed, confirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const source = sourceOf(job)
  const deletions = Array.isArray(job.payload.deletePaths) ? job.payload.deletePaths : []
  async function apply() {
    if (!confirmed || busy || !selection.length || !build.canApply) return
    setBusy(true)
    try {
      const via = job.payload.via === 'runner' ? 'runner' : 'server'
      await onRequest({
        ...baseJob(context.state.settings, context.state.active || 'apply', uid(), via),
        kind: 'apply',
        buildId: build.buildId,
        paths: selection,
      })
    } catch (e) {
      setError(failText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="선택한 변경 반영"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="flex flex-col gap-4 min-w-0 text-[13px] text-ink">
        <div className="flex flex-col gap-1 rounded-md border border-line bg-soft px-3.5 py-3 text-xs text-muted">
          <strong className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{source?.ref}</strong>
          <span>검토한 기준 {build.sourceDigest?.slice(0, 10)} · 원본 상태가 다르면 적용이 중단됩니다.</span>
        </div>
        <div className="flex flex-col gap-2 min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <strong className="text-sm font-semibold text-ink">반영할 파일 · {selection.length}개</strong>
            <button
              type="button"
              className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
              disabled={busy || build.changedPaths.length > 180}
              onClick={() => {
                choose(selection.length === build.changedPaths.length ? [] : build.changedPaths)
                confirm(false)
              }}
            >
              {selection.length === build.changedPaths.length ? '선택 해제' : '전체 선택'}
            </button>
          </div>
          <div className="flex flex-col max-h-[min(230px,28dvh)] overflow-auto rounded-md border border-line p-1.5">
            {build.changedPaths.map((p) => (
              <label
                key={p}
                className="flex items-center gap-2 cursor-pointer min-h-9 px-2.5 py-1.5 rounded-xs font-mono text-xs text-ink shrink-0 hover:bg-surface-hover has-[:checked]:bg-accent-soft"
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 accent-accent cursor-pointer"
                  disabled={busy || (!selection.includes(p) && selection.length >= 180)}
                  checked={selection.includes(p)}
                  onChange={(e) => {
                    choose(e.target.checked ? [...selection, p] : selection.filter((k) => p !== k))
                    confirm(false)
                  }}
                />
                <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">{p}</span>
                {deletions.includes(p) && <strong className="text-error text-xs font-semibold">삭제</strong>}
              </label>
            ))}
          </div>
          <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
            이 시점의 변경은 한 번만 적용할 수 있어요. 일부만 반영하면 남은 파일은 다시 검사해 주세요.
          </p>
        </div>
        <label className="flex items-start gap-2.5 break-keep [overflow-wrap:anywhere] leading-relaxed cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-accent cursor-pointer"
            checked={confirmed}
            disabled={!selection.length || busy}
            onChange={(e) => confirm(e.target.checked)}
          />
          <span>선택한 파일을 원본 프로젝트에서 직접 수정하거나 삭제합니다. 변경 내용을 확인했습니다.</span>
        </label>
        {error && (
          <p className={ui.noticeError} role="alert">
            {error}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          <button type="button" className={btn('secondary', 'sm')} disabled={busy} onClick={close}>
            취소
          </button>
          <button
            type="button"
            className={btn('primary', 'sm', 'primary')}
            disabled={!confirmed || busy || !selection.length}
            onClick={() => void apply()}
          >
            <Check size={15} />
            {selection.length}개 원본에 반영
          </button>
        </div>
      </div>
    </Modal>
  )
}
