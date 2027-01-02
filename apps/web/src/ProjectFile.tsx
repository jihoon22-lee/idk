import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  FileArchive,
  FileDown,
  FileJson,
  FileText,
  ArrowDownToLine,
  FolderOpen,
  Layers,
  Package,
  ShieldCheck,
} from 'lucide-react'
import type { Artifact, Job, Project } from '@idk/contracts'
import { isActive } from '@idk/contracts'
import { runFor } from '@idk/engine'
import {
  exportRounds,
  fileLimit,
  mergePortableRounds,
  readProjectBundle,
  writeProjectBundle,
  type FileScope,
  type PortableBundle,
} from '@idk/engine/portable'
import { actions } from '@idk/contracts/lite'
import { api, jobs as fullHistory } from './api.ts'
import { Modal, classNames, failText, saveFile } from './common.tsx'
import { useApp } from './state.tsx'

const ReportModal = lazy(() => import('./export/ReportModal.tsx'))

type BundleFormat = 'json' | 'zip'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function gatherBundle(
  project: Project,
  jobs: Job[],
  scope: FileScope,
  format: BundleFormat,
  includeEvidence: boolean,
  signal: AbortSignal,
): Promise<PortableBundle> {
  const results = new Map<string, Artifact>()
  const rounds = exportRounds(project.state, scope)
  const tickets = new Set(
    rounds.flatMap((r) => r.candidates.flatMap((c) => (!c.content && c.ticket ? [c.ticket] : []))),
  )
  let total = 0
  for (const ticket of tickets) {
    const run = runFor(jobs, ticket)
    if (!run || run.projectId !== project.id)
      throw new Error('가져오지 못한 실행이 있습니다. 새로고침 후 다시 시도하세요.')
    if (isActive(run)) throw new Error('생성 중인 결과가 있습니다. 완료 후 다시 내보내세요.')
    if (run.status !== 'succeeded') continue
    let content = run.result?.artifact
    if (!content) {
      const value = await api<{ projectId: string; ticket: string; artifact: Artifact }>(
        'runs/' + encodeURIComponent(run.id) + '/artifact',
        'GET',
        undefined,
        signal,
      )
      if (value.projectId !== project.id || value.ticket !== ticket || !value.artifact)
        throw new Error('결과의 출처가 일치하지 않습니다.')
      content = value.artifact
    }
    total += new Blob([JSON.stringify(content)]).size
    if (total > fileLimit)
      throw new Error('내보낼 결과가 6MB를 넘습니다. 현재 탐색을 선택하거나 후보별로 내보내세요.')
    results.set(ticket, content)
  }
  const compressed = format === 'zip'
  return writeProjectBundle(project, scope, results, {
    compressed,
    version: compressed || includeEvidence ? 2 : 1,
    includeEvidence,
    jobs,
  })
}

const scopeBtnCls =
  'flex flex-1 items-center justify-center gap-1.5 rounded-md border border-edge bg-panel px-2 py-3 text-sm font-semibold text-ink transition-colors hover:border-edge-strong hover:bg-surface-hover aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-link max-[440px]:text-[13px] max-[440px]:[&>svg]:hidden'

export function ExportProject() {
  const app = useApp()
  const project = app.project!
  const [scope, change] = useState<FileScope>('all')
  const [format, setFormat] = useState<BundleFormat>('json')
  const [includeEvidence, setIncludeEvidence] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const controller = useRef<AbortController | undefined>(undefined)
  const close = () => app.show(undefined)
  useEffect(() => () => controller.current?.abort(), [])
  const rounds = project.state.rounds

  const zipPreview = useMemo(() => {
    if (format !== 'zip' || !rounds.length) return null
    try {
      const targetRounds = exportRounds(project.state, scope)
      const localResults = new Map<string, Artifact>()
      let hasDeferred = false
      for (const r of targetRounds) {
        for (const c of r.candidates) {
          if (c.content || !c.ticket) continue
          const run = runFor(app.jobs, c.ticket)
          if (run?.result?.artifact) localResults.set(c.ticket, run.result.artifact)
          else if (run?.deferred || (run && isActive(run))) hasDeferred = true
        }
      }
      const bundle = writeProjectBundle(project, scope, localResults, {
        compressed: true,
        version: 2,
        includeEvidence,
        jobs: app.jobs,
      })
      const ratio =
        bundle.stats.rawBytes > 0
          ? Math.max(0, Math.round((1 - bundle.stats.finalBytes / bundle.stats.rawBytes) * 100))
          : 0
      return { stats: bundle.stats, ratio, hasDeferred }
    } catch {
      return null
    }
  }, [format, rounds.length, project, scope, includeEvidence, app.jobs])

  async function download(raw = false) {
    if (busy) return
    const ctrl = new AbortController()
    controller.current = ctrl
    wait(true)
    warn('')
    try {
      if (raw) {
        const runs = project.id.startsWith('guest/') ? [] : await fullHistory(project.id, 'all', ctrl.signal)
        const text = JSON.stringify({ project, runs }, null, 2)
        if (ctrl.signal.aborted || app.current.current?.id !== project.id) return
        saveFile(project.title + '.archive.json', text, 'application/json')
        close()
        app.notify('실행 기록을 포함한 보관용 JSON을 만들었습니다.')
        return
      }
      const bundle = await gatherBundle(project, app.jobs, scope, format, includeEvidence, ctrl.signal)
      if (ctrl.signal.aborted || app.current.current?.id !== project.id) return
      saveFile(bundle.filename, bundle.bytes, bundle.mime)
      close()
      app.notify(
        format === 'zip'
          ? `압축 번들(${formatBytes(bundle.stats.finalBytes)})을 저장했습니다. 홈의 idk 파일 열기에서 이어서 작업할 수 있어요.`
          : '홈의 idk 파일 열기에서 이어서 작업할 수 있어요.',
      )
    } catch (e) {
      if (!ctrl.signal.aborted) warn(failText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="프로젝트 내보내기"
      description="선택한 범위의 문서, 시안, 코드, 선택과 메모를 하나의 idk 파일로 만듭니다."
      close={close}
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2.5 rounded-md border border-line bg-soft p-3.5">
          {format === 'zip' ? (
            <Package size={20} className="shrink-0 text-accent" />
          ) : (
            <FileJson size={20} className="shrink-0 text-accent" />
          )}
          <strong className="min-w-0 truncate text-[15px] font-semibold text-ink">
            {project.title}
            {format === 'zip' ? '.idk.zip' : '.idk.json'}
          </strong>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            className={scopeBtnCls}
            aria-pressed={scope === 'all'}
            disabled={busy}
            onClick={() => {
              change('all')
              warn('')
            }}
          >
            <Layers size={16} />
            전체 탐색<span className="font-normal opacity-80">{rounds.length}개</span>
          </button>
          <button
            type="button"
            className={scopeBtnCls}
            aria-pressed={scope === 'current'}
            disabled={busy || rounds.length < 2}
            onClick={() => {
              change('current')
              warn('')
            }}
          >
            <FileText size={16} />
            현재 탐색만
          </button>
        </div>
        <div className="flex flex-col gap-2" role="radiogroup" aria-label="저장 형식">
          <span className="text-xs font-semibold text-ink">저장 형식</span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              role="radio"
              aria-checked={format === 'json'}
              disabled={busy}
              className={classNames(
                'flex flex-col items-start gap-0.5 rounded-md border px-3 py-2.5 text-left transition-colors',
                format === 'json'
                  ? 'border-accent bg-accent-soft text-link'
                  : 'border-edge bg-panel text-ink hover:border-edge-strong hover:bg-surface-hover',
              )}
              onClick={() => {
                setFormat('json')
                warn('')
              }}
            >
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                <FileJson size={14} />
                일반 JSON (.idk.json)
              </span>
              <span className="text-[11px] leading-snug text-muted">텍스트로 열람 가능한 기본 호환 형식</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={format === 'zip'}
              disabled={busy}
              className={classNames(
                'flex flex-col items-start gap-0.5 rounded-md border px-3 py-2.5 text-left transition-colors',
                format === 'zip'
                  ? 'border-accent bg-accent-soft text-link'
                  : 'border-edge bg-panel text-ink hover:border-edge-strong hover:bg-surface-hover',
              )}
              onClick={() => {
                setFormat('zip')
                warn('')
              }}
            >
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                <Package size={14} />
                압축 번들 (.idk.zip · v2, 자산 중복 제거)
              </span>
              <span className="text-[11px] leading-snug text-muted">이미지 자산 중복 제거 및 ZIP 압축</span>
            </button>
          </div>
          {format === 'zip' && zipPreview && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-soft px-3 py-2 text-xs text-body"
              role="status"
            >
              <span className="tabular-nums">
                {formatBytes(zipPreview.stats.rawBytes)} →{' '}
                <strong className="font-semibold text-ink">{formatBytes(zipPreview.stats.finalBytes)}</strong>{' '}
                <span className="rounded-xs bg-good-bg px-1.5 py-0.5 font-semibold text-good">
                  {zipPreview.ratio}% 절감
                </span>
              </span>
              <span className="text-muted">
                중복 제거 자산 {zipPreview.stats.dedupedAssets}개
                {zipPreview.hasDeferred ? ' (일부 결과는 저장 시 포함)' : ''}
              </span>
            </div>
          )}
        </div>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line bg-soft/70 px-3 py-2.5 text-[13px] leading-relaxed text-ink">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-accent"
            checked={includeEvidence}
            disabled={busy}
            onChange={(e) => {
              setIncludeEvidence(e.target.checked)
              warn('')
            }}
          />
          <span className="min-w-0 flex-1">
            <span className="inline-flex items-center gap-1 font-semibold">
              <ShieldCheck size={14} className="text-accent" />
              비비밀 증빙 포함 (결정 타임라인 · 검사 요약)
            </span>
            <small className="mt-0.5 block text-xs font-normal text-muted">
              토큰·이메일·로컬 경로를 제거한 결정 타임라인과 빌드 검사 결과 요약만 v2 포맷으로 함께
              저장합니다.
            </small>
          </span>
        </label>
        <p className="text-[13px] leading-relaxed break-words text-muted [word-break:keep-all]">
          실행 설정, 원본 연결, 대화, 첨부, 실행 이력과 개인 선호 설정은 제외합니다. 결과와 고정한 내용에
          민감한 정보가 있는지 확인하세요.
        </p>
        <button
          type="button"
          className="primary"
          disabled={busy || !rounds.length}
          onClick={() => void download()}
        >
          <FileDown size={16} />
          {busy ? '파일 준비 중…' : 'idk 파일 저장'}
        </button>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <details className="group border-t border-line pt-3.5">
          <summary className="flex list-none items-center gap-2 text-[13px] font-medium text-muted after:ml-auto after:content-['+'] group-open:after:content-['−'] [&::-webkit-details-marker]:hidden">
            <FileArchive size={15} />
            실행 기록도 필요하다면
          </summary>
          <p className="my-2.5 text-[13px] leading-relaxed text-muted [word-break:keep-all]">
            원래 요청, 실행 로그, 원본 경로 등 작업 기록 전체를 보관할 수 있습니다. 이 JSON은 다시 여는 용도로
            사용할 수 없습니다.
          </p>
          <button
            type="button"
            className="secondary small"
            disabled={busy}
            onClick={() => void download(true)}
          >
            <ArrowDownToLine size={15} />
            기록 포함 JSON 저장
          </button>
        </details>
        <div className="border-t border-line pt-3">
          <button
            type="button"
            className="secondary small w-full"
            disabled={busy || !rounds.length}
            onClick={() => setReportOpen(true)}
          >
            <ShieldCheck size={15} />
            PR 리포트 · 블라인드 투표 · Lens 레시피
          </button>
        </div>
      </div>
      {reportOpen && (
        <Suspense fallback={null}>
          <ReportModal
            title={project.title}
            state={project.state}
            jobs={app.jobs}
            close={() => setReportOpen(false)}
          />
        </Suspense>
      )}
    </Modal>
  )
}

export function ImportProject() {
  const app = useApp()
  const [data, load] = useState<ReturnType<typeof readProjectBundle>>()
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  async function read(f: File) {
    if (busy) return
    wait(true)
    warn('')
    load(undefined)
    try {
      if (f.size > fileLimit) throw new Error('6MB 미만의 idk 파일을 선택하세요.')
      load(readProjectBundle(new Uint8Array(await f.arrayBuffer())))
    } catch (e) {
      warn(e instanceof TypeError ? '읽을 수 없는 파일입니다.' : failText(e))
    } finally {
      wait(false)
    }
  }
  function open() {
    if (!data) return
    try {
      app.openLocal(data.title, data.state)
    } catch (e) {
      warn(failText(e))
    }
  }
  async function mergeIntoCurrent() {
    if (!data || !app.project || busy) return
    wait(true)
    warn('')
    try {
      let summary = { addedRounds: 0, addedCandidates: 0 }
      await app.update((base) => {
        const merged = mergePortableRounds(base, data.state)
        summary = { addedRounds: merged.addedRounds, addedCandidates: merged.addedCandidates }
        return merged.state
      })
      app.show(undefined)
      app.notify(
        `탐색 ${summary.addedRounds}개(후보 ${summary.addedCandidates}개)를 현재 프로젝트에 새 분기로 합류했습니다.`,
      )
    } catch (e) {
      warn(failText(e))
    } finally {
      wait(false)
    }
  }
  const rounds = data?.state.rounds ?? []
  const candidates = rounds.flatMap((r) => r.candidates).filter((c) => c.content)
  const evidence = data?.evidence
  const totalEvidenceChecks = evidence
    ? evidence.checksSummary.reduce((sum, item) => sum + item.checks.length, 0)
    : 0
  const totalEvidenceDecisions = evidence
    ? evidence.timeline.reduce((sum, item) => sum + item.decisions.length, 0)
    : 0
  return (
    <Modal
      title="idk 파일 열기"
      description="이 탭에 새 임시 사본으로 열거나 현재 프로젝트에 회차를 합류할 수 있습니다."
      close={() => app.show(undefined)}
    >
      <div className="flex flex-col gap-4">
        <button
          type="button"
          className="flex flex-col items-center justify-center gap-2 rounded-md border-[1.5px] border-dashed border-accent-edge bg-accent-soft p-5 text-sm font-semibold text-ink transition-colors hover:border-accent hover:text-link"
          disabled={busy}
          onClick={() => file.current?.click()}
        >
          <FolderOpen size={23} className="text-accent" />
          <strong>{busy ? '파일 확인 중…' : data ? '다른 파일 선택' : '내 기기에서 선택'}</strong>
          <span className="text-[13px] font-normal text-muted">.idk.json · .idk.zip · 6MB 미만</span>
        </button>
        <input
          type="file"
          hidden
          ref={file}
          aria-label="idk 프로젝트 파일"
          accept=".idk.zip,.zip,.idk.json,.json,application/json,application/zip"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void read(f)
            e.target.value = ''
          }}
        />
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {data && (
          <>
            <div className="flex items-center gap-2.5 rounded-md border border-line bg-soft p-3.5">
              <FileJson size={20} className="text-accent" />
              <div className="min-w-0">
                <strong className="block text-[15px] font-semibold break-words text-ink">{data.title}</strong>
                <p className="text-[13px] text-muted">
                  탐색 {rounds.length}개 · 결과 {candidates.length}개 · 고정 {data.state.pins.length}개
                </p>
              </div>
            </div>
            {evidence && (evidence.timeline.length > 0 || evidence.checksSummary.length > 0) && (
              <details className="rounded-md border border-caution/35 bg-caution-bg/40 p-3 text-xs">
                <summary className="flex cursor-pointer items-center justify-between gap-2 font-semibold text-ink">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck size={14} className="text-caution shrink-0" />
                    이전 환경 참고 기록 (미검증 · 실행 권한 없음)
                  </span>
                  <span className="font-normal text-muted tabular-nums">
                    결정 {totalEvidenceDecisions} · 검사 {totalEvidenceChecks}
                  </span>
                </summary>
                <div className="mt-2.5 space-y-2 border-t border-line pt-2 text-body">
                  <p className="m-0 text-[11px] text-muted">
                    내보낸 환경의 참고 요약입니다. 현재 환경에서 다시 실행·검증하기 전에는 원본 반영이나 게시
                    근거로 사용할 수 없습니다.
                  </p>
                  {evidence.timeline.length > 0 && (
                    <ul className="m-0 max-h-32 list-none space-y-1 overflow-auto p-0">
                      {evidence.timeline.slice(0, 12).map((t, idx) => (
                        <li
                          key={idx}
                          className="flex flex-wrap items-baseline justify-between gap-1 rounded-xs bg-panel/80 px-2 py-1"
                        >
                          <span className="font-semibold text-ink">
                            {t.round}차 · {actions[t.action]}
                          </span>
                          <span className="text-[11px] text-muted">
                            {new Date(t.at).toLocaleDateString('ko-KR')}
                            {t.decisions.length ? ` · 결정 ${t.decisions.length}개` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {evidence.checksSummary.length > 0 && (
                    <div className="space-y-1">
                      {evidence.checksSummary.slice(0, 8).map((item, idx) => (
                        <div
                          key={idx}
                          className="flex flex-wrap items-center justify-between gap-1 rounded-xs border border-line bg-panel px-2 py-1"
                        >
                          <span className="font-medium text-ink">
                            후보 {idx + 1} · 통과 {item.passed} / 실패 {item.failed}
                          </span>
                          <span className="text-[11px] text-muted">
                            {item.checks
                              .slice(0, 4)
                              .map((c) => `${c.name}:${c.status}`)
                              .join(', ')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            )}
            <p className="text-[13px] leading-relaxed break-words text-muted [word-break:keep-all]">
              저장한 결정과 메모를 함께 엽니다. 파일 속 실행 이력이나 원본 연결은 사용하지 않습니다.
              {candidates.some((c) => c.content?.files['index.html']) &&
                ' HTML 화면은 격리된 미리보기에서 실행됩니다. 신뢰하는 시안인지 확인하세요.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="primary flex-1" disabled={busy} onClick={open}>
                이 탭에서 열기
                <ArrowRight size={16} />
              </button>
              {app.project && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void mergeIntoCurrent()}
                >
                  <Layers size={15} />
                  현재 프로젝트에 회차 합류
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
