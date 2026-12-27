import { useState } from 'react'
import { ArrowUpRight, GitBranch, Globe, LoaderCircle } from 'lucide-react'
import { baseJob, uid } from '@idk/engine'
import { isActive, type Channel, type Job } from '@idk/contracts'
import { Modal, failText } from '../common.tsx'
import type { BuildProps } from '../buildProps.ts'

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
  const [confirmed, confirm] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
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
      await submit({
        ...baseJob(state.settings, state.active, uid(), 'runner'),
        kind: 'publish',
        via: 'runner',
        runId: job.id,
        buildId: build.buildId,
        channel,
        seal: target.seal,
        confirmed: true,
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
          <LoaderCircle className="bld-turn" />
          게시 요청 중
        </>
      )
    return item?.status === 'succeeded' ? '게시 기록' : text
  }
  return (
    <div className="bld-publication">
      <div>
        <strong>게시</strong>
        <p className="bld-note">
          {!valid
            ? '실행한 버전과 현재 입력이 다릅니다.'
            : !options.runner.connected
              ? '빌드에 사용한 개인 실행기를 연결하세요.'
              : '대상을 검토한 뒤 개인 실행기에서 승인하세요.'}
        </p>
      </div>
      <div className="bld-actions">
        {git && (
          <button
            className="bld-btn"
            type="button"
            aria-label="Git 브랜치 게시"
            onClick={() => select('git')}
          >
            <GitBranch />
            {label('git', 'Git 브랜치')}
          </button>
        )}
        {site && (
          <button
            className="bld-btn"
            type="button"
            aria-label="정적 화면 공개"
            onClick={() => select('site')}
          >
            <Globe />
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
          <div className="bld-form bld-release">
            <div className="bld-summary">
              <strong>{target.name}</strong>
              <span>{channel === 'git' ? 'idk/' + build.buildId : '빌드 ' + build.buildId.slice(0, 8)}</span>
            </div>
            {channel === 'git' && git ? (
              <>
                <p>
                  실행한 소스 전체를 새 이력의 독립 브랜치로 보냅니다. 기존 브랜치는 바뀌지 않습니다. 대상
                  저장소에서 자동 배포가 시작될 수 있습니다.
                </p>
                <details open>
                  <summary>보낼 파일 {git.paths.length}개</summary>
                  <ul className="bld-filelist">
                    {git.paths.map((path) => (
                      <li key={path}>
                        <bdi>{path}</bdi>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            ) : (
              <p>
                검증한 화면을 누구나 열 수 있는 독립 HTML 파일로 게시합니다. 화면에 포함된 글과 데이터,
                브라우저 코드가 공개되며 서버 프로그램이나 소스 ZIP은 게시하지 않습니다.
              </p>
            )}
            {done ? (
              <div role="status" className="bld-form-stack">
                {done.revision ? (
                  <strong>원격 커밋 확인 · {done.revision}</strong>
                ) : (
                  <>
                    <strong>정적 파일을 기록하고 내용을 확인했습니다.</strong>
                    <p>외부에서 접속할 수 있는지는 별도로 확인하세요.</p>
                    {site && (
                      <a href={site.name} target="_blank" rel="noopener noreferrer" className="bld-link">
                        게시 화면 열기 <ArrowUpRight />
                      </a>
                    )}
                  </>
                )}
              </div>
            ) : active ? (
              <div role="status" className="bld-form-stack">
                <strong>개인 실행기에서 게시 요청을 확인해 주세요.</strong>
                <p>대상이 일치하면 터미널에 표시된 문구를 입력하세요. 창을 닫아도 요청은 유지됩니다.</p>
              </div>
            ) : (
              <>
                {current && (
                  <p role="status" className="bld-alert">
                    {current.error || '요청이 중단됐습니다.'} 다시 요청하기 전에 대상의 상태를 확인하세요.
                  </p>
                )}
                <label className="bld-consent">
                  <input
                    type="checkbox"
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
                {!ready && <p className="bld-note">같은 버전과 개인 실행기를 선택해야 요청할 수 있습니다.</p>}
                {error && (
                  <p role="alert" className="bld-alert">
                    {error}
                  </p>
                )}
                <div className="bld-actions">
                  <button
                    className="bld-btn bld-primary"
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
