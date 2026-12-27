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
      <div className="bld-empty">
        <Terminal />
        <strong>실행 기록이 없습니다</strong>
        <p>격리된 작업 사본으로 빌드와 테스트를 확인해 보세요.</p>
        <button type="button" className="bld-btn" onClick={openRun}>
          <Play />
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
    <div className="bld-results">
      <div className="bld-between" role="status">
        <strong className="bld-title">
          {isActive(job) && <LoaderCircle className="bld-turn" />}
          {job.cancelRequested && isActive(job)
            ? '중단 확인 중'
            : problem
              ? '결과 확인 필요'
              : messages[job.status]}
        </strong>
        {isActive(job) ? (
          <button
            type="button"
            className="bld-btn"
            disabled={job.cancelRequested || stopping}
            onClick={() => void stop(job.id)}
          >
            중단 요청
          </button>
        ) : (
          <span className="bld-note">
            {job.payload.location === 'cloud' ? '클라우드' : '로컬'} ·{' '}
            {new Date(job.createdAt).toLocaleString('ko-KR')}
          </span>
        )}
      </div>
      {problem && (
        <div className="bld-form-stack">
          <p className="bld-alert" role="alert">
            {problem}
          </p>
          <div>
            <button type="button" className="bld-link" onClick={() => repair(retryNote)}>
              오류 수정 요청 작성
              <ArrowRight />
            </button>
          </div>
        </div>
      )}
      {build && (
        <div className="bld-steps">
          {build.checks.map((check, i) => {
            const Icon = icons[check.status]
            return (
              <div className={'bld-step bld-' + check.status} key={i}>
                <Icon />
                <span>
                  {labels[check.name] ?? check.name.replace(/^browser /, '화면 ')}
                  {check.detail && <small>{check.detail}</small>}
                </span>
                <strong>{statuses[check.status]}</strong>
              </div>
            )
          })}
        </div>
      )}
      {build && (
        <div className="bld-actions">
          <button type="button" className="bld-link" onClick={viewDiff}>
            변경 {build.changedPaths.length}개<ChevronRight />
          </button>
          {build.preview && (
            <button type="button" className="bld-btn" onClick={viewPreview}>
              미리보기
            </button>
          )}
        </div>
      )}
      {publication}
      {logs && (
        <div>
          <p className="bld-logtitle">실행 로그</p>
          <pre className="bld-logs" tabIndex={0}>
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
      <div className="bld-form">
        <div className="bld-summary">
          <strong>{source?.ref}</strong>
          <span>검토한 기준 {build.sourceDigest?.slice(0, 10)} · 원본 상태가 다르면 적용이 중단됩니다.</span>
        </div>
        <div className="bld-form-stack">
          <div className="bld-between">
            <strong className="bld-title">반영할 파일 · {selection.length}개</strong>
            <button
              type="button"
              className="bld-link"
              disabled={busy || build.changedPaths.length > 180}
              onClick={() => {
                choose(selection.length === build.changedPaths.length ? [] : build.changedPaths)
                confirm(false)
              }}
            >
              {selection.length === build.changedPaths.length ? '선택 해제' : '전체 선택'}
            </button>
          </div>
          <div className="bld-filelist">
            {build.changedPaths.map((p) => (
              <label key={p} className="bld-path">
                <input
                  type="checkbox"
                  disabled={busy || (!selection.includes(p) && selection.length >= 180)}
                  checked={selection.includes(p)}
                  onChange={(e) => {
                    choose(e.target.checked ? [...selection, p] : selection.filter((k) => p !== k))
                    confirm(false)
                  }}
                />
                <span>{p}</span>
                {deletions.includes(p) && <strong className="bld-warn">삭제</strong>}
              </label>
            ))}
          </div>
          <p className="bld-note">
            이 시점의 변경은 한 번만 적용할 수 있어요. 일부만 반영하면 남은 파일은 다시 검사해 주세요.
          </p>
        </div>
        <label className="bld-consent">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={!selection.length || busy}
            onChange={(e) => confirm(e.target.checked)}
          />
          선택한 파일을 원본 프로젝트에서 직접 수정하거나 삭제합니다. 변경 내용을 확인했습니다.
        </label>
        {error && (
          <p className="bld-alert" role="alert">
            {error}
          </p>
        )}
        <div className="bld-actions">
          <button type="button" className="bld-btn" disabled={busy} onClick={close}>
            취소
          </button>
          <button
            type="button"
            className="bld-btn bld-primary"
            disabled={!confirmed || busy || !selection.length}
            onClick={() => void apply()}
          >
            <Check />
            {selection.length}개 원본에 반영
          </button>
        </div>
      </div>
    </Modal>
  )
}
