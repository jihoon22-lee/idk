import { useMemo, useState } from 'react'
import { Cloud, Laptop, Play, LoaderCircle, SlidersHorizontal, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { baseJob, uid } from '@idk/engine'
import type { BuildPayload, CaptureState, Job, Location, Via } from '@idk/contracts'
import { buildBrowserChecks, type BuildProps } from '../buildProps.ts'
import { failText, Modal } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import { channel, checkedPath, commandText, runCommands, sameSource, sizeLabel, sizeOf } from './shared.ts'

type Props = {
  context: BuildProps
  previous?: Job
  deletedPaths?: string[]
  onRestoreDeleted?: (path: string) => void
  close: () => void
  onRun: (request: BuildPayload) => Promise<void>
}
export default function RunDialog({
  context,
  previous,
  deletedPaths,
  onRestoreDeleted,
  close,
  onRun,
}: Props) {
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
  const [deletions, setDeletions] = useState(() =>
    [...new Set([...(deletedPaths ?? []), ...(cached?.deletePaths ?? [])])]
      .filter((p) => !Object.hasOwn(artifact.files, p))
      .join('\n'),
  )
  const [cloudConsent, confirmCloud] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const target = channel(via, options)
  const moved = source?.kind === 'local' && via !== settings.via
  const unavailable = moved || !target?.[location] || (source?.kind === 'local' && !target?.local)
  const sourceDigest = source && sameSource(source, sourceContext?.source) ? sourceContext?.digest : undefined
  const fileCount = Object.keys(artifact.files).length
  const [previewChecks, setPreviewChecks] = useState(() =>
    buildBrowserChecks(artifact, state.pins, cached?.checks),
  )
  const [captureStates, setCaptureStates] = useState<CaptureState[]>(() => cached?.captureStates ?? [])

  function toggleCaptureState(st: CaptureState) {
    setCaptureStates((prev) => (prev.includes(st) ? prev.filter((x) => x !== st) : [...prev, st]))
  }

  const scheduledDeletes = useMemo(
    () => [
      ...new Set(
        deletions
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    ],
    [deletions],
  )

  function restoreDelete(targetPath: string) {
    setDeletions((prev) =>
      prev
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && line !== targetPath)
        .join('\n'),
    )
    onRestoreDeleted?.(targetPath)
  }

  async function submit() {
    if (busy || unavailable || (location === 'cloud' && !cloudConsent)) return
    setError('')
    setBusy(true)
    try {
      const commands = runCommands(build, test, dev, port)
      const deletePaths = scheduledDeletes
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
        captureStates: captureStates.length ? captureStates : undefined,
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
      <div className="flex flex-col gap-4 min-w-0 text-[13px] text-ink">
        <div className="flex flex-col gap-1 rounded-md border border-line bg-soft px-3.5 py-3 text-xs text-muted">
          <strong className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
            {source?.ref ?? '새 프로젝트'}
          </strong>
          <span>
            {sourceDigest ? '기준 ' + sourceDigest.slice(0, 10) + ' · ' : ''}후보 파일 {fileCount}개 ·{' '}
            {sizeLabel(sizeOf(artifact.files))}
          </span>
        </div>
        {scheduledDeletes.length > 0 && (
          <div className="flex flex-col gap-2 rounded-md border border-error/25 bg-error-bg/50 px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <strong className="inline-flex items-center gap-1.5 text-xs font-semibold text-error">
                <Trash2 size={14} />
                삭제 예정 파일 · {scheduledDeletes.length}개
              </strong>
              <span className="text-[11px] text-muted">실행 전 복원 가능</span>
            </div>
            <ul className="m-0 p-0 list-none flex flex-col gap-1 max-h-36 overflow-auto">
              {scheduledDeletes.map((p) => (
                <li
                  key={p}
                  className="flex items-center justify-between gap-2 rounded-xs bg-panel/80 border border-line px-2.5 py-1.5"
                >
                  <span className="min-w-0 flex-1 font-mono text-xs text-ink truncate" title={p}>
                    {p}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    className={btn('secondary', 'sm', 'min-h-7 px-2 text-xs shrink-0')}
                    title={p + ' 복원'}
                    onClick={() => restoreDelete(p)}
                  >
                    <RotateCcw size={12} />
                    복원
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-col gap-2 min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <strong className="text-sm font-semibold text-ink">실행 위치</strong>
            <select
              aria-label="실행기 선택"
              value={via}
              className={ui.select + ' min-h-8 text-[13px]'}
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
          <div className={ui.segTrack + ' w-full'} role="group" aria-label="빌드 환경">
            <button
              type="button"
              className={ui.segItem + ' flex-1 min-h-9'}
              disabled={busy || !target?.local}
              aria-pressed={location === 'local'}
              onClick={() => {
                setLocation('local')
                confirmCloud(false)
              }}
            >
              <Laptop size={15} />
              로컬
            </button>
            <button
              type="button"
              className={ui.segItem + ' flex-1 min-h-9'}
              disabled={busy || !target?.cloud}
              aria-pressed={location === 'cloud'}
              onClick={() => {
                setLocation('cloud')
                confirmCloud(false)
              }}
            >
              <Cloud size={15} />
              클라우드
            </button>
          </div>
          {moved ? (
            <p className={ui.noticeError}>
              로컬 프로젝트를 다른 실행기에서 사용하려면 프로젝트 연결에서 파일을 다시 확인하세요.
            </p>
          ) : unavailable ? (
            <p className={ui.noticeError}>
              <span>
                이 환경에 접근할 수 없습니다.{' '}
                <button
                  type="button"
                  className="bg-transparent border-0 p-0 text-inherit underline font-semibold"
                  onClick={openSettings}
                >
                  실행기 설정
                </button>
              </span>
            </p>
          ) : (
            <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
              {location === 'local'
                ? '실행기의 격리된 작업 사본을 사용합니다.'
                : '작업 전용 클라우드 환경을 만들고 실행 후 폐기합니다.'}{' '}
              원본 반영은 변경 사항 검토 후 별도로 진행합니다.
            </p>
          )}
          {via === 'runner' && !unavailable && (
            <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
              실행 로그, 변경 내역과 미리보기가 idk 서버로 돌아옵니다. 게시 대상을 설정했다면 대상 이름과
              Git에 보낼 파일 목록도 포함됩니다. 실제 게시에는 별도 승인이 필요합니다.
            </p>
          )}
        </div>
        <details className="rounded-md border border-line bg-panel px-3.5 py-2.5">
          <summary className="flex items-center gap-2 cursor-pointer font-semibold text-ink">
            <SlidersHorizontal size={15} className="text-muted shrink-0" />
            실행 명령과 포트
          </summary>
          <div className="mt-2.5 flex flex-col gap-2.5 min-w-0">
            <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
              각 명령을 비우면 프로젝트의 기본 스크립트를 찾습니다. 공백이 있는 인수는 따옴표로 감싸세요.
            </p>
            <label className="flex flex-col gap-1 font-medium min-w-0">
              빌드
              <input
                className={ui.input}
                autoComplete="off"
                spellCheck={false}
                value={build}
                placeholder="npm run build"
                onChange={(e) => setBuild(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 font-medium min-w-0">
              테스트
              <input
                className={ui.input}
                autoComplete="off"
                spellCheck={false}
                value={test}
                placeholder="npm test"
                onChange={(e) => setTest(e.target.value)}
              />
            </label>
            <div className="grid items-center grid-cols-[minmax(0,1fr)_88px] sm:grid-cols-[minmax(0,1fr)_110px] gap-3">
              <label className="flex flex-col gap-1 font-medium min-w-0">
                개발 서버
                <input
                  className={ui.input}
                  autoComplete="off"
                  spellCheck={false}
                  value={dev}
                  placeholder="node server.js"
                  onChange={(e) => setDev(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 font-medium min-w-0">
                포트
                <input
                  className={ui.input}
                  type="number"
                  min={1024}
                  max={65535}
                  value={port}
                  placeholder="4173"
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
            </div>
            <p className="m-0 text-xs text-muted break-keep">
              개발 서버는 지정한 포트에서 HTML을 읽은 후 종료합니다.
            </p>
            {source && (
              <label className="flex flex-col gap-1 font-medium min-w-0">
                작업 사본에서 삭제할 파일 경로
                <textarea
                  className={ui.input + ' resize-y'}
                  rows={2}
                  placeholder="한 줄에 한 경로"
                  value={deletions}
                  onChange={(e) => setDeletions(e.target.value)}
                />
              </label>
            )}
          </div>
        </details>
        <details className="rounded-md border border-line bg-panel px-3.5 py-2.5">
          <summary className="flex items-center gap-2 cursor-pointer font-semibold text-ink">
            화면 검사{previewChecks.length ? ' · ' + previewChecks.length + '건' : ''}
          </summary>
          <div className="mt-2.5 flex flex-col gap-2 min-w-0">
            <p className="m-0 text-xs text-muted break-keep">
              데스크톱과 모바일에서 선택한 요소가 보이는지, 지정한 문구가 있는지 확인합니다.
            </p>
            {previewChecks.map((check, i) => (
              <div key={i} className="grid items-center grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-1.5">
                <input
                  className={ui.input}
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
                  className={ui.input}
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
                  className={ui.iconBtnSm}
                  aria-label={'화면 검사 ' + (i + 1) + ' 삭제'}
                  onClick={() => setPreviewChecks((rows) => rows.filter((_, n) => i !== n))}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            <div>
              <button
                type="button"
                className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
                disabled={busy || previewChecks.length >= 24}
                onClick={() => setPreviewChecks((rows) => [...rows, { selector: '' }])}
              >
                <Plus size={15} />
                검사 추가
              </button>
            </div>
            <div className="mt-2 border-t border-line pt-2.5">
              <strong className="block text-xs font-semibold text-ink mb-1.5">
                상태별 브라우저 검증 캡처 (선택)
              </strong>
              <p className="m-0 mb-2 text-[11px] text-muted break-keep">
                선택한 상태를 미리보기에 전송해 오류·넘침을 확인하고 스크린샷을 함께 기록합니다.
              </p>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ['loading', '로딩 (loading)'],
                    ['empty', '빈 상태 (empty)'],
                    ['error', '오류 (error)'],
                    ['long', '긴 텍스트 (long)'],
                  ] as const
                ).map(([st, label]) => (
                  <label
                    key={st}
                    className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-soft px-2.5 py-1.5 text-xs font-medium text-ink cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-accent cursor-pointer"
                      disabled={busy}
                      checked={captureStates.includes(st)}
                      onChange={() => toggleCaptureState(st)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          </div>
        </details>
        {location === 'cloud' && (
          <label className="flex items-start gap-2.5 break-keep [overflow-wrap:anywhere] leading-relaxed cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 accent-accent cursor-pointer"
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
          <p className={ui.noticeError} role="alert">
            {error}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          <button className={btn('secondary', 'sm')} type="button" disabled={busy} onClick={close}>
            취소
          </button>
          <button
            className={btn('primary', 'sm')}
            type="button"
            onClick={() => void submit()}
            disabled={busy || unavailable || (location === 'cloud' && !cloudConsent)}
          >
            {busy ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />}실행하기
          </button>
        </div>
      </div>
    </Modal>
  )
}
