import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  NotebookPen,
  Plus,
  Printer,
  Trash2,
} from 'lucide-react'
import { activeRound, uid } from '@idk/engine'
import { notebook, recordFollowUp } from '@idk/engine/notebook'
import { actions, formats, type FollowUp, type Round } from '@idk/contracts'
import { useApp } from './state.tsx'
import { clean, IconButton, Modal, saveFile, StatusBadge, useLeaveWarning } from './common.tsx'
import { Prose } from './Document.tsx'
import './notebook.css'

const MemoProse = memo(Prose)

const empty = (): FollowUp => ({ note: '', items: [] })
function next(r: Round) {
  return r.followUp ?? empty()
}
export default function Notebook() {
  const app = useApp()
  const project = app.project!
  const s = project.state
  const [roundId, select] = useState(() => activeRound(s)!.id)
  const r = s.rounds.find((v) => v.id === roundId) ?? activeRound(s)!
  const [draft, type] = useState<FollowUp>(() => next(r))
  const [busy, wait] = useState(false)
  const [view, show] = useState<'notes' | 'preview'>('notes')
  const [pending, task] = useState('')
  const [printing, setPrinting] = useState(false)
  const [idleMarkdown, setIdleMarkdown] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const changed = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(next(r)) || !!pending.trim(),
    [draft, r, pending],
  )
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
  useEffect(() => {
    const id = ++controller.current
    const tickets = r.candidates.map((c) => c.buildTicket).filter(Boolean)
    if (tickets.length)
      void app.hydrate(tickets).catch((e) => {
        if (id === controller.current) app.problem(e)
      })
    return () => {
      controller.current++
    }
  }, [r.id])
  useLeaveWarning(changed)
  const discard = () => !busy && (!changed || window.confirm('저장하지 않은 노트 변경을 버릴까요?'))
  function choose(round: Round) {
    if (!discard()) return
    select(round.id)
    type(next(round))
    task('')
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
      app.notify(project.id.startsWith('guest/') ? '이 탭에 노트를 남겼습니다.' : '작업 노트를 저장했습니다.')
    } finally {
      wait(false)
    }
  }
  function go(candidateId: string) {
    if (!discard()) return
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
      close={() => {
        if (discard()) app.show(undefined)
      }}
      wide
      footer={
        <div className="notebook-footer">
          <div className="inline">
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
          </div>
          <button className="primary small" disabled={busy || !changed} onClick={() => app.safe(save)}>
            <Check size={15} />
            {busy ? '저장 중…' : '노트 저장'}
          </button>
        </div>
      }
    >
      <div className="notebook">
        <div className="notebook-top">
          <select
            aria-label="노트 탐색 선택"
            value={r.id}
            disabled={busy}
            onChange={(e) => choose(s.rounds.find((v) => v.id === e.target.value)!)}
          >
            {s.rounds
              .map((v, i) => (
                <option key={v.id} value={v.id}>
                  {i + 1}차 · {actions[v.action]} · {clean(v.change || v.goal || formats[v.format], 40)}
                </option>
              ))
              .reverse()}
          </select>
          <div className="seg">
            <button aria-pressed={view === 'notes'} onClick={() => show('notes')}>
              기록
            </button>
            <button aria-pressed={view === 'preview'} onClick={() => show('preview')}>
              요약 보기
            </button>
          </div>
        </div>
        {view === 'notes' && (
          <div className="notebook-work">
            <div className="notebook-title">
              <small>
                {position}차 · {formats[r.format]}
              </small>
              <h3>{r.change || r.goal || '고정한 요소로 탐색'}</h3>
              {r.review && <p>{r.review}</p>}
            </div>
            <fieldset disabled={busy} className="notebook-draft">
              <label className="field">
                <span>
                  <NotebookPen size={16} />
                  다음에 이어서 할 일
                </span>
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={draft.note}
                  placeholder="어디까지 했고, 다음에 무엇부터 하면 될까요?"
                  onChange={(e) => type({ ...draft, note: e.target.value })}
                />
              </label>
              <div className="notebook-list-head">
                직접 확인할 목록{' '}
                <span>
                  {checks} / {draft.items.length}
                </span>
              </div>
              {draft.items.map((v, i) => (
                <div key={v.id} className={'notebook-item ' + (v.done ? 'done' : '')}>
                  <input
                    type="checkbox"
                    aria-label={v.label + ' 확인'}
                    checked={v.done}
                    onChange={(e) => updateTask(v.id, { done: e.target.checked })}
                  />
                  <input
                    type="text"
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
                <div className="notebook-input">
                  <input
                    ref={input}
                    maxLength={300}
                    aria-label="확인 항목 추가"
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
              <p>개인 기록입니다. AI 요청과 자동 검증 결과에는 반영되지 않습니다.</p>
            </fieldset>
            <h3>후보와 선택</h3>
            <div className="notebook-results">
              {rows.map(({ id, name, key, label, reason, feedback, score, build }) => (
                <button key={id} disabled={busy} onClick={() => go(id)}>
                  <i>{key}</i>
                  <span>
                    <strong>{name}</strong>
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
                  {label === '확정' && <CheckCircle2 size={17} />}
                  <ArrowUpRight size={17} />
                </button>
              ))}
            </div>
          </div>
        )}
        <div className={'notebook-output paper ' + (view === 'preview' ? 'show' : '')}>
          {outputMarkdown !== null && <MemoProse text={outputMarkdown} />}
        </div>
      </div>
    </Modal>
  )
}
