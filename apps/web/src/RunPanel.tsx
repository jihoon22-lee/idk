import { useState, useMemo, useEffect, useRef } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Terminal,
  Search,
  ArrowUpRight,
  FolderGit2,
  RefreshCw,
  Square,
  LoaderCircle,
} from 'lucide-react'
import { isActive, ticketOf, type Job, type Candidate } from '@idk/contracts'
import { useApp } from './state.tsx'
import type { StreamPreview } from './state/types.ts'
import { Busy, Empty, Pill, StatusBadge, relative, statusNames } from './common.tsx'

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
  go,
}: {
  open: boolean
  toggle: () => void
  blind: boolean
  openSource: () => void
  go: (roundId: string, candidateId?: string) => void
}) {
  const app = useApp()
  const state = app.project!.state
  const { jobs } = app
  const [filter, choose] = useState<'all' | 'current' | 'running' | 'issues'>('all')
  const [query, find] = useState('')
  const [limit, more] = useState(40)
  const { running, tokens, cost, reported, issues } = useMemo(() => {
    const usage = jobs.flatMap((j) => (j.result?.usage ? [j.result.usage] : []))
    const money = usage.flatMap((u) => (u.costUsd === undefined ? [] : [u.costUsd]))
    return {
      tokens: usage.reduce((n, u) => n + (u.input ?? 0) + (u.output ?? 0), 0),
      cost: money.reduce((n, x) => n + x, 0),
      reported: money.length,
      running: jobs.filter(isActive),
      issues: jobs.filter((j) => j.status === 'failed' || j.status === 'unknown'),
    }
  }, [jobs])
  const { visible, rounds, links } = useMemo(() => {
    const rounds = new Map(state.rounds.map((r) => [r.id, r]))
    const links = new Map<string, string>()
    if (open)
      for (const r of state.rounds)
        for (const c of r.candidates)
          for (const ticket of [c.ticket, c.buildTicket, c.appliedTicket]) if (ticket) links.set(ticket, c.id)
    const needle = query.trim().toLocaleLowerCase('ko-KR')
    const candidates = filter === 'issues' ? issues : filter === 'running' ? running : jobs
    const visible = open
      ? candidates.filter((j) => {
          if (filter === 'current' && j.payload.explorationId !== state.active) return false
          if (!needle) return true
          const r = rounds.get(String(j.payload.explorationId))
          const hidden = r?.id === state.active ? blind : r?.blind
          const values = [
            kinds[j.payload.kind as keyof typeof kinds],
            statusNames[j.status],
            r?.goal,
            r?.change,
          ]
          if (!hidden)
            values.push(
              j.error,
              j.caption,
              j.result?.artifact?.title,
              j.result?.model,
              String(j.payload.angle ?? ''),
            )
          return values.filter(Boolean).join(' ').toLocaleLowerCase('ko-KR').includes(needle)
        })
      : []
    return { visible, rounds, links }
  }, [state.rounds, state.active, jobs, open, blind, query, filter, running, issues])
  const canShow = (j: Job) => {
    const round = rounds.get(String(j.payload.explorationId))
    return round?.id === state.active ? !blind : !round?.blind
  }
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
        {(tokens > 0 || reported > 0) && (
          <small>
            {tokens > 0 && tokens.toLocaleString() + ' 토큰'}
            {reported > 0 ? (tokens > 0 ? ' · ' : '') + '$' + cost.toFixed(4) : ''} · 보고분
          </small>
        )}
        <button onClick={openSource} aria-label={state.settings.source?.ref ?? '소스 연결'}>
          <FolderGit2 size={15} />
          <span className="truncate">{state.settings.source?.ref ?? '소스 연결'}</span>
        </button>
      </div>
      {open && (
        <div className="run-list">
          <div className="run-filter">
            <div className="seg">
              {(
                [
                  ['all', '전체'],
                  ['current', '이번 탐색'],
                  ['running', '진행 중'],
                  ['issues', '확인 필요'],
                ] as const
              ).map(([k, name]) => (
                <button
                  key={k}
                  aria-pressed={filter === k}
                  aria-label={name}
                  onClick={() => {
                    choose(k)
                    more(40)
                  }}
                >
                  {name}
                  {k === 'issues' && !!issues.length && <b>{issues.length}</b>}
                </button>
              ))}
            </div>
            <label>
              <Search size={15} />
              <input
                type="search"
                placeholder="목표, 결과, 모델 검색"
                value={query}
                aria-label="실행 기록 검색"
                onChange={(e) => {
                  find(e.target.value)
                  more(40)
                }}
              />
            </label>
            <span role="status">{visible.length.toLocaleString()}건</span>
            {!!running.length && (
              <button
                className="secondary small"
                onClick={() => app.safe(() => Promise.all(running.map(app.cancel)))}
              >
                전체 중단
              </button>
            )}
          </div>
          {!visible.length && (
            <p className="run-none">
              {jobs.length
                ? '표시할 실행이 없습니다. 필터나 검색어를 바꿔 보세요.'
                : '모델 생성이나 빌드가 시작되면 여기에 표시됩니다.'}
            </p>
          )}
          {visible.slice(0, limit).map((job) => {
            const u = job.result?.usage
            const round = rounds.get(String(job.payload.explorationId))
            const target = links.get(ticketOf(job))
            const title = job.result?.artifact?.title ?? job.caption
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
                          (title ? [title, job.result?.model].filter(Boolean).join(' · ') : undefined) ??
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
                {round && (
                  <button className="secondary small" onClick={() => go(round.id, target)}>
                    {target ? '연결된 후보 열기' : '이 탐색 열기'}
                    <ArrowUpRight size={14} />
                  </button>
                )}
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
          {visible.length > limit && (
            <button className="secondary small" onClick={() => more((n) => n + 40)}>
              더 보기 · {visible.length - limit}건 남음
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const STREAM_DISPLAY_LIMIT = 4000

function tailDisplay(value: string) {
  return value.length > STREAM_DISPLAY_LIMIT ? '…' + value.slice(-STREAM_DISPLAY_LIMIT) : value
}

function formatElapsed(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`
}

function ElapsedTimer({ since }: { since: number }) {
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [since])
  return (
    <span className="run-elapsed" aria-label="경과 시간">
      {formatElapsed((nowMs - since) / 1000)}
    </span>
  )
}

export function RunPlaceholder({
  job,
  c,
  onRetry,
  stream,
}: {
  job?: Job
  c: Candidate
  onRetry: () => void
  stream?: StreamPreview
}) {
  const app = useApp()
  const [recovering, recover] = useState(false)
  const previewRef = useRef<HTMLPreElement>(null)
  const previewStick = useRef(true)
  const reasoningRef = useRef<HTMLPreElement>(null)
  const reasoningStick = useRef(true)
  const active = !!job && isActive(job)
  const previewText = active && stream?.text ? tailDisplay(stream.text) : ''
  const reasoningText = active && stream?.reasoning ? tailDisplay(stream.reasoning) : ''

  useEffect(() => {
    const el = previewRef.current
    if (el && previewStick.current) el.scrollTop = el.scrollHeight
  }, [previewText])

  useEffect(() => {
    const el = reasoningRef.current
    if (el && reasoningStick.current) el.scrollTop = el.scrollHeight
  }, [reasoningText])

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

  const parsedCreatedAt = Date.parse(job.createdAt)
  const startedAt = Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : (stream?.startedAt ?? Date.now())

  return (
    <Empty
      icon={active ? <LoaderCircle className="spin" /> : <AlertTriangle className="danger" />}
      title={active ? '후보를 만들고 있습니다.' : '생성된 결과가 없습니다.'}
      description={job.error ?? job.logs.at(-1)}
    >
      <div className="run-status-row">
        <StatusBadge run={job} />
        {active && <ElapsedTimer since={startedAt} />}
      </div>
      {active && previewText && (
        <pre
          ref={previewRef}
          className="stream-preview"
          aria-label="실시간 생성 미리보기"
          onScroll={(e) => {
            const el = e.currentTarget
            previewStick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
          }}
        >
          {previewText}
        </pre>
      )}
      {active && reasoningText && (
        <details className="stream-disclosure">
          <summary>추론 과정 보기</summary>
          <pre
            ref={reasoningRef}
            className="stream-preview stream-reasoning"
            onScroll={(e) => {
              const el = e.currentTarget
              reasoningStick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
            }}
          >
            {reasoningText}
          </pre>
        </details>
      )}
      {job.logs.length > 0 && (
        <details className="stream-disclosure">
          <summary>실행 로그 보기 ({job.logs.length})</summary>
          <pre className="stream-logs">{job.logs.join('\n')}</pre>
        </details>
      )}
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
