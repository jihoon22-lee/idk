import { useRef, useState } from 'react'
import { ArrowUpRight, GitBranch, GitPullRequest, Globe, LoaderCircle } from 'lucide-react'
import { baseJob, uid } from '@idk/engine'
import { isActive, type Channel, type Job } from '@idk/contracts'
import { Modal, classNames, failText } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import type { BuildProps } from '../buildProps.ts'

async function deterministicPublishTicket(seed: string): Promise<string | undefined> {
  if (!globalThis.crypto?.subtle) return undefined
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)))
  hash[6] = (hash[6]! & 0x0f) | 0x50
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = Array.from(hash.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export default function Publication({
  context,
  job,
  valid,
}: {
  context: BuildProps
  job: Job
  valid: boolean
}) {
  const [channel, choose] = useState<Channel>()
  const [gitMode, setGitMode] = useState<'orphan' | 'parented'>('orphan')
  const [confirmed, confirm] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const fallbackTickets = useRef(new Map<string, string>())
  const build = job.result?.build
  const destinations = build?.publication
  if (!destinations || !build || job.payload.via !== 'runner' || job.status !== 'succeeded' || build.error)
    return null
  const { git, site } = destinations
  const { state, options, jobs, submit } = context
  function status(kind: Channel) {
    const runs = jobs.filter(
      (j) =>
        j.payload.kind === 'publish' &&
        j.payload.channel === kind &&
        j.payload.runId === job.id &&
        j.payload.seal === destinations?.[kind]?.seal,
    )
    return runs.find((j) => j.status === 'succeeded' && j.result?.published) ?? runs.find(isActive) ?? runs[0]
  }
  function select(kind?: Channel) {
    setError('')
    confirm(false)
    setGitMode('orphan')
    choose(kind)
  }
  const ready = valid && options.runner.connected
  const current = channel && status(channel)
  const target = channel && destinations[channel]
  const active = current && isActive(current)
  const done = current?.status === 'succeeded' && current.result?.published
  async function request() {
    if (!ready || !confirmed || !build || !channel || !target || sending || active || done) return
    setSending(true)
    setError('')
    try {
      const priorFailures = jobs.filter(
        (j) =>
          j.payload.kind === 'publish' &&
          j.payload.channel === channel &&
          j.payload.runId === job.id &&
          j.payload.seal === target.seal &&
          j.status === 'failed',
      ).length
      const seed = `idk:publish:${job.id}:${build.buildId}:${channel}:${target.seal}:${priorFailures}`
      let ticket = await deterministicPublishTicket(seed)
      if (!ticket) {
        ticket = fallbackTickets.current.get(seed)
        if (!ticket) {
          ticket = uid()
          fallbackTickets.current.set(seed, ticket)
        }
      }
      await submit({
        ...baseJob(state.settings, state.active, ticket, 'runner'),
        kind: 'publish',
        via: 'runner',
        runId: job.id,
        buildId: build.buildId,
        channel,
        seal: target.seal,
        confirmed: true,
        ...(channel === 'git' && gitMode === 'parented' ? { gitMode: 'parented' as const } : {}),
      })
      confirm(false)
    } catch (e) {
      setError(failText(e))
    } finally {
      setSending(false)
    }
  }
  function label(kind: Channel, text: string) {
    const item = status(kind)
    if (item && isActive(item))
      return (
        <>
          <LoaderCircle size={15} className="spin" />
          게시 요청 중
        </>
      )
    return item?.status === 'succeeded' ? '게시 기록' : text
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-line bg-panel p-3.5">
      <div>
        <strong className="text-sm font-semibold text-ink">게시</strong>
        <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
          {!valid
            ? '실행한 버전과 현재 입력이 다릅니다.'
            : !options.runner.connected
              ? '빌드에 사용한 개인 실행기를 연결하세요.'
              : '대상을 검토한 뒤 개인 실행기에서 승인하세요.'}
        </p>
      </div>
      <div className="flex items-center justify-end shrink-0 flex-wrap gap-2">
        {git && (
          <button
            className={btn('secondary', 'sm')}
            type="button"
            aria-label="Git 브랜치 게시"
            onClick={() => select('git')}
          >
            <GitBranch size={15} />
            {label('git', 'Git 브랜치')}
          </button>
        )}
        {site && (
          <button
            className={btn('secondary', 'sm')}
            type="button"
            aria-label="정적 화면 공개"
            onClick={() => select('site')}
          >
            <Globe size={15} />
            {label('site', '화면 공개')}
          </button>
        )}
      </div>
      {channel && target && (
        <Modal
          title={channel === 'git' ? 'Git 브랜치 게시' : '정적 화면 공개'}
          close={() => {
            if (!sending) select()
          }}
        >
          <div className="flex flex-col gap-4 min-w-0 text-[13px] text-ink [overflow-wrap:anywhere]">
            <div className="flex flex-col gap-1 rounded-md border border-line bg-soft px-3.5 py-3 text-xs text-muted">
              <strong className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                {target.name}
              </strong>
              <span>{channel === 'git' ? 'idk/' + build.buildId : '빌드 ' + build.buildId.slice(0, 8)}</span>
            </div>
            {channel === 'git' && git ? (
              <>
                {git.parented && !done && !active && (
                  <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Git 브랜치 생성 방식">
                    <span className="text-xs font-semibold text-ink">브랜치 생성 방식</span>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={gitMode === 'orphan'}
                        disabled={sending}
                        className={classNames(
                          'flex flex-col items-start gap-0.5 rounded-md border px-3 py-2.5 text-left transition-colors',
                          gitMode === 'orphan'
                            ? 'border-accent bg-accent-soft text-link'
                            : 'border-edge bg-panel text-ink hover:border-edge-strong hover:bg-surface-hover',
                        )}
                        onClick={() => setGitMode('orphan')}
                      >
                        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                          <GitBranch size={14} />
                          독립 브랜치 (기본)
                        </span>
                        <span className="text-[11px] leading-snug text-muted">
                          초기 커밋이 없는 저장소에서도 새 이력으로 안전하게 게시합니다.
                        </span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={gitMode === 'parented'}
                        disabled={sending}
                        className={classNames(
                          'flex flex-col items-start gap-0.5 rounded-md border px-3 py-2.5 text-left transition-colors',
                          gitMode === 'parented'
                            ? 'border-accent bg-accent-soft text-link'
                            : 'border-edge bg-panel text-ink hover:border-edge-strong hover:bg-surface-hover',
                        )}
                        onClick={() => setGitMode('parented')}
                      >
                        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                          <GitPullRequest size={14} />
                          PR용 부모 커밋 브랜치
                        </span>
                        <span className="text-[11px] leading-snug text-muted">
                          원격 기본 브랜치 기준 diff 생성
                        </span>
                      </button>
                    </div>
                  </div>
                )}
                <p className="m-0 text-body leading-relaxed">
                  {gitMode === 'parented'
                    ? '원격 기본 브랜치(HEAD)를 부모 커밋으로 새 브랜치를 만들어 PR용 diff를 생성합니다. 기존 브랜치는 바뀌지 않습니다. 대상 저장소에서 자동 배포가 시작될 수 있습니다.'
                    : '실행한 소스 전체를 새 이력의 독립 브랜치로 보냅니다. 기존 브랜치는 바뀌지 않습니다. 대상 저장소에서 자동 배포가 시작될 수 있습니다.'}
                </p>
                <details open>
                  <summary className="cursor-pointer font-semibold text-ink">
                    보낼 파일 {git.paths.length}개
                  </summary>
                  <ul className="mt-2 max-h-48 overflow-auto rounded-md border border-line bg-soft px-3.5 py-2 list-none font-mono text-xs leading-7 text-body">
                    {git.paths.map((path) => (
                      <li key={path}>
                        <bdi>{path}</bdi>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            ) : (
              <p className="m-0 text-body leading-relaxed">
                검증한 화면을 누구나 열 수 있는 독립 HTML 파일로 게시합니다. 화면에 포함된 글과 데이터,
                브라우저 코드가 공개되며 서버 프로그램이나 소스 ZIP은 게시하지 않습니다.
              </p>
            )}
            {done ? (
              <div
                role="status"
                className="flex flex-col gap-2 rounded-md border border-good/30 bg-good-bg p-3.5 text-good"
              >
                {done.revision ? (
                  <strong className="text-sm font-semibold">원격 커밋 확인 · {done.revision}</strong>
                ) : (
                  <>
                    <strong className="text-sm font-semibold">
                      정적 파일을 기록하고 내용을 확인했습니다.
                    </strong>
                    <p className="m-0 text-xs">외부에서 접속할 수 있는지는 별도로 확인하세요.</p>
                    {site && (
                      <a
                        href={site.name}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 self-start text-[13px] font-semibold text-link hover:underline"
                      >
                        게시 화면 열기 <ArrowUpRight size={15} />
                      </a>
                    )}
                  </>
                )}
              </div>
            ) : active ? (
              <div role="status" className="flex flex-col gap-2 rounded-md border border-line bg-soft p-3.5">
                <strong className="text-sm font-semibold text-ink">
                  개인 실행기에서 게시 요청을 확인해 주세요.
                </strong>
                <p className="m-0 text-body">
                  대상이 일치하면 터미널에 표시된 문구를 입력하세요. 창을 닫아도 요청은 유지됩니다.
                </p>
              </div>
            ) : (
              <>
                {current && (
                  <p role="status" className={ui.noticeError}>
                    {current.error || '요청이 중단됐습니다.'} 다시 요청하기 전에 대상의 상태를 확인하세요.
                  </p>
                )}
                <label className="flex items-start gap-2.5 break-keep [overflow-wrap:anywhere] leading-relaxed cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 accent-accent cursor-pointer"
                    checked={confirmed}
                    disabled={sending || !ready}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  <span>
                    {channel === 'git'
                      ? '보낼 파일 전체와 저장소 공개 범위를 확인했습니다.'
                      : '화면과 포함된 자료를 외부에 공개해도 됩니다.'}
                  </span>
                </label>
                {!ready && (
                  <p className="m-0 text-xs text-muted">
                    같은 버전과 개인 실행기를 선택해야 요청할 수 있습니다.
                  </p>
                )}
                {error && (
                  <p role="alert" className={ui.noticeError}>
                    {error}
                  </p>
                )}
                <div className="flex items-center justify-end gap-2">
                  <button
                    className={btn('primary', 'sm', 'primary')}
                    type="button"
                    disabled={!ready || !confirmed || sending}
                    onClick={() => void request()}
                  >
                    {sending ? '요청 중…' : '개인 실행기에 게시 요청'}
                  </button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
