import { useLeaveWarning } from '../common.tsx'
import { useEffect, useMemo, useState } from 'react'
import {
  Code2,
  Download,
  FolderOpen,
  GitCompare,
  LoaderCircle,
  Monitor,
  Play,
  Save,
  Terminal,
} from 'lucide-react'
import { createTwoFilesPatch } from 'diff'
import { byId, contentOf, runFor } from '@idk/engine'
import { isActive, type Artifact, type Job, type Payload } from '@idk/contracts'
import type { BuildProps } from '../buildProps.ts'
import { classNames, failText, Modal } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import { messages, sameFiles, sameSource, sourceOf } from './shared.ts'
import EditorFiles from './EditorFiles.tsx'
import DraftPreview from './DraftPreview.tsx'
import RunDialog from './RunDialog.tsx'
import DiffPane from './DiffPane.tsx'
import { ApplyDialog, Results } from './Results.tsx'
import Publication from './Publication.tsx'
import SourcePicker from './SourcePicker.tsx'

const panels = [
  ['code', '코드', Code2],
  ['results', '실행 결과', Terminal],
  ['diff', '변경 사항', GitCompare],
  ['preview', '미리보기', Monitor],
] as const
type Pane = (typeof panels)[number][0]
type Dialog = 'run' | 'source' | 'apply'
// Help users return to unsaved code while switching panels. Drafts expire with
// their in-memory artifact and never enter shared or persistent browser storage.
const drafts = new WeakMap<Artifact, Artifact['files']>()

function localDiff(before: Artifact['files'], after: Artifact['files']) {
  let summary = ''
  const deadline = performance.now() + 900
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const left = before[path],
      right = after[path]
    if (left === right) continue
    if (
      (left?.length ?? 0) + (right?.length ?? 0) > 400000 ||
      summary.length > 400000 ||
      performance.now() > deadline
    )
      return summary + '\n[파일이 커서 빠른 비교에 일부 변경을 표시하지 않았습니다.]\n'
    const patch = createTwoFilesPatch(
      left === undefined ? '/dev/null' : 'a/' + path,
      right === undefined ? '/dev/null' : 'b/' + path,
      left ?? '',
      right ?? '',
      undefined,
      undefined,
      { context: 3, timeout: 140, maxEditLength: 4000 },
    )
    summary += patch ?? '[빠른 비교 생략 · ' + path + ']\n'
  }
  return summary
}

function BuildSession(props: BuildProps) {
  const { state, candidate, artifact, jobs, submit, patch, openLogin, signedIn, onToast, onRepair } = props
  const [pane, tab] = useState<Pane>('code')
  const [live, setLive] = useState(false)
  const [dialog, show] = useState<Dialog>()
  const [files, setFiles] = useState(() => drafts.get(artifact) ?? artifact.files)
  const [path, setPath] = useState(() =>
    Object.hasOwn(files, 'index.html') ? 'index.html' : (Object.keys(files)[0] ?? ''),
  )
  const [saving, setSaving] = useState(false)
  const [sent, setSent] = useState<Job>()
  const [applySent, setApplySent] = useState<Job>()
  const [downloading, setDownloading] = useState(false)
  const requested = sent && jobs.find((j) => j.id === sent.id)
  const job = requested ?? sent ?? runFor(jobs, candidate.buildTicket)
  const app =
    (applySent && jobs.find((j) => j.id === applySent.id)) ??
    applySent ??
    runFor(jobs, candidate.appliedTicket)
  const output = job?.result?.build
  const applyJob = app?.payload.buildId === output?.buildId ? app : undefined
  const running = !!(job && isActive(job))
  const changing = !!(applyJob && isActive(applyJob))
  const source = state.settings.source
  const alreadyApplied = !!applyJob?.result?.applied
  const dirty = !sameFiles(files, artifact.files)
  const validRun =
    !!output &&
    !!job &&
    !dirty &&
    sameSource(source, sourceOf(job)) &&
    output.location === state.settings.location &&
    (!source || state.sourceContext?.digest === output.sourceDigest) &&
    job.payload.via === state.settings.via &&
    (!job.payload.files || sameFiles(artifact.files, job.payload.files as Artifact['files']))
  const canApply =
    validRun && job?.status === 'succeeded' && output?.canApply && !alreadyApplied && !changing && !running
  const original = state.rounds.find((round) => round.candidates.some((c) => c.id === candidate.id))
  const parent = byId(state, original?.parents[0])
  const baseline = parent && contentOf(parent, jobs)
  const diff = useMemo(() => {
    if (pane !== 'diff') return ''
    if (dirty) return localDiff(artifact.files, files)
    if (output) return output.diff
    return localDiff(baseline?.files ?? {}, artifact.files)
  }, [pane, dirty, artifact.files, files, baseline?.files, output])
  useEffect(() => {
    if (sent && requested && candidate.buildTicket === sent.payload.ticket) setSent(undefined)
    if (
      applySent &&
      candidate.appliedTicket === applySent.payload.ticket &&
      jobs.some((j) => j.id === applySent.id)
    )
      setApplySent(undefined)
  }, [sent, requested, applySent, candidate.buildTicket, candidate.appliedTicket, jobs])
  useLeaveWarning(dirty)

  function edit(next: Artifact['files']) {
    setFiles(next)
    if (sameFiles(artifact.files, next)) drafts.delete(artifact)
    else drafts.set(artifact, next)
  }

  function openRun() {
    if (dirty) {
      onToast('먼저 새 버전으로 저장해 주세요.')
      return
    }
    if (!signedIn) return openLogin()
    if (running || changing || saving) return
    show('run')
  }
  async function save() {
    if (!dirty || saving) return
    if (Object.keys(files).length > 180 || Object.values(files).some((value) => value.length > 1_500_000)) {
      onToast('파일 수 또는 파일별 길이 제한을 초과했습니다.')
      return
    }
    setSaving(true)
    try {
      await props.onSave({ ...artifact, files })
      drafts.delete(artifact)
      onToast(
        signedIn
          ? '수정한 파일을 새 버전으로 저장했습니다.'
          : '이 탭에 새 버전을 만들었습니다. 나가기 전에 내보내거나 내 공간에 저장하세요.',
      )
    } catch (e) {
      onToast(failText(e))
    } finally {
      setSaving(false)
    }
  }
  function close() {
    show(undefined)
  }
  async function run(payload: Payload) {
    if (running || changing || saving) throw new Error('진행 중인 작업이 끝나면 다시 시도하세요.')
    if (payload.kind === 'build') {
      if (dirty) throw new Error('파일 내용이 변경됐습니다. 새 버전으로 저장한 후 실행하세요.')
      if (payload.location !== state.settings.location || payload.via !== state.settings.via) {
        await patch({ settings: { ...state.settings, location: payload.location, via: payload.via } })
      }
      setSent(await submit(payload))
      setApplySent(undefined)
      tab('results')
    } else if (payload.kind === 'apply') {
      if (!canApply || output?.buildId !== payload.buildId)
        throw new Error('실행 결과가 변경됐습니다. 다시 검토해 주세요.')
      setApplySent(await submit(payload))
      tab('diff')
    }
    close()
  }
  async function download() {
    if (!job || !output || downloading) return
    setDownloading(true)
    try {
      const res = await fetch('/api/runs/' + encodeURIComponent(job.id) + '/archive', {
        credentials: 'same-origin',
        headers: { 'x-idk-request': '1' },
      })
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/zip'))
        throw new Error('압축 파일을 불러올 수 없습니다. 실행기 연결을 확인하세요.')
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = 'idk-' + output.buildId.slice(0, 8) + '.zip'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 30_000)
    } catch (e) {
      onToast(failText(e))
    } finally {
      setDownloading(false)
    }
  }

  const dotTone =
    output?.error || job?.error || job?.status === 'failed'
      ? 'bg-error'
      : job?.status === 'unknown'
        ? 'bg-caution'
        : job?.status === 'succeeded'
          ? 'bg-good'
          : 'bg-muted'

  return (
    <section
      className="@container flex flex-1 flex-col w-full h-full min-h-0 min-w-0 overflow-hidden bg-surface text-[13px] leading-relaxed text-ink"
      aria-label="후보 개발"
    >
      <header className="flex items-center justify-between gap-2.5 min-w-0 px-4.5 pt-3 pb-1.5 @max-[500px]:px-2.5 @max-[500px]:pt-2 @max-[500px]:pb-1 @max-[500px]:gap-1.5">
        <button
          type="button"
          className="inline-flex items-center justify-start gap-1.5 min-w-0 shrink rounded-sm px-2 py-1.5 -ml-2 min-h-8 text-[13px] font-semibold text-ink hover:bg-surface-hover transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          title={source?.ref ?? '프로젝트 연결'}
          onClick={() =>
            dirty
              ? onToast('먼저 수정본을 새 버전으로 저장해 주세요.')
              : signedIn
                ? show('source')
                : openLogin()
          }
          disabled={running || changing}
        >
          <FolderOpen size={16} className="text-muted shrink-0" />
          <span className="truncate">{source?.ref ?? '프로젝트 연결'}</span>
        </button>
        <div className="flex items-center justify-end shrink-0 flex-wrap gap-1.5 @max-[500px]:gap-1">
          {pane === 'code' && Object.hasOwn(files, 'index.html') && (
            <button
              className={ui.iconBtnSm}
              type="button"
              title="실시간 미리보기"
              aria-label="실시간 미리보기"
              aria-pressed={live}
              onClick={() => setLive(!live)}
            >
              <Monitor size={16} />
            </button>
          )}
          {output && (
            <button
              className={ui.iconBtnSm}
              type="button"
              title="실행한 소스 ZIP 다운로드"
              aria-label="실행한 소스 ZIP 다운로드"
              disabled={downloading}
              onClick={() => void download()}
            >
              {downloading ? <LoaderCircle size={16} className="spin" /> : <Download size={16} />}
            </button>
          )}
          {dirty ? (
            <button
              className={btn('primary', 'sm', 'primary min-h-9 @max-[500px]:px-2.5')}
              type="button"
              onClick={() => void save()}
              disabled={saving || changing || running}
            >
              <Save size={15} />새 버전 저장
            </button>
          ) : (
            <button
              className={btn('primary', 'sm', 'primary min-h-9 @max-[500px]:px-2.5')}
              type="button"
              disabled={running || changing || saving || (!source && !Object.keys(files).length)}
              onClick={openRun}
            >
              {running ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />}
              {running ? '실행 중' : '빌드 · 테스트'}
            </button>
          )}
        </div>
      </header>
      <nav
        className="flex items-center gap-5 px-4.5 overflow-x-auto border-b border-line shrink-0 [scrollbar-width:thin] @max-[500px]:gap-0 @max-[500px]:justify-between @max-[500px]:px-2.5"
        aria-label="개발 작업 보기"
      >
        {panels.map(([id, name, Icon]) => (
          <button
            key={id}
            type="button"
            className="relative inline-flex items-center justify-center shrink-0 gap-1.5 min-h-[42px] py-2 text-[13px] font-medium whitespace-nowrap text-muted border-0 rounded-none bg-transparent transition-colors hover:text-ink aria-pressed:text-link aria-pressed:font-semibold aria-pressed:shadow-[inset_0_-2px_0_var(--idk-accent)] disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-offset-[-2px] @max-[500px]:text-xs @max-[500px]:gap-1"
            onClick={() => tab(id)}
            aria-pressed={id === pane}
            disabled={id === 'preview' && !output?.preview}
          >
            <Icon size={15} className="shrink-0 @max-[500px]:hidden" />
            {name}
            {id === 'results' && job && (
              <i aria-hidden="true" className={classNames('w-1.5 h-1.5 rounded-full -ml-0.5', dotTone)} />
            )}
          </button>
        ))}
      </nav>
      {output && !validRun && pane !== 'code' && (
        <div className="px-4.5 py-2.5 text-xs leading-normal text-caution bg-caution-bg border-b border-caution/20">
          입력이나 실행 위치가 변경됐습니다. 이전 결과는 원본에 적용할 수 없습니다.
        </div>
      )}
      {pane === 'code' && (
        <div className="flex flex-1 min-w-0 min-h-0 @max-[820px]:flex-col">
          <EditorFiles
            files={files}
            identity={candidate.id}
            saved={artifact.files}
            setFiles={edit}
            file={path}
            setFile={setPath}
          />
          {live && Object.hasOwn(files, 'index.html') && (
            <DraftPreview preview={props.preview} files={files} />
          )}
        </div>
      )}
      {pane === 'results' && (
        <Results
          job={job}
          openRun={openRun}
          repair={onRepair}
          onError={onToast}
          publication={
            job && (
              <Publication key={job.id} context={props} job={job} valid={validRun && !changing && !running} />
            )
          }
          viewPreview={() => tab('preview')}
          viewDiff={() => tab('diff')}
        />
      )}
      {pane === 'diff' && (
        <>
          <DiffPane
            text={diff}
            title={
              dirty
                ? '저장 전 변경'
                : output
                  ? '실행한 코드 · ' + output.changedPaths.length + '개 파일'
                  : baseline
                    ? '이전 후보와 비교'
                    : '후보 파일'
            }
          />
          {output && (
            <footer className="flex items-center justify-between gap-2.5 min-w-0 px-4.5 py-2.5 @max-[500px]:px-2.5 text-xs text-muted border-t border-line bg-surface">
              <span role="status" className="min-w-0 [overflow-wrap:anywhere]">
                {alreadyApplied
                  ? '원본에 반영한 파일 ' + applyJob!.result!.applied!.applied.length + '개'
                  : changing
                    ? '적용 상태 확인 중…'
                    : (applyJob?.error ??
                      (applyJob && applyJob.status !== 'succeeded'
                        ? messages[applyJob.status]
                        : !output.changedPaths.length
                          ? '원본과 일치합니다.'
                          : sourceOf(job)?.kind !== 'local'
                            ? '로컬 프로젝트를 연결하면 직접 반영할 수 있습니다.'
                            : canApply
                              ? '변경을 검토한 후 반영할 파일을 선택하세요.'
                              : '결과와 원본 상태를 다시 확인하세요.'))}
              </span>
              {!alreadyApplied && sourceOf(job)?.kind === 'local' && (
                <button
                  type="button"
                  className={btn('primary', 'sm', 'primary shrink-0')}
                  disabled={!canApply}
                  onClick={() => show('apply')}
                >
                  원본에 반영
                </button>
              )}
            </footer>
          )}
        </>
      )}
      {pane === 'preview' &&
        (output?.preview ? (
          <div className="flex flex-col flex-1 min-h-0 min-w-0">
            {output.previewTruncated && (
              <p className={ui.noticeError + ' m-3 mb-0'}>일부 리소스를 표시하지 못했습니다.</p>
            )}
            {props.preview(output.preview)}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted">
            미리볼 결과물이 없습니다.
          </div>
        ))}
      {dialog === 'source' && (
        <Modal title="프로젝트 연결" close={close}>
          <SourcePicker {...props} onDone={close} />
        </Modal>
      )}
      {dialog === 'run' && <RunDialog context={props} previous={job} close={close} onRun={run} />}
      {dialog === 'apply' && output && job && (
        <ApplyDialog context={props} close={close} job={job} build={output} onRequest={run} />
      )}
    </section>
  )
}

export default function BuildView(props: BuildProps) {
  return <BuildSession key={props.candidate.id} {...props} />
}
