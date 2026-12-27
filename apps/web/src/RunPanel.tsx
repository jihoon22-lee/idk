import { useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Terminal,
  FolderGit2,
  RefreshCw,
  Square,
  LoaderCircle,
} from 'lucide-react'
import { isActive, ticketOf, type Job, type Candidate } from '@idk/contracts'
import { useApp } from './state.tsx'
import { Busy, Empty, Pill, StatusBadge, relative } from './common.tsx'

const kinds = {
  generate: '후보 생성',
  build: '실행 및 검증',
  inspect: '원본 분석',
  apply: '원본 반영',
  publish: '게시',
}
export function RunPanel({
  open,
  toggle,
  blind,
  openSource,
}: {
  open: boolean
  toggle: () => void
  blind: boolean
  openSource: () => void
}) {
  const app = useApp()
  const state = app.project!.state
  const { jobs } = app
  const running = jobs.filter(isActive)
  const usage = jobs.flatMap((j) => (j.result?.usage ? [j.result.usage] : []))
  const tokens = usage.reduce((s, u) => s + (u.input ?? 0) + (u.output ?? 0), 0)
  const money = usage.flatMap((u) => (u.costUsd === undefined ? [] : [u.costUsd]))
  const cost = money.reduce((s, n) => s + n, 0)
  const active = jobs.filter((j) => j.payload.explorationId === state.active)
  const canShow = (j: Job) =>
    !state.rounds.some((r) => r.id === j.payload.explorationId && r.blind && (r.id !== state.active || blind))
  return (
    <div className={'run-panel' + (open ? ' open' : '')}>
      <div className="run-head">
        <button aria-expanded={open} onClick={toggle}>
          <Terminal size={15} />
          실행 기록 {jobs.length > 0 && <b>{jobs.length}</b>}
          {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>
        {!!running.length && (
          <small className="inline purple">
            <LoaderCircle size={13} className="spin" />
            {running.length}개 실행 중
          </small>
        )}
        <div className="grow" />
        {tokens > 0 && (
          <small>
            {tokens.toLocaleString()} 토큰{money.length > 0 ? ' · $' + cost.toFixed(4) : ''} · 보고분
          </small>
        )}
        <button onClick={openSource} aria-label={state.settings.source?.ref ?? '소스 연결'}>
          <FolderGit2 size={15} />
          <span className="truncate">{state.settings.source?.ref ?? '소스 연결'}</span>
        </button>
      </div>
      {open && (
        <div className="run-list">
          <div className="row">
            <p className="sub">
              이번 탐색 {active.length}회 · 프로젝트 {jobs.length}회 · 모델이 제공한 사용량만 집계합니다.
            </p>
            {!!running.length && (
              <button
                className="secondary small"
                onClick={() => app.safe(() => Promise.all(running.map(app.cancel)))}
              >
                전체 중단
              </button>
            )}
          </div>
          {jobs.map((job) => {
            const u = job.result?.usage
            const reveal = canShow(job)
            return (
              <details
                key={job.id}
                onToggle={(e) => {
                  if (e.currentTarget.open && job.deferred && reveal)
                    app.safe(() => app.hydrate([ticketOf(job)]))
                }}
              >
                <summary>
                  <StatusBadge run={job} />
                  <b>{kinds[job.payload.kind as keyof typeof kinds]}</b>
                  <span>
                    {reveal
                      ? String(
                          job.result?.model ??
                            job.payload.angle ??
                            (job.payload.kind === 'publish'
                              ? job.payload.channel === 'git'
                                ? 'Git 브랜치'
                                : '정적 화면'
                              : ''),
                        )
                      : '블라인드 비교'}
                  </span>
                  <small>{relative(job.createdAt)}</small>
                </summary>
                {job.deferred && reveal && (
                  <button className="textlink" onClick={() => app.safe(() => app.hydrate([ticketOf(job)]))}>
                    상세 기록 불러오기
                  </button>
                )}
                {isActive(job) && (
                  <button
                    className="secondary small"
                    disabled={job.cancelRequested}
                    onClick={() => app.safe(() => app.cancel(job))}
                  >
                    중단
                  </button>
                )}
                <small>
                  시작 요청 {new Date(job.createdAt).toLocaleString('ko-KR')} · 최종 갱신{' '}
                  {new Date(job.updatedAt).toLocaleString('ko-KR')}
                </small>
                {u && (
                  <p>
                    입력 {u.input ?? '미확인'} · 출력 {u.output ?? '미확인'} ·{' '}
                    {u.costUsd === undefined ? '비용 미확인' : '$' + u.costUsd}
                  </p>
                )}
                {job.result?.build?.checks.map((c, i) => (
                  <div className="inline" key={i}>
                    <Pill className={c.status}>{c.status}</Pill>
                    {c.name} {c.detail}
                  </div>
                ))}
                {reveal && (
                  <pre>
                    {[job.error, ...(job.result?.warnings ?? []), ...job.logs].filter(Boolean).join('\n')}
                  </pre>
                )}
              </details>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function RunPlaceholder({ job, c, onRetry }: { job?: Job; c: Candidate; onRetry: () => void }) {
  const app = useApp()
  const [recovering, recover] = useState(false)
  if (!job) {
    const ticket = c.ticket
    const waiting = recovering || (!!ticket && app.sending.includes(ticket))
    if (waiting) return <Busy text="실행 기록을 확인하고 있습니다." />
    const queued = app.project?.state.unconfirmed?.some((d) => d.targets.some((t) => t.ticket === ticket))
    return (
      <Empty
        title="실행 등록을 확인하지 못했습니다."
        description={c.submitError ?? '같은 요청의 기록이 있으면 다시 연결합니다.'}
      >
        {ticket && queued && (
          <>
            <p>미등록된 경우에만 이전에 선택한 설정과 자료로 이 후보를 생성합니다.</p>
            <button
              className="secondary small"
              onClick={() => {
                recover(true)
                app.safe(async () => {
                  try {
                    await app.recover(ticket)
                  } finally {
                    recover(false)
                  }
                })
              }}
            >
              확인하고 이어서 실행
            </button>
          </>
        )}
      </Empty>
    )
  }
  const active = isActive(job)
  return (
    <Empty
      icon={active ? <LoaderCircle className="spin" /> : <AlertTriangle className="danger" />}
      title={active ? '후보를 만들고 있습니다.' : '생성된 결과가 없습니다.'}
      description={job.error ?? job.logs.at(-1)}
    >
      <StatusBadge run={job} />
      {active ? (
        <button
          className="ghost small"
          disabled={job.cancelRequested}
          onClick={() => app.safe(() => app.cancel(job))}
        >
          <Square size={13} />이 후보 중단
        </button>
      ) : (
        <button className="secondary small" onClick={onRetry}>
          <RefreshCw size={14} />이 후보만 다시
        </button>
      )}
    </Empty>
  )
}
