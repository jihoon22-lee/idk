import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  LoaderCircle,
  NotebookPen,
  Plus,
  Printer,
  Trash2,
} from 'lucide-react'
import { activeRound, uid } from '@idk/engine'
import { notebook, recordFollowUp } from '@idk/engine/notebook'
import { actions, formats, type FollowUp, type Round } from '@idk/contracts'
import { useApp } from './state.tsx'
import { useProject } from './state/hooks.ts'
import { clean, classNames, IconButton, Modal, saveFile, StatusBadge, useLeaveWarning } from './common.tsx'
import { askConfirm } from './ConfirmDialog.tsx'
import { Prose } from './Document.tsx'

const MemoProse = memo(Prose)
const AUTOSAVE_KEY = 'idk-notebook-autosave'

const empty = (): FollowUp => ({ note: '', items: [] })
function next(r: Round) {
  return r.followUp ?? empty()
}

export default function Notebook() {
  const app = useApp()
  const project = useProject()
  const s = project.state
  const [roundId, select] = useState(() => activeRound(s)!.id)
  const r = s.rounds.find((v) => v.id === roundId) ?? activeRound(s)!
  const [draft, type] = useState<FollowUp>(() => next(r))
  const [busy, wait] = useState(false)
  const [view, show] = useState<'notes' | 'preview'>('notes')
  const [pending, task] = useState('')
  const [printing, setPrinting] = useState(false)
  const [idleMarkdown, setIdleMarkdown] = useState<string | null>(null)
  const [autoSave, setAutoSave] = useState(() => {
    try {
      return localStorage.getItem(AUTOSAVE_KEY) !== 'false'
    } catch {
      return true
    }
  })
  const [autoSavedAt, setAutoSavedAt] = useState<number | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const draftChanged = useMemo(() => JSON.stringify(draft) !== JSON.stringify(next(r)), [draft, r])
  const changed = draftChanged || !!pending.trim()
  const snapshot = useMemo(
    () =>
      pending.trim() && draft.items.length < 30
        ? { ...draft, items: [...draft.items, { id: 'preview', label: pending.trim(), done: false }] }
        : draft,
    [draft, pending],
  )
  const { rows, position, markdown } = useMemo(
    () =>
      notebook(
        project,
        { ...r, followUp: snapshot.note.trim() || snapshot.items.length ? snapshot : undefined },
        app.jobs,
      ),
    [project, r, snapshot, app.jobs],
  )
  useEffect(() => {
    const media = window.matchMedia('print')
    const onMedia = (e: MediaQueryListEvent) => setPrinting(e.matches)
    const onBefore = () => setPrinting(true)
    const onAfter = () => setPrinting(false)
    if (media.matches) setPrinting(true)
    media.addEventListener('change', onMedia)
    window.addEventListener('beforeprint', onBefore)
    window.addEventListener('afterprint', onAfter)
    return () => {
      media.removeEventListener('change', onMedia)
      window.removeEventListener('beforeprint', onBefore)
      window.removeEventListener('afterprint', onAfter)
    }
  }, [])
  useEffect(() => {
    if (view === 'preview' || printing) {
      setIdleMarkdown(markdown)
      return
    }
    let idleId: number | undefined
    const timer = window.setTimeout(() => {
      if ('requestIdleCallback' in window) {
        idleId = window.requestIdleCallback(() => setIdleMarkdown(markdown))
      } else {
        setIdleMarkdown(markdown)
      }
    }, 400)
    return () => {
      window.clearTimeout(timer)
      if (idleId !== undefined && 'cancelIdleCallback' in window) {
        window.cancelIdleCallback(idleId)
      }
    }
  }, [markdown, view, printing])
  const outputMarkdown = view === 'preview' || printing ? markdown : idleMarkdown
  const controller = useRef(0)
  const buildTicketKey = r.candidates
    .map((c) => c.buildTicket)
    .filter(Boolean)
    .join(',')
  const hydrate = app.hydrate
  const reportProblem = app.problem
  useEffect(() => {
    const id = ++controller.current
    const tickets = buildTicketKey ? buildTicketKey.split(',') : []
    if (tickets.length)
      void hydrate(tickets).catch((e) => {
        if (id === controller.current) reportProblem(e)
      })
    return () => {
      controller.current++
    }
  }, [buildTicketKey, hydrate, reportProblem])
  useLeaveWarning(changed)

  // Debounced auto-save after 2 seconds of idle typing when enabled.
  const updateState = app.update
  useEffect(() => {
    if (!autoSave || !draftChanged || busy) return
    const targetRoundId = r.id
    const currentDraft = draft
    const timer = window.setTimeout(() => {
      wait(true)
      void updateState((prev) => recordFollowUp(prev, targetRoundId, currentDraft))
        .then(() => {
          setAutoSavedAt(Date.now())
        })
        .catch((e) => {
          reportProblem(e)
        })
        .finally(() => {
          wait(false)
        })
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [autoSave, draftChanged, busy, draft, r.id, updateState, reportProblem])

  function toggleAutoSave() {
    setAutoSave((prev) => {
      const val = !prev
      try {
        localStorage.setItem(AUTOSAVE_KEY, String(val))
      } catch {}
      return val
    })
  }

  async function confirmDiscard() {
    if (busy) return false
    if (!changed) return true
    return askConfirm({
      title: '저장하지 않은 변경',
      message: '저장하지 않은 노트 변경을 버릴까요?',
      confirmLabel: '변경 버리기',
      danger: true,
    })
  }
  async function choose(round: Round) {
    if (!(await confirmDiscard())) return
    select(round.id)
    type(next(round))
    task('')
    setAutoSavedAt(null)
  }
  function withPending() {
    if (!pending.trim()) return draft
    if (draft.items.length >= 30) throw new Error('직접 확인할 항목은 30개까지 남길 수 있습니다.')
    return { ...draft, items: [...draft.items, { id: uid(), label: pending.trim(), done: false }] }
  }
  function add() {
    if (!pending.trim() || draft.items.length >= 30) return
    type(withPending())
    task('')
    input.current?.focus()
  }
  function updateTask(id: string, patch: Partial<FollowUp['items'][number]>) {
    type({ ...draft, items: draft.items.map((v) => (v.id === id ? { ...v, ...patch } : v)) })
  }
  async function save() {
    if (!changed || busy) return
    wait(true)
    try {
      const fresh = withPending()
      const state = recordFollowUp(s, r.id, fresh)
      const result = next(state.rounds[position - 1])
      await app.update((prev) => recordFollowUp(prev, r.id, fresh))
      type(result)
      task('')
      setAutoSavedAt(Date.now())
      app.notify(project.id.startsWith('guest/') ? '이 탭에 노트를 남겼습니다.' : '작업 노트를 저장했습니다.')
    } finally {
      wait(false)
    }
  }
  async function go(candidateId: string) {
    if (!(await confirmDiscard())) return
    app.show(undefined)
    app.focusResult({
      id: project.id,
      title: project.title,
      label: project.title,
      roundId: r.id,
      candidateId,
    })
  }
  const checks = draft.items.filter((v) => v.done).length
  return (
    <Modal
      title="작업 노트"
      close={() =>
        void (async () => {
          if (await confirmDiscard()) app.show(undefined)
        })()
      }
      wide
      contentClassName="w-[min(710px,94vw)]"
      footer={
        <div className="notebook-footer flex flex-wrap items-center justify-between gap-2.5 border-t border-line px-3.5 py-2.5 min-[781px]:px-6 min-[781px]:py-3.5">
          <div className="inline flex-wrap gap-1.5">
            <IconButton
              label="노트 복사"
              onClick={() =>
                app.safe(async () => {
                  await navigator.clipboard.writeText(markdown)
                  app.notify('노트를 복사했습니다.')
                })
              }
            >
              <Copy />
            </IconButton>
            <IconButton
              label="노트 Markdown 저장"
              onClick={() =>
                saveFile(project.title + '-' + position + '차.md', markdown, 'text/markdown;charset=utf-8')
              }
            >
              <Download />
            </IconButton>
            <IconButton
              label="노트 인쇄"
              onClick={() => {
                flushSync(() => setIdleMarkdown(markdown))
                window.print()
              }}
            >
              <Printer />
            </IconButton>
            <button
              type="button"
              role="switch"
              aria-checked={autoSave}
              onClick={toggleAutoSave}
              className="ml-1 inline-flex items-center gap-1.5 rounded-sm border border-line bg-soft px-2 py-1 text-xs font-medium text-body transition-colors hover:border-edge-strong hover:text-ink"
            >
              <span
                className={classNames(
                  'inline-block h-2 w-2 rounded-full',
                  autoSave ? 'bg-good' : 'bg-muted/50',
                )}
              />
              자동 저장
            </button>
          </div>
          <div className="inline gap-2">
            <span aria-live="polite" className="text-xs font-medium">
              {busy ? (
                <span className="inline-flex items-center gap-1 text-muted">
                  <LoaderCircle size={12} className="spin" />
                  저장 중…
                </span>
              ) : changed ? (
                <span className="rounded-full bg-caution-bg px-2 py-0.5 text-caution">
                  저장되지 않은 변경
                </span>
              ) : autoSavedAt ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-good-bg px-2 py-0.5 text-good">
                  <Check size={12} />
                  자동 저장됨
                </span>
              ) : null}
            </span>
            <button
              type="button"
              className="primary small"
              disabled={busy || !changed}
              onClick={() => app.safe(save)}
            >
              <Check size={15} />
              {busy ? '저장 중…' : '노트 저장'}
            </button>
          </div>
        </div>
      }
    >
      <div className="notebook [container-type:inline-size]">
        <div className="notebook-top flex items-center justify-between gap-2.5">
          <select
            aria-label="노트 탐색 선택"
            className="min-w-0 max-w-[65%] flex-1 truncate rounded-[10px] border border-edge bg-panel px-2.5 py-1.5 text-base font-semibold text-ink transition-colors hover:border-edge-strong focus:border-accent sm:text-sm"
            value={r.id}
            disabled={busy}
            onChange={(e) => void choose(s.rounds.find((v) => v.id === e.target.value)!)}
          >
            {s.rounds
              .map((v, i) => (
                <option key={v.id} value={v.id}>
                  {i + 1}차 · {actions[v.action]} · {clean(v.change || v.goal || formats[v.format], 40)}
                </option>
              ))
              .reverse()}
          </select>
          <div className="seg max-[780px]:[&>button]:px-2 max-[780px]:[&>button]:text-xs">
            <button type="button" aria-pressed={view === 'notes'} onClick={() => show('notes')}>
              기록
            </button>
            <button type="button" aria-pressed={view === 'preview'} onClick={() => show('preview')}>
              요약 보기
            </button>
          </div>
        </div>
        {view === 'notes' && (
          <div className="notebook-work flex flex-col gap-3.5">
            <div className="mt-4 break-words">
              <small className="font-semibold text-link">
                {position}차 · {formats[r.format]}
              </small>
              <h3 className="text-lg font-bold break-words text-ink [word-break:keep-all]">
                {r.change || r.goal || '고정한 요소로 탐색'}
              </h3>
              {r.review && <p className="mt-1 text-sm text-error">{r.review}</p>}
            </div>
            <fieldset
              disabled={busy}
              className="min-w-0 rounded-[15px] border border-line bg-soft p-3 min-[781px]:p-4"
            >
              <label className="field">
                <span className="flex items-center gap-1.5 text-sm text-ink">
                  <NotebookPen size={16} className="text-accent" />
                  다음에 이어서 할 일
                </span>
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={draft.note}
                  className="resize-y bg-panel text-base sm:text-sm"
                  placeholder="어디까지 했고, 다음에 무엇부터 하면 될까요?"
                  onChange={(e) => type({ ...draft, note: e.target.value })}
                />
              </label>
              <div className="mt-3.5 mb-1.5 flex items-center justify-between gap-2 text-sm font-semibold text-ink">
                직접 확인할 목록{' '}
                <span className="text-xs font-medium tabular-nums text-muted">
                  {checks} / {draft.items.length}
                </span>
              </div>
              {draft.items.map((v, i) => (
                <div key={v.id} className="flex items-center gap-2.5 py-0.5">
                  <input
                    type="checkbox"
                    className="h-4 w-4 flex-none accent-accent"
                    aria-label={v.label + ' 확인'}
                    checked={v.done}
                    onChange={(e) => updateTask(v.id, { done: e.target.checked })}
                  />
                  <input
                    type="text"
                    className={classNames(
                      'h-8 min-w-0 flex-1 rounded-xs border border-transparent bg-transparent px-1.5 text-base text-ink transition-colors hover:border-edge focus:border-accent focus:bg-panel sm:text-sm',
                      v.done && 'text-muted line-through',
                    )}
                    aria-label={i + 1 + '번째 확인 항목'}
                    value={v.label}
                    maxLength={300}
                    onChange={(e) => updateTask(v.id, { label: e.target.value })}
                  />
                  <IconButton
                    label={v.label + ' 삭제'}
                    onClick={() => type({ ...draft, items: draft.items.filter((t) => t.id !== v.id) })}
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              ))}
              {draft.items.length < 30 && (
                <div className="mt-1.5 flex items-center gap-2 rounded-[11px] border border-edge bg-panel py-1 pr-1.5 pl-3 transition-colors focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/15 hover:border-edge-strong">
                  <input
                    ref={input}
                    maxLength={300}
                    aria-label="확인 항목 추가"
                    className="h-8 min-w-0 flex-1 border-0 bg-transparent text-base text-ink sm:text-sm"
                    placeholder="예를 들어, 작은 화면에서 한 손으로 조작해 보기"
                    value={pending}
                    onChange={(e) => task(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        add()
                      }
                    }}
                  />
                  <IconButton disabled={!pending.trim()} label="목록에 추가" onClick={add}>
                    <Plus />
                  </IconButton>
                </div>
              )}
              <p className="mt-2.5 text-xs text-muted">
                개인 기록입니다. AI 요청과 자동 검증 결과에는 반영되지 않습니다.
              </p>
            </fieldset>
            <h3 className="text-base font-bold text-ink [word-break:keep-all]">후보와 선택</h3>
            <div className="notebook-results grid gap-2">
              {rows.map(({ id, name, key, label, reason, feedback, score, build }) => (
                <button
                  type="button"
                  key={id}
                  disabled={busy}
                  className="flex min-w-0 items-center gap-2.5 rounded-[13px] border border-edge bg-panel p-3.5 text-left transition-colors hover:border-accent-edge hover:bg-surface-hover"
                  onClick={() => void go(id)}
                >
                  <i className="grid h-6.5 w-6.5 flex-none place-items-center rounded-sm bg-accent-soft text-[13px] font-bold not-italic text-link">
                    {key}
                  </i>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-[13px] break-words text-muted">
                    <strong className="text-[15px] font-semibold text-ink">{name}</strong>
                    <span>
                      {label}
                      {score && ' · ' + score.seen + '회 중 ' + score.chosen + '회 선택'}
                      {feedback?.useful && ' · 쓸 만함'}
                      {feedback?.unexpected && ' · 새로운 발견'}
                    </span>
                    {reason && <span>{reason}</span>}
                    {feedback?.note && <span>{feedback.note}</span>}
                    {build && (
                      <span className="inline">
                        빌드 <StatusBadge run={build} />
                      </span>
                    )}
                  </span>
                  {label === '확정' && <CheckCircle2 size={17} className="text-good" />}
                  <ArrowUpRight size={17} className="text-accent" />
                </button>
              ))}
            </div>
          </div>
        )}
        <div
          className={classNames('notebook-output paper px-1 py-6', view === 'preview' ? 'block' : 'hidden')}
        >
          {outputMarkdown !== null && <MemoProse text={outputMarkdown} />}
        </div>
      </div>
    </Modal>
  )
}
