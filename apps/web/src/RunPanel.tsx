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
import { extractPartialArtifact } from './state/partialJson.ts'
import type { StreamPreview } from './state/types.ts'
import { Busy, classNames, Empty, Pill, StatusBadge, relative, statusNames } from './common.tsx'
import { btn, ui } from './ui/primitives.tsx'
import { PinStatusBadge } from './workspace/PinStatusBadge.tsx'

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
    <div
      className={classNames(
        'flex flex-col flex-none min-w-0 min-h-0 max-h-[44%] border-t border-line bg-surface relative z-4',
        open && 'h-[min(36%,335px)] max-[780px]:h-[min(44%,365px)]',
      )}
    >
      <div className="run-head flex items-center flex-none min-w-0 gap-3.5 max-[780px]:gap-1.5 min-h-[38px] max-[780px]:min-h-[35px] px-4.5 max-[780px]:px-3 text-muted">
        <button
          type="button"
          className="inline-flex items-center gap-1.5 max-[780px]:gap-1 min-h-8 text-xs font-semibold text-muted hover:text-link transition-colors shrink-0"
          aria-expanded={open}
          onClick={toggle}
        >
          <Terminal size={15} />
          실행 기록{' '}
          {jobs.length > 0 && (
            <b className="rounded-xs bg-inset px-1.5 py-0.5 text-[11px] font-semibold text-body tabular-nums">
              {jobs.length}
            </b>
          )}
          {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>
        {!!running.length && (
          <small className="inline-flex items-center gap-1.5 text-xs font-medium text-link shrink-0">
            <LoaderCircle size={13} className="spin" />
            {running.length}개 실행 중
          </small>
        )}
        <div className="grow" />
        {(tokens > 0 || reported > 0) && (
          <small
            className={classNames(
              'text-xs max-[780px]:text-[11px] text-muted whitespace-nowrap tabular-nums',
              running.length > 0 && 'max-[520px]:hidden',
            )}
          >
            {tokens > 0 && tokens.toLocaleString() + ' 토큰'}
            {reported > 0 ? (tokens > 0 ? ' · ' : '') + '$' + cost.toFixed(4) : ''} · 보고분
          </small>
        )}
        <button
          type="button"
          className="inline-flex items-center justify-center gap-1.5 min-h-8 min-w-7 max-w-[27%] text-xs font-semibold text-muted hover:text-link transition-colors"
          onClick={openSource}
          aria-label={state.settings.source?.ref ?? '소스 연결'}
          title={state.settings.source?.ref ?? '소스 연결'}
        >
          <FolderGit2 size={15} />
          <span className="truncate max-[520px]:hidden">{state.settings.source?.ref ?? '소스 연결'}</span>
        </button>
      </div>
      {open && (
        <div className="run-list flex-1 min-h-0 overflow-auto overscroll-contain [scrollbar-width:thin] px-5 py-3 max-[780px]:px-3 max-[780px]:py-2.5 text-[13px] border-t border-line">
          <div className="flex flex-wrap items-center gap-2 max-[780px]:gap-1.5 text-xs text-muted py-2 sticky -top-3 max-[780px]:static bg-surface z-1 border-b border-line">
            <div className={ui.segTrack + ' max-[780px]:w-full max-[780px]:justify-between'}>
              {(
                [
                  ['all', '전체'],
                  ['current', '이번 탐색'],
                  ['running', '진행 중'],
                  ['issues', '확인 필요'],
                ] as const
              ).map(([k, name]) => (
                <button
                  type="button"
                  key={k}
                  className={ui.segItem + ' text-xs min-h-8 px-2.5 max-[780px]:px-1.5 max-[780px]:flex-1'}
                  aria-pressed={filter === k}
                  aria-label={name}
                  onClick={() => {
                    choose(k)
                    more(40)
                  }}
                >
                  {name}
                  {k === 'issues' && !!issues.length && (
                    <b className="rounded-xs bg-error-bg px-1 text-[11px] font-semibold text-error tabular-nums">
                      {issues.length}
                    </b>
                  )}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 flex-1 min-w-[136px] max-w-[320px] rounded-sm border border-edge bg-panel px-2.5 focus-within:border-accent">
              <Search size={15} className="shrink-0 text-muted" />
              <input
                type="search"
                className="flex-1 min-w-0 py-1.5 bg-transparent text-[13px] text-ink placeholder:text-muted/80"
                placeholder="목표, 결과, 모델 검색"
                value={query}
                aria-label="실행 기록 검색"
                onChange={(e) => {
                  find(e.target.value)
                  more(40)
                }}
              />
            </label>
            <span role="status" className="tabular-nums">
              {visible.length.toLocaleString()}건
            </span>
            {!!running.length && (
              <button
                type="button"
                className={btn('secondary', 'sm', 'ml-auto')}
                onClick={() => app.safe(() => Promise.all(running.map(app.cancel)))}
              >
                전체 중단
              </button>
            )}
          </div>
          {!visible.length && (
            <p className="py-5 text-muted">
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
                className="border-b border-line"
                onToggle={(e) => {
                  if (e.currentTarget.open && job.deferred && reveal)
                    app.safe(() => app.hydrate([ticketOf(job)]))
                }}
              >
                <summary className="flex items-center gap-3 max-[780px]:gap-1.5 min-h-9.5 px-1 rounded-xs cursor-pointer hover:bg-surface-hover">
                  <StatusBadge run={job} />
                  <b className="text-ink whitespace-nowrap font-semibold">
                    {kinds[job.payload.kind as keyof typeof kinds]}
                  </b>
                  <span className="flex-1 min-w-0 truncate text-body">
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
                  <small className="text-xs text-muted shrink-0 max-[780px]:hidden">
                    {relative(job.createdAt)}
                  </small>
                </summary>
                <div className="pb-3 pt-1.5 flex flex-col gap-2">
                  <div className="flex items-center flex-wrap gap-2">
                    {round && (
                      <button
                        type="button"
                        className={btn('secondary', 'sm')}
                        onClick={() => go(round.id, target)}
                      >
                        {target ? '연결된 후보 열기' : '이 탐색 열기'}
                        <ArrowUpRight size={14} />
                      </button>
                    )}
                    {job.deferred && reveal && (
                      <button
                        type="button"
                        className="text-[13px] font-semibold text-link hover:underline"
                        onClick={() => app.safe(() => app.hydrate([ticketOf(job)]))}
                      >
                        상세 기록 불러오기
                      </button>
                    )}
                    {isActive(job) && (
                      <button
                        type="button"
                        className={btn('secondary', 'sm')}
                        disabled={job.cancelRequested}
                        onClick={() => app.safe(() => app.cancel(job))}
                      >
                        중단
                      </button>
                    )}
                  </div>
                  <small className="block text-xs text-muted">
                    시작 요청 {new Date(job.createdAt).toLocaleString('ko-KR')} · 최종 갱신{' '}
                    {new Date(job.updatedAt).toLocaleString('ko-KR')}
                  </small>
                  {u && (
                    <p className="m-0 text-xs text-body tabular-nums">
                      입력 {u.input ?? '미확인'} · 출력 {u.output ?? '미확인'}
                      {u.cachedInput ? ` · 캐시 ${u.cachedInput.toLocaleString('ko-KR')}` : ''}
                      {u.reasoningTokens ? ` · 추론 ${u.reasoningTokens.toLocaleString('ko-KR')}` : ''} ·{' '}
                      {u.costUsd === undefined ? '비용 미확인' : '$' + u.costUsd}
                    </p>
                  )}
                  {job.result?.pinStatuses?.length ? (
                    <PinStatusBadge statuses={job.result.pinStatuses} />
                  ) : null}
                  {job.result?.build?.checks.map((c, i) => (
                    <div className="flex items-center gap-2 text-xs text-body" key={i}>
                      <Pill className={c.status}>{c.status}</Pill>
                      <span>
                        {c.name} {c.detail}
                      </span>
                    </div>
                  ))}
                  {reveal && (
                    <pre className="m-0 rounded-sm border border-line bg-soft p-3 font-mono text-xs leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {[job.error, ...(job.result?.warnings ?? []), ...job.logs].filter(Boolean).join('\n')}
                    </pre>
                  )}
                </div>
              </details>
            )
          })}
          {visible.length > limit && (
            <button
              type="button"
              className={btn('secondary', 'sm', 'mt-2')}
              onClick={() => more((n) => n + 40)}
            >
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
    void since
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [since])
  return (
    <span role="timer" className="text-xs font-medium tabular-nums text-muted" aria-label="경과 시간">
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
  const [showRawStream, setShowRawStream] = useState(false)
  const previewRef = useRef<HTMLPreElement>(null)
  const previewStick = useRef(true)
  const reasoningRef = useRef<HTMLPreElement>(null)
  const reasoningStick = useRef(true)
  const active = !!job && isActive(job)
  const rawStreamText = active && stream?.text ? stream.text : ''
  const previewText = rawStreamText ? tailDisplay(rawStreamText) : ''
  const partial = useMemo(
    () => (rawStreamText ? extractPartialArtifact(rawStreamText) : null),
    [rawStreamText],
  )
  const reasoningText = active && stream?.reasoning ? tailDisplay(stream.reasoning) : ''

  useEffect(() => {
    void previewText
    const el = previewRef.current
    if (!el || !previewStick.current) return
    const raf = requestAnimationFrame(() => {
      if (previewRef.current && previewStick.current) {
        previewRef.current.scrollTop = previewRef.current.scrollHeight
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [previewText])

  useEffect(() => {
    void reasoningText
    const el = reasoningRef.current
    if (!el || !reasoningStick.current) return
    const raf = requestAnimationFrame(() => {
      if (reasoningRef.current && reasoningStick.current) {
        reasoningRef.current.scrollTop = reasoningRef.current.scrollHeight
      }
    })
    return () => cancelAnimationFrame(raf)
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
              type="button"
              className={btn('secondary', 'sm', 'mt-2')}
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
      icon={
        active ? (
          <LoaderCircle size={22} className="spin text-accent" />
        ) : (
          <AlertTriangle size={22} className="text-error" />
        )
      }
      title={active ? '후보를 만들고 있습니다.' : '생성된 결과가 없습니다.'}
      description={job.error ?? job.logs.at(-1)}
    >
      <div className="flex items-center justify-center gap-2 mt-3 mb-1.5">
        <StatusBadge run={job} />
        {active && <ElapsedTimer since={startedAt} />}
      </div>
      {active && previewText && (
        <div className="w-full my-2 text-left">
          {partial && (
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-[11px] font-semibold text-link">실시간 구조화 미리보기</span>
              <button
                type="button"
                className="text-[11px] font-medium text-muted hover:text-ink underline"
                onClick={() => setShowRawStream((v) => !v)}
              >
                {showRawStream ? '구조화 미리보기' : '원문 스트림 보기'}
              </button>
            </div>
          )}
          {partial && !showRawStream ? (
            <div
              role="region"
              aria-label="실시간 생성 미리보기"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard-focusable for WCAG 2.1
              tabIndex={0}
              className="stream-preview w-full max-h-56 overflow-auto rounded-md border border-line bg-panel px-3.5 py-3 text-left shadow-card [scrollbar-width:thin] space-y-2"
            >
              {partial.title && (
                <h4 className="m-0 text-sm font-bold text-ink leading-snug">{partial.title}</h4>
              )}
              {partial.summary && (
                <p className="m-0 text-xs leading-relaxed text-body whitespace-pre-wrap">{partial.summary}</p>
              )}
              {partial.diagramCode && (
                <pre className="m-0 rounded-sm border border-line bg-soft px-2.5 py-2 font-mono text-[11px] leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {tailDisplay(partial.diagramCode)}
                </pre>
              )}
              {partial.slides && partial.slides.length > 0 && (
                <ol className="m-0 pl-4 space-y-1 text-xs text-body">
                  {partial.slides.slice(0, 8).map((sl, idx) => (
                    <li key={idx}>
                      <strong className="font-semibold text-ink">{sl.title || `슬라이드 ${idx + 1}`}</strong>
                      {sl.body ? <span className="ml-1.5 text-muted">{sl.body.slice(0, 72)}</span> : null}
                    </li>
                  ))}
                </ol>
              )}
              {!partial.diagramCode && !partial.slides?.length && partial.markdown && (
                <div className="border-t border-line pt-2 text-xs leading-relaxed text-body whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {tailDisplay(partial.markdown)}
                </div>
              )}
            </div>
          ) : (
            <pre
              ref={previewRef}
              role="region"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard-focusable for WCAG 2.1
              tabIndex={0}
              className="stream-preview w-full max-h-52 overflow-auto text-left rounded-md border border-line bg-soft px-3.5 py-2.5 font-mono text-xs leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere] [scrollbar-width:thin]"
              aria-label="실시간 생성 미리보기"
              onScroll={(e) => {
                const el = e.currentTarget
                previewStick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
              }}
            >
              {previewText}
            </pre>
          )}
        </div>
      )}
      {active && reasoningText && (
        <details className="stream-disclosure w-full text-left my-1.5">
          <summary className="text-xs font-semibold text-muted hover:text-ink py-1 cursor-pointer select-none">
            추론 과정 보기
          </summary>
          <pre
            ref={reasoningRef}
            className="w-full max-h-48 overflow-auto text-left rounded-md border border-line bg-soft px-3.5 py-2.5 mt-1 font-mono text-xs leading-relaxed text-body whitespace-pre-wrap [overflow-wrap:anywhere] [scrollbar-width:thin]"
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
        <details className="stream-disclosure w-full text-left my-1.5">
          <summary className="text-xs font-semibold text-muted hover:text-ink py-1 cursor-pointer select-none">
            실행 로그 보기 ({job.logs.length})
          </summary>
          <pre className="w-full max-h-48 overflow-auto text-left rounded-md border border-line bg-soft px-3.5 py-2.5 mt-1 font-mono text-xs leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere] [scrollbar-width:thin]">
            {job.logs.join('\n')}
          </pre>
        </details>
      )}
      {active ? (
        <button
          type="button"
          className={btn('ghost', 'sm', 'mt-2')}
          disabled={job.cancelRequested}
          onClick={() => app.safe(() => app.cancel(job))}
        >
          <Square size={13} />이 후보 중단
        </button>
      ) : (
        <button type="button" className={btn('secondary', 'sm', 'mt-2')} onClick={onRetry}>
          <RefreshCw size={14} />이 후보만 다시
        </button>
      )}
    </Empty>
  )
}
