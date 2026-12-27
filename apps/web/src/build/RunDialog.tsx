import { useState } from 'react'
import { Cloud, Laptop, Play, LoaderCircle, SlidersHorizontal, Plus, Trash2 } from 'lucide-react'
import { baseJob, uid } from '@idk/engine'
import type { BuildPayload, Job, Location, Via } from '@idk/contracts'
import type { BuildProps } from '../buildProps.ts'
import { failText, Modal } from '../common.tsx'
import { channel, checkedPath, commandText, runCommands, sameSource, sizeLabel, sizeOf } from './shared.ts'

type Props = {
  context: BuildProps
  previous?: Job
  close: () => void
  onRun: (request: BuildPayload) => Promise<void>
}
export default function RunDialog({ context, previous, close, onRun }: Props) {
  const { state, artifact, options, openSettings } = context
  const { settings, sourceContext } = state
  const source = settings.source
  const cached = previous?.payload.kind === 'build' ? (previous.payload as BuildPayload) : undefined
  const [via, setVia] = useState<Via>(settings.via)
  const [location, setLocation] = useState<Location>(settings.location)
  const [build, setBuild] = useState(commandText(cached?.commands?.build))
  const [test, setTest] = useState(commandText(cached?.commands?.test))
  const [dev, setDev] = useState(commandText(cached?.commands?.dev))
  const [port, setPort] = useState(cached?.commands?.port?.toString() ?? '')
  const [deletions, setDeletions] = useState('')
  const [cloudConsent, confirmCloud] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const target = channel(via, options)
  const moved = source?.kind === 'local' && via !== settings.via
  const unavailable = moved || !target?.[location] || (source?.kind === 'local' && !target?.local)
  const sourceDigest = source && sameSource(source, sourceContext?.source) ? sourceContext?.digest : undefined
  const fileCount = Object.keys(artifact.files).length
  const [previewChecks, setPreviewChecks] = useState(cached?.checks ?? artifact.checks ?? [])
  async function submit() {
    if (busy || unavailable || (location === 'cloud' && !cloudConsent)) return
    setError('')
    setBusy(true)
    try {
      const commands = runCommands(build, test, dev, port)
      const deletePaths = [
        ...new Set(
          deletions
            .split('\n')
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      ]
      if (deletePaths.length > 180) throw new Error('한 번에 삭제할 수 있는 파일은 최대 180개입니다.')
      if (deletePaths.some((name) => !checkedPath(name) || Object.hasOwn(artifact.files, name)))
        throw new Error('수정 파일과 겹치지 않는 삭제 경로를 입력해 주세요.')
      if (source && !sourceDigest) throw new Error('연결된 프로젝트에서 파일 확인을 다시 실행해 주세요.')
      const checks = previewChecks.map((c) => ({ selector: c.selector.trim(), text: c.text || undefined }))
      if (checks.some((c) => !c.selector || c.selector.length > 500 || (c.text?.length ?? 0) > 200))
        throw new Error('화면 검사의 CSS 선택자와 문구를 확인하세요.')
      const request: BuildPayload = {
        ...baseJob(settings, state.active || 'build', uid(), via),
        kind: 'build',
        files: artifact.files,
        source,
        sourceDigest,
        location,
        cloudConsent: location === 'cloud' && cloudConsent,
        commands,
        checks,
        deletePaths,
      }
      await onRun(request)
    } catch (e) {
      setError(failText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="빌드와 테스트"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="bld-form">
        <div className="bld-summary">
          <strong>{source?.ref ?? '새 프로젝트'}</strong>
          <span>
            {sourceDigest ? '기준 ' + sourceDigest.slice(0, 10) + ' · ' : ''}후보 파일 {fileCount}개 ·{' '}
            {sizeLabel(sizeOf(artifact.files))}
          </span>
        </div>
        <div className="bld-form-stack">
          <div className="bld-between">
            <strong className="bld-title">실행 위치</strong>
            <select
              aria-label="실행기 선택"
              value={via}
              className="bld-via"
              disabled={busy}
              onChange={(e) => {
                setVia(e.target.value as Via)
                confirmCloud(false)
              }}
            >
              <option value="server">서버</option>
              <option value="runner">개인 실행기{options.runner.connected ? '' : ' · 연결 안 됨'}</option>
            </select>
          </div>
          <div className="bld-segment" role="group" aria-label="빌드 환경">
            <button
              type="button"
              disabled={busy || !target?.local}
              aria-pressed={location === 'local'}
              onClick={() => {
                setLocation('local')
                confirmCloud(false)
              }}
            >
              <Laptop />
              로컬
            </button>
            <button
              type="button"
              disabled={busy || !target?.cloud}
              aria-pressed={location === 'cloud'}
              onClick={() => {
                setLocation('cloud')
                confirmCloud(false)
              }}
            >
              <Cloud />
              클라우드
            </button>
          </div>
          {moved ? (
            <p className="bld-alert">
              로컬 프로젝트를 다른 실행기에서 사용하려면 프로젝트 연결에서 파일을 다시 확인하세요.
            </p>
          ) : unavailable ? (
            <p className="bld-alert">
              이 환경에 접근할 수 없습니다.{' '}
              <button type="button" onClick={openSettings}>
                실행기 설정
              </button>
            </p>
          ) : (
            <p className="bld-note">
              {location === 'local'
                ? '실행기의 격리된 작업 사본을 사용합니다.'
                : '작업 전용 클라우드 환경을 만들고 실행 후 폐기합니다.'}{' '}
              원본 반영은 변경 사항 검토 후 별도로 진행합니다.
            </p>
          )}
          {via === 'runner' && !unavailable && (
            <p className="bld-note">
              실행 로그, 변경 내역과 미리보기가 idk 서버로 돌아옵니다. 게시 대상을 설정했다면 대상 이름과
              Git에 보낼 파일 목록도 포함됩니다. 실제 게시에는 별도 승인이 필요합니다.
            </p>
          )}
        </div>
        <details className="bld-details">
          <summary>
            <SlidersHorizontal />
            실행 명령과 포트
          </summary>
          <div className="bld-form-stack">
            <p className="bld-note">
              각 명령을 비우면 프로젝트의 기본 스크립트를 찾습니다. 공백이 있는 인수는 따옴표로 감싸세요.
            </p>
            <label>
              빌드
              <input
                autoComplete="off"
                spellCheck={false}
                value={build}
                placeholder="npm run build"
                onChange={(e) => setBuild(e.target.value)}
              />
            </label>
            <label>
              테스트
              <input
                autoComplete="off"
                spellCheck={false}
                value={test}
                placeholder="npm test"
                onChange={(e) => setTest(e.target.value)}
              />
            </label>
            <div className="bld-split">
              <label>
                개발 서버
                <input
                  autoComplete="off"
                  spellCheck={false}
                  value={dev}
                  placeholder="node server.js"
                  onChange={(e) => setDev(e.target.value)}
                />
              </label>
              <label>
                포트
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={port}
                  placeholder="4173"
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
            </div>
            <p className="bld-note">개발 서버는 지정한 포트에서 HTML을 읽은 후 종료합니다.</p>
            {source && (
              <label>
                작업 사본에서 삭제할 파일 경로
                <textarea
                  rows={2}
                  placeholder="한 줄에 한 경로"
                  value={deletions}
                  onChange={(e) => setDeletions(e.target.value)}
                />
              </label>
            )}
          </div>
        </details>
        <details className="bld-details">
          <summary>화면 검사{previewChecks.length ? ' · ' + previewChecks.length + '건' : ''}</summary>
          <div className="bld-form-stack">
            <p className="bld-note">
              데스크톱과 모바일에서 선택한 요소가 보이는지, 지정한 문구가 있는지 확인합니다.
            </p>
            {previewChecks.map((check, i) => (
              <div key={i} className="bld-assert">
                <input
                  aria-label={'화면 검사 ' + (i + 1) + ' CSS 선택자'}
                  disabled={busy}
                  spellCheck={false}
                  value={check.selector}
                  placeholder="CSS 선택자 · h1"
                  maxLength={500}
                  onChange={(e) =>
                    setPreviewChecks((rows) =>
                      rows.map((item, n) => (i === n ? { ...item, selector: e.target.value } : item)),
                    )
                  }
                />
                <input
                  aria-label={'화면 검사 ' + (i + 1) + ' 포함할 문구'}
                  disabled={busy}
                  value={check.text ?? ''}
                  placeholder="문구 (선택)"
                  maxLength={200}
                  onChange={(e) =>
                    setPreviewChecks((rows) =>
                      rows.map((item, n) => (i === n ? { ...item, text: e.target.value } : item)),
                    )
                  }
                />
                <button
                  type="button"
                  disabled={busy}
                  className="bld-icon"
                  aria-label={'화면 검사 ' + (i + 1) + ' 삭제'}
                  onClick={() => setPreviewChecks((rows) => rows.filter((_, n) => i !== n))}
                >
                  <Trash2 />
                </button>
              </div>
            ))}
            <div>
              <button
                type="button"
                className="bld-link"
                disabled={busy || previewChecks.length >= 24}
                onClick={() => setPreviewChecks((rows) => [...rows, { selector: '' }])}
              >
                <Plus />
                검사 추가
              </button>
            </div>
          </div>
        </details>
        {location === 'cloud' && (
          <label className="bld-consent">
            <input
              type="checkbox"
              disabled={busy}
              checked={cloudConsent}
              onChange={(e) => confirmCloud(e.target.checked)}
            />
            <span>
              후보 파일{source ? '과 원본의 빌드 대상 전체를' : '을'} 클라우드에 보내고 자원을 사용합니다.
              {source && ' 모델에 제공하는 파일 선택과 별개입니다.'}
            </span>
          </label>
        )}
        {error && (
          <p className="bld-alert" role="alert">
            {error}
          </p>
        )}
        <div className="bld-actions">
          <button className="bld-btn" type="button" disabled={busy} onClick={close}>
            취소
          </button>
          <button
            className="bld-btn bld-primary"
            type="button"
            onClick={() => void submit()}
            disabled={busy || unavailable || (location === 'cloud' && !cloudConsent)}
          >
            {busy ? <LoaderCircle className="bld-turn" /> : <Play />}실행하기
          </button>
        </div>
      </div>
    </Modal>
  )
}
