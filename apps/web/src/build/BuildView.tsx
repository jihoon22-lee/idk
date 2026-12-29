import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Code2,
  Download,
  FileCode2,
  FolderOpen,
  GitCompare,
  LoaderCircle,
  Monitor,
  PanelLeft,
  Play,
  Plus,
  RotateCcw,
  Save,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import { createTwoFilesPatch } from 'diff'
import { byId, contentOf, runFor } from '@idk/engine'
import { isActive, type Artifact, type Job, type Payload } from '@idk/contracts'
import type { BuildProps } from '../buildProps.ts'
import { classNames, failText, Modal, useLeaveWarning } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import { checkedPath, messages, sameFiles, sameSource, sizeLabel, sizeOf, sourceOf } from './shared.ts'
import EditorFiles, { type FileModalRequest } from './EditorFiles.tsx'
import DraftPreview from './DraftPreview.tsx'
import RunDialog from './RunDialog.tsx'
import DiffPane from './DiffPane.tsx'
import { ApplyDialog, Results } from './Results.tsx'
import Publication from './Publication.tsx'
import SourcePicker from './SourcePicker.tsx'

const MonacoPane = lazy(() => import('./MonacoPane.tsx'))

class EditorGuard extends Component<
  { children: ReactNode; fallback: ReactNode; resetKey?: string },
  { hasError: boolean }
> {
  state = { hasError: false }
  static getDerivedStateFromError() {
    return { hasError: true }
  }
  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false })
    }
  }
  render() {
    return this.state.hasError ? this.props.fallback : this.props.children
  }
}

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
// Carry source-repo file deletions across candidate revision saves so RunDialog
// can review or restore them before launching a build (bounded LRU to prevent unbounded growth).
const MAX_PENDING_DELETES = 20
const pendingDeletes = new Map<string, string[]>()

function rememberPendingDeletes(candidateId: string, paths: string[]) {
  pendingDeletes.delete(candidateId)
  if (!paths.length) return
  pendingDeletes.set(candidateId, paths)
  if (pendingDeletes.size > MAX_PENDING_DELETES) {
    const oldest = pendingDeletes.keys().next().value
    if (oldest !== undefined) pendingDeletes.delete(oldest)
  }
}

function baseName(filePath: string) {
  const idx = filePath.lastIndexOf('/')
  return idx === -1 ? filePath : filePath.slice(idx + 1)
}

function parentDir(filePath: string) {
  const idx = filePath.lastIndexOf('/')
  return idx === -1 ? '' : filePath.slice(0, idx)
}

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
  const original = state.rounds.find((round) => round.candidates.some((c) => c.id === candidate.id))
  const parentId = original?.parents[0]
  const parent = byId(state, parentId)
  const baseline = parent && contentOf(parent, jobs)

  const [pane, tab] = useState<Pane>('code')
  const [live, setLive] = useState(false)
  const [dialog, show] = useState<Dialog>()
  const [files, setFiles] = useState(() => drafts.get(artifact) ?? artifact.files)
  const initialFile = Object.hasOwn(files, 'index.html') ? 'index.html' : (Object.keys(files)[0] ?? '')
  const [path, setPath] = useState(initialFile)
  const [openTabs, setOpenTabs] = useState<string[]>(() => (initialFile ? [initialFile] : []))
  const [deleted, setDeleted] = useState<Set<string>>(() => {
    const carried = parentId ? (pendingDeletes.get(parentId) ?? []) : []
    return new Set(carried.filter((p) => !Object.hasOwn(files, p)))
  })
  const [plain, setPlain] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [modalRequest, setModalRequest] = useState<FileModalRequest>()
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
  const previousBuildJob = useMemo(() => {
    const parentBuild = parent?.buildTicket ? runFor(jobs, parent.buildTicket) : undefined
    if (
      parentBuild &&
      parentBuild.id !== job?.id &&
      (parentBuild.result?.build?.screenshots || parentBuild.result?.build?.stateScreenshots)
    ) {
      return parentBuild
    }
    return jobs.find(
      (j) =>
        j.id !== job?.id &&
        j.payload.kind === 'build' &&
        (!job || j.createdAt <= job.createdAt) &&
        Boolean(j.result?.build?.screenshots || j.result?.build?.stateScreenshots),
    )
  }, [parent?.buildTicket, jobs, job])
  const running = !!(job && isActive(job))
  const changing = !!(applyJob && isActive(applyJob))
  const source = state.settings.source
  const sourcePathSet = useMemo(
    () =>
      new Set(
        source && sameSource(source, state.sourceContext?.source) ? (state.sourceContext?.paths ?? []) : [],
      ),
    [source, state.sourceContext],
  )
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

  const filePaths = useMemo(() => Object.keys(files).sort(), [files])
  const visibleTabs = useMemo(() => openTabs.filter((t) => Object.hasOwn(files, t)), [openTabs, files])
  const duplicateTabNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const t of visibleTabs) {
      const b = baseName(t)
      counts.set(b, (counts.get(b) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([b]) => b))
  }, [visibleTabs])

  const scheduledDeletePaths = useMemo(() => {
    if (!source) return []
    return [...deleted].filter(
      (p) => !Object.hasOwn(artifact.files, p) && (!sourcePathSet.size || sourcePathSet.has(p)),
    )
  }, [source, deleted, artifact.files, sourcePathSet])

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

  function selectFile(nextPath: string) {
    setPath(nextPath)
    if (nextPath && Object.hasOwn(files, nextPath)) {
      setOpenTabs((tabs) => (tabs.includes(nextPath) ? tabs : [...tabs, nextPath]))
    }
  }

  function closeTab(targetPath: string) {
    setOpenTabs((tabs) => {
      const idx = tabs.indexOf(targetPath)
      if (idx === -1) return tabs
      const next = tabs.filter((t) => t !== targetPath)
      if (path === targetPath) {
        setPath(next[Math.min(idx, next.length - 1)] ?? '')
      }
      return next
    })
  }

  function addFile(newPath: string) {
    edit({ ...files, [newPath]: '' })
    setDeleted((prev) => {
      if (!prev.has(newPath)) return prev
      const next = new Set(prev)
      next.delete(newPath)
      return next
    })
    setOpenTabs((tabs) => (tabs.includes(newPath) ? tabs : [...tabs, newPath]))
    setPath(newPath)
  }

  function renameFile(oldPath: string, rawNewPath: string): string | null {
    const newPath = rawNewPath.trim()
    if (!checkedPath(newPath)) return '사용할 수 있는 상대 경로를 입력하세요.'
    if (newPath === oldPath) return null
    if (Object.hasOwn(files, newPath)) return '같은 경로의 파일이 이미 있습니다.'
    const others = Object.keys(files).filter((p) => p !== oldPath)
    if (others.some((p) => newPath.startsWith(p + '/') || p.startsWith(newPath + '/'))) {
      return '기존 파일과 경로가 겹칩니다.'
    }

    const nextFiles: Artifact['files'] = {}
    for (const [k, v] of Object.entries(files)) {
      nextFiles[k === oldPath ? newPath : k] = v
    }
    edit(nextFiles)

    setDeleted((prev) => {
      const next = new Set(prev)
      next.delete(newPath)
      if (Object.hasOwn(artifact.files, oldPath) || sourcePathSet.has(oldPath)) {
        next.add(oldPath)
      }
      return next
    })

    setOpenTabs((tabs) => {
      if (!tabs.includes(oldPath)) return tabs
      const replaced = tabs.map((t) => (t === oldPath ? newPath : t))
      return [...new Set(replaced)]
    })

    if (path === oldPath) setPath(newPath)
    return null
  }

  function deleteFile(targetPath: string) {
    if (!Object.hasOwn(files, targetPath)) return
    const nextFiles = { ...files }
    delete nextFiles[targetPath]
    edit(nextFiles)

    if (Object.hasOwn(artifact.files, targetPath) || sourcePathSet.has(targetPath)) {
      setDeleted((prev) => {
        const next = new Set(prev)
        next.add(targetPath)
        return next
      })
    }

    const remainingTabs = visibleTabs.filter((t) => t !== targetPath)
    setOpenTabs((tabs) => tabs.filter((t) => t !== targetPath))
    if (path === targetPath) {
      const prevIdx = visibleTabs.indexOf(targetPath)
      const fallbackTab = remainingTabs[Math.min(prevIdx, remainingTabs.length - 1)]
      setPath(fallbackTab ?? Object.keys(nextFiles).sort()[0] ?? '')
    }
  }

  function revertFile(targetPath: string) {
    if (!Object.hasOwn(artifact.files, targetPath)) return
    edit({ ...files, [targetPath]: artifact.files[targetPath] })
    setDeleted((prev) => {
      if (!prev.has(targetPath)) return prev
      const next = new Set(prev)
      next.delete(targetPath)
      return next
    })
    onToast(baseName(targetPath) + ' 파일을 저장된 버전으로 되돌렸습니다.')
  }

  function restoreDeleted(targetPath: string) {
    setDeleted((prev) => {
      if (!prev.has(targetPath)) return prev
      const next = new Set(prev)
      next.delete(targetPath)
      return next
    })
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
      const carryDeletes = source
        ? [...deleted].filter(
            (p) => !Object.hasOwn(files, p) && (!sourcePathSet.size || sourcePathSet.has(p)),
          )
        : []
      rememberPendingDeletes(candidate.id, carryDeletes)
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

  function handleShortcutSave() {
    if (dirty && !saving && !changing && !running) {
      void save()
    } else {
      onToast('변경 사항이 초안에 반영되어 있습니다.')
    }
  }

  const handleModalHandled = useCallback(() => setModalRequest(undefined), [])

  function handleRepair(note: string) {
    const trimmed = note.trim()
    if (!trimmed) return
    onRepair(trimmed)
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

  const active = Object.hasOwn(files, path)
  const activeModified = active && files[path] !== artifact.files[path]
  const canRevertActive = active && Object.hasOwn(artifact.files, path) && activeModified
  const changeActive = (value: string) => {
    if (!active) return
    edit({ ...files, [path]: value })
  }

  const plainEditor = active ? (
    <textarea
      spellCheck={false}
      className="block w-full h-full resize-none whitespace-pre [tab-size:2] font-mono text-[13px] leading-[1.7] text-ink bg-surface border-0 p-3.5 focus-visible:outline-1 focus-visible:outline-accent focus-visible:outline-offset-[-2px]"
      aria-label={path + ' 텍스트 편집기'}
      value={files[path]}
      onChange={(e) => changeActive(e.target.value)}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          handleShortcutSave()
        }
      }}
    />
  ) : null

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
              onClick={() => {
                const next = !live
                setLive(next)
                if (next && window.innerWidth < 1100) setSidebarOpen(false)
              }}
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
              disabled={running || changing || saving || (!source && !filePaths.length)}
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
          <div className="flex flex-1 min-w-0 min-h-0 @max-[640px]:flex-col">
            <EditorFiles
              files={files}
              saved={artifact.files}
              file={path}
              sidebarOpen={sidebarOpen}
              modalRequest={modalRequest}
              onModalHandled={handleModalHandled}
              onSelect={selectFile}
              onAdd={addFile}
              onRename={renameFile}
              onRevert={revertFile}
              onDelete={deleteFile}
            />
            <div className="flex flex-col flex-1 min-h-0 min-w-0">
              {/* Open file tabs bar + editor view controls */}
              <div className="flex items-center gap-1 shrink-0 min-h-[38px] px-1.5 bg-soft border-b border-line min-w-0">
                <button
                  type="button"
                  className="hidden @min-[640px]:inline-grid place-items-center h-7 w-7 rounded-xs text-muted hover:bg-surface-hover hover:text-ink transition-colors shrink-0"
                  title={sidebarOpen ? '파일 탐색기 숨기기' : '파일 탐색기 보이기'}
                  aria-label="파일 탐색기 토글"
                  aria-pressed={sidebarOpen}
                  onClick={() => setSidebarOpen((v) => !v)}
                >
                  <PanelLeft size={15} />
                </button>
                <div
                  role="group"
                  className="flex items-center gap-0.5 flex-1 min-w-0 overflow-x-auto [scrollbar-width:none]"
                  aria-label="열린 파일 탭"
                >
                  {visibleTabs.map((tabPath) => {
                    const isCurrent = tabPath === path
                    const isDirtyTab = files[tabPath] !== artifact.files[tabPath]
                    const name = baseName(tabPath)
                    const disambig = duplicateTabNames.has(name) ? parentDir(tabPath) : ''
                    return (
                      <div
                        key={tabPath}
                        className={classNames(
                          'group flex items-center shrink-0 max-w-[200px] rounded-t-xs border border-b-0 text-xs transition-colors',
                          isCurrent
                            ? 'bg-surface border-line text-ink font-medium shadow-[inset_0_2px_0_var(--idk-accent)]'
                            : 'bg-transparent border-transparent text-muted hover:bg-surface-hover hover:text-ink',
                        )}
                      >
                        <button
                          type="button"
                          title={tabPath}
                          aria-pressed={isCurrent}
                          onClick={() => selectFile(tabPath)}
                          className="flex items-center gap-1.5 min-w-0 pl-2.5 pr-1 py-1.5 font-mono text-[12px]"
                        >
                          <span className="truncate">{name}</span>
                          {disambig && (
                            <span className="truncate text-[10.5px] text-muted font-sans opacity-80">
                              {disambig}
                            </span>
                          )}
                          {isDirtyTab && (
                            <>
                              <span
                                className="w-1.5 h-1.5 rounded-full bg-accent shrink-0"
                                title="수정됨"
                                aria-hidden="true"
                              />
                              <span className="sr-only">수정됨</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          title="탭 닫기"
                          aria-label={tabPath + ' 탭 닫기'}
                          onClick={() => closeTab(tabPath)}
                          className={classNames(
                            'inline-grid place-items-center h-6 w-6 min-h-6 min-w-6 mr-1 rounded-xs text-muted hover:bg-inset hover:text-ink transition-opacity shrink-0 [@media(hover:none)]:opacity-85',
                            isCurrent
                              ? 'opacity-80 hover:opacity-100'
                              : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                          )}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    )
                  })}
                </div>
                <div className="flex items-center gap-1 shrink-0 pl-1">
                  {canRevertActive && (
                    <button
                      type="button"
                      className={ui.iconBtnSm}
                      title="현재 파일 되돌리기"
                      aria-label="현재 파일 되돌리기"
                      onClick={() => revertFile(path)}
                    >
                      <RotateCcw size={14} />
                    </button>
                  )}
                  {active && (
                    <button
                      type="button"
                      className={btn('ghost', 'sm', 'text-link hover:text-link text-xs px-2 min-h-7')}
                      aria-pressed={plain}
                      onClick={() => setPlain(!plain)}
                    >
                      {plain ? '코드 보기' : '텍스트 보기'}
                    </button>
                  )}
                  <button
                    type="button"
                    className={ui.iconBtnSm}
                    title="후보에서 파일 제거"
                    aria-label="후보에서 파일 제거"
                    disabled={!active}
                    onClick={() => active && setModalRequest({ kind: 'delete', path })}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>

              {/* Editor body */}
              <div className="flex-1 min-w-0 min-h-0 overflow-hidden">
                {!filePaths.length ? (
                  <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted">
                    <FileCode2 size={28} strokeWidth={1.5} className="text-accent mb-2" />
                    <strong className="font-semibold text-ink text-[15px]">첫 파일을 추가해 보세요</strong>
                    <p className="m-0 max-w-[35ch] break-keep">
                      연결한 프로젝트에 적용할 파일도 여기서 준비할 수 있습니다.
                    </p>
                    <button
                      type="button"
                      className={btn('secondary', 'sm', 'mt-2')}
                      onClick={() => setModalRequest({ kind: 'add' })}
                    >
                      <Plus size={15} />새 파일
                    </button>
                  </div>
                ) : !active ? (
                  <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted">
                    <FileCode2 size={26} strokeWidth={1.5} className="text-muted mb-1" />
                    <strong className="font-semibold text-ink text-sm">열린 파일이 없습니다</strong>
                    <p className="m-0 max-w-[34ch] text-xs break-keep">
                      왼쪽 파일 목록에서 편집할 파일을 선택하세요.
                    </p>
                  </div>
                ) : plain ? (
                  plainEditor
                ) : (
                  <EditorGuard fallback={plainEditor} resetKey={candidate.id + ':' + path}>
                    <Suspense
                      fallback={
                        <div
                          className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted"
                          role="status"
                        >
                          편집기 불러오는 중…
                        </div>
                      }
                    >
                      <MonacoPane
                        file={path}
                        value={files[path]}
                        change={changeActive}
                        identity={candidate.id}
                        knownPaths={filePaths}
                        onSave={handleShortcutSave}
                      />
                    </Suspense>
                  </EditorGuard>
                )}
              </div>

              {/* Editor footer */}
              <div className="flex items-center justify-between gap-2.5 min-w-0 border-t border-line px-3.5 py-1.5 text-xs text-muted @max-[500px]:px-2.5 @max-[500px]:text-[11px]">
                <span className="truncate">
                  {filePaths.length}개 파일 · {sizeLabel(sizeOf(files))}
                </span>
                <span className="hidden @min-[680px]:inline text-[11px] text-muted/85 shrink-0">
                  Tab 들여쓰기 · Ctrl+M 포커스 전환 · Ctrl/⌘+S 저장
                </span>
                <span className="shrink-0">원본은 그대로 유지됩니다</span>
              </div>
            </div>
          </div>
          {live && Object.hasOwn(files, 'index.html') && (
            <DraftPreview preview={props.preview} files={files} />
          )}
        </div>
      )}
      {pane === 'results' && (
        <Results
          job={job}
          previousBuildJob={previousBuildJob}
          openRun={openRun}
          repair={handleRepair}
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
      {dialog === 'run' && (
        <RunDialog
          context={props}
          previous={job}
          deletedPaths={scheduledDeletePaths}
          onRestoreDeleted={restoreDeleted}
          close={close}
          onRun={run}
        />
      )}
      {dialog === 'apply' && output && job && (
        <ApplyDialog context={props} close={close} job={job} build={output} onRequest={run} />
      )}
    </section>
  )
}

export default function BuildView(props: BuildProps) {
  return <BuildSession key={props.candidate.id} {...props} />
}
