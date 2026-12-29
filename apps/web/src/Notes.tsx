import { useState, useEffect, useRef } from 'react'
import { Check, ArrowRight, Pin, X, Plus, Ban, Pencil, RotateCcw, BookmarkPlus } from 'lucide-react'
import { actions, formats, isActive, type Round } from '@idk/contracts'
import {
  uid,
  now,
  activeRound,
  contentOf,
  runFor,
  availableSelections,
  pin,
  mark,
  patchWorkspace,
} from '@idk/engine'
import { useApp } from './state.tsx'
import { Busy, classNames, StatusBadge } from './common.tsx'
import { type Request } from './Composer.tsx'
import { Prose } from './Document.tsx'
import { btn, ui } from './ui/primitives.tsx'

export const letter = (i: number) => String.fromCharCode(65 + i)
type Choose = (request: Request) => void
type NoteKey = 'decisions' | 'excluded' | 'context' | 'pins'

export default function Notes({
  tab,
  go,
  request,
  remember,
}: {
  tab: string
  go: (rid: string, id?: string) => void
  request: Choose
  remember: (v: string) => void
}) {
  const app = useApp()
  const s = app.project!.state
  const r = activeRound(s)
  const [text, change] = useState('')
  const [adding, add] = useState<'decisions' | 'pins' | 'excluded'>('pins')
  const [allRounds, setAllRounds] = useState(false)
  const [editing, setEditing] = useState<{ key: NoteKey; index: number; value: string } | null>(null)
  const selected = availableSelections(s, app.jobs)
  const suggestions = [
    ...new Set([
      s.hypothesis,
      ...(r?.candidates ?? []).filter((c) => !c.rejected).map((c) => contentOf(c, app.jobs)?.assumption),
    ]),
  ].filter(Boolean) as string[]

  function remove(key: NoteKey, i: number) {
    setEditing((cur) => (cur && cur.key === key && cur.index === i ? null : cur))
    app.safe(() =>
      app.update(
        (prev) => {
          let updated = prev
          if (key === 'excluded') {
            for (const c of activeRound(prev)?.candidates ?? [])
              if (c.reason === prev.excluded[i])
                updated = mark(updated, c.id, { rejected: false, reason: undefined })
          }
          if (key === 'context') {
            const nextContext = prev.context.filter((_, j) => j !== i)
            return patchWorkspace(updated, {
              context: nextContext,
              settings: nextContext.length ? prev.settings : { ...prev.settings, autoPersonalize: false },
            })
          }
          if (key === 'decisions') {
            for (const c of activeRound(prev)?.candidates ?? [])
              if (c.decision === prev.decisions[i])
                updated = mark({ ...updated, completed: undefined }, c.id, {
                  selected: false,
                  decision: undefined,
                })
          }
          return patchWorkspace(updated, { [key]: prev[key].filter((_, j) => j !== i) })
        },
        undefined,
        { undoLabel: key === 'context' ? '적용된 선호를 제거했습니다.' : '조건을 삭제했습니다.' },
      ),
    )
  }

  function clearAllContext() {
    setEditing((cur) => (cur?.key === 'context' ? null : cur))
    app.safe(() =>
      app.update(
        (prev) =>
          patchWorkspace(prev, {
            context: [],
            settings: { ...prev.settings, autoPersonalize: false },
          }),
        undefined,
        { undoLabel: '이 프로젝트의 가져온 선호 사용을 껐습니다.' },
      ),
    )
  }

  function commitEdit() {
    if (!editing) return
    const { key, index } = editing
    const nextVal = editing.value.trim()
    if (!nextVal) {
      setEditing(null)
      return
    }
    app.safe(async () => {
      await app.update(
        (prev) => {
          if (key === 'pins') {
            const target = prev.pins[index]
            if (!target || target.value === nextVal) return prev
            return patchWorkspace(prev, {
              pins: prev.pins.map((item, j) => (j === index ? { ...item, value: nextVal } : item)),
            })
          }
          const list = prev[key]
          const oldVal = list[index]
          if (oldVal === undefined || oldVal === nextVal) return prev
          let updated = prev
          if (key === 'decisions') {
            for (const c of activeRound(prev)?.candidates ?? [])
              if (c.decision === oldVal) updated = mark(updated, c.id, { decision: nextVal })
          }
          if (key === 'excluded') {
            for (const c of activeRound(prev)?.candidates ?? [])
              if (c.reason === oldVal) updated = mark(updated, c.id, { reason: nextVal })
          }
          const nextList = Array.from(new Set(list.map((item, j) => (j === index ? nextVal : item))))
          return patchWorkspace(updated, { [key]: nextList })
        },
        undefined,
        { undoLabel: key === 'context' ? '선호를 수정했습니다.' : '조건을 수정했습니다.' },
      )
      setEditing(null)
    })
  }

  function save(kind: 'decisions' | 'pins' | 'excluded', value: string) {
    const v = value.trim()
    if (!v) return
    app.safe(async () => {
      await app.update((prev) =>
        kind === 'pins'
          ? pin(prev, { label: '요구사항', value: v })
          : patchWorkspace(prev, { [kind]: Array.from(new Set([...prev[kind], v])) }),
      )
      change('')
    })
  }

  const chat = useRef<HTMLDivElement>(null)
  const last = r?.chat?.at(-1)
  const latest = runFor(app.jobs, last?.ticket)
  const scrollKey = `${r?.id ?? ''}:${last?.ticket ?? ''}:${latest?.status ?? ''}:${tab}:${allRounds ? 1 : 0}`
  useEffect(() => {
    void scrollKey
    const el = chat.current
    if (el) el.scrollTop = el.scrollHeight
  }, [scrollKey])

  if (tab === 'thread') {
    const visibleRounds = allRounds
      ? s.rounds.map((round, i) => ({ round, i }))
      : s.rounds.map((round, i) => ({ round, i })).filter(({ round }) => round.id === s.active)

    return (
      <div className="flex flex-col flex-1 min-h-0 gap-2">
        {s.rounds.length > 1 && (
          <div className="flex items-center justify-between gap-2 shrink-0">
            <div className={ui.segTrack + ' w-full'}>
              <button
                type="button"
                className={ui.segItem + ' flex-1 min-h-7 py-0.5 text-xs'}
                aria-pressed={!allRounds}
                onClick={() => setAllRounds(false)}
              >
                현재 탐색
              </button>
              <button
                type="button"
                className={ui.segItem + ' flex-1 min-h-7 py-0.5 text-xs'}
                aria-pressed={allRounds}
                onClick={() => setAllRounds(true)}
              >
                전체 탐색 ({s.rounds.length})
              </button>
            </div>
          </div>
        )}
        <div
          className="flex-1 min-h-0 overflow-auto overscroll-contain [scrollbar-width:thin] text-[13px] leading-relaxed [overflow-wrap:anywhere] space-y-4"
          ref={chat}
        >
          {s.rounds.length === 0 && (
            <p className="text-[13px] text-muted leading-relaxed">
              어떤 결과를 찾고 있는지 한 줄로 적어보세요.
            </p>
          )}
          {visibleRounds.map(({ round, i }) => {
            const isCurrent = round.id === s.active
            return (
              <div
                key={round.id}
                className={classNames(allRounds && !isCurrent && 'pb-3 border-b border-line/70')}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 text-left text-xs text-muted hover:text-link transition-colors"
                    onClick={() => go(round.id)}
                  >
                    <span>
                      {i + 1}차 · {actions[round.action]}
                    </span>
                    {allRounds && isCurrent && <span className="local-indicator">현재</span>}
                  </button>
                </div>
                <p className="my-2 ml-4 rounded-md rounded-br-none bg-accent-soft px-3.5 py-2.5 text-ink whitespace-pre-line">
                  {round.change || round.goal || '남긴 조건으로 다시 탐색'}
                </p>
                {round.candidates.map((c, j) => {
                  const a = contentOf(c, app.jobs)
                  return (
                    <button
                      type="button"
                      key={c.id}
                      onClick={() => go(round.id, c.id)}
                      className="block w-full text-left px-2.5 py-2 rounded-md hover:bg-surface-hover transition-colors"
                    >
                      <b className="text-ink font-semibold">
                        {letter(j)} · {a?.title ?? c.angle}
                      </b>
                      {a && <span className="block text-muted mt-0.5 text-xs">{a.summary}</span>}
                      {c.rejected && <small className="text-xs text-muted">제외됨</small>}
                    </button>
                  )
                })}
                {round.chat?.map((turn) => {
                  const job = runFor(app.jobs, turn.ticket)
                  const a = job?.result?.artifact
                  const canRetry = !!job && !isActive(job) && job.status !== 'succeeded'
                  return (
                    <div className="exchange mt-4 mb-2.5" key={turn.ticket}>
                      <p className="my-2 ml-4 rounded-md rounded-br-none bg-accent-soft px-3.5 py-2.5 text-ink whitespace-pre-line">
                        {turn.question}
                      </p>
                      {a ? (
                        <div className="answer my-3 mr-2 ml-0.5 text-sm leading-relaxed [overflow-wrap:anywhere] text-ink">
                          <Prose text={a.markdown} />
                          <div className="flex items-center gap-3 flex-wrap mt-3">
                            <button
                              type="button"
                              className="text-[13px] font-semibold text-link hover:underline"
                              onClick={() =>
                                request({
                                  action: 'refine',
                                  parentIds: turn.parents,
                                  text: '다음 의견을 검토해 반영해 줘.\n' + a.markdown.slice(0, 24000),
                                })
                              }
                            >
                              이 답변으로 개선
                            </button>
                            <button
                              type="button"
                              className="text-[13px] font-semibold text-link hover:underline"
                              onClick={() =>
                                app.safe(async () => {
                                  const id = uid()
                                  const version: Round = {
                                    ...round,
                                    id,
                                    createdAt: now(),
                                    action: 'discuss',
                                    followUp: undefined,
                                    pairReview: undefined,
                                    chat: undefined,
                                    change: turn.question,
                                    parents: turn.parents,
                                    format: 'document',
                                    review: undefined,
                                    candidates: [{ id: uid(), angle: turn.question, ticket: turn.ticket }],
                                    strategy: 'single',
                                  }
                                  await app.update((prev) => ({
                                    ...prev,
                                    active: id,
                                    selection: [],
                                    rounds: [...prev.rounds, version],
                                  }))
                                  go(id)
                                })
                              }
                            >
                              문서로 열기
                            </button>
                          </div>
                        </div>
                      ) : job ? (
                        <div className={ui.notice + ' flex-col items-start gap-2'}>
                          <StatusBadge run={job} />
                          {job.error && <p className="m-0 text-error">{job.error}</p>}
                          <div className="flex items-center gap-2 flex-wrap">
                            {isActive(job) && (
                              <button
                                type="button"
                                className={btn('ghost', 'sm')}
                                onClick={() => app.safe(() => app.cancel(job))}
                              >
                                중단
                              </button>
                            )}
                            {canRetry && (
                              <button
                                type="button"
                                className={btn('secondary', 'sm')}
                                onClick={() =>
                                  request({
                                    action: 'discuss',
                                    format: 'document',
                                    parentIds: turn.parents,
                                    text: turn.question,
                                  })
                                }
                              >
                                <RotateCcw size={13} />
                                다시 시도
                              </button>
                            )}
                          </div>
                        </div>
                      ) : app.sending.includes(turn.ticket) ? (
                        <Busy text="질문을 보내고 있습니다." />
                      ) : (
                        <button
                          type="button"
                          className="text-[13px] font-semibold text-link hover:underline"
                          onClick={() => app.safe(() => app.recover(turn.ticket))}
                        >
                          확인하고 이어서 실행
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto overscroll-contain [scrollbar-width:thin] text-[13px] leading-relaxed [overflow-wrap:anywhere]">
      {r && (
        <div className="mt-1 mb-4">
          <small className="text-xs text-muted">{formats[r.format]} · 목표</small>
          <p className="whitespace-pre-line text-sm leading-relaxed text-ink mt-1">{r.goal}</p>
          {r.change && (
            <p className="whitespace-pre-line text-sm leading-relaxed text-ink mt-1">{r.change}</p>
          )}
        </div>
      )}
      {!!selected.length && (
        <div className="note-group mt-1 mb-4">
          <h3 className="mb-2 text-[13px] font-semibold text-body">선택한 후보</h3>
          {selected.map(({ id, artifact: a }) => (
            <div
              className="note flex items-center gap-2 min-w-0 my-1.5 rounded-md bg-soft border border-line/70 py-1.5 pr-1.5 pl-3"
              key={id}
            >
              <Check size={14} className="text-accent shrink-0" />
              <span className="flex-1 min-w-0 text-ink py-0.5">{a.title}</span>
              <button
                type="button"
                className={ui.iconBtnSm + ' shrink-0'}
                aria-label="선택 해제"
                title="선택 해제"
                onClick={() => app.safe(() => app.update({ selection: s.selection.filter((i) => i !== id) }))}
              >
                <X size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className={btn('secondary', 'sm', 'mt-2')}
            onClick={() => request({ action: selected.length >= 2 ? 'mix' : 'branch' })}
          >
            {selected.length > 1 ? '후보 조합' : '여기에서 분기'}
            <ArrowRight size={14} />
          </button>
        </div>
      )}
      {(['pins', 'decisions', 'excluded', 'context'] as const).map(
        (k, i) =>
          s[k].length > 0 && (
            <div className="note-group mt-1 mb-4" key={k}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-body">
                  {['고정한 요소', '확정한 결정', '제외한 방향', '가져온 선호'][i]}
                </h3>
                {k === 'context' && (
                  <button
                    type="button"
                    className="text-xs font-medium text-muted hover:text-error transition-colors"
                    onClick={clearAllContext}
                  >
                    모두 끄기
                  </button>
                )}
              </div>
              {s[k].map((item, j) => {
                const isEditing = editing?.key === k && editing.index === j
                const editable = typeof item === 'string' || !item.element
                const rawValue = typeof item === 'string' ? item : item.value
                return (
                  <div
                    className="note group flex items-start gap-2 min-w-0 my-1.5 rounded-md bg-soft border border-line/70 py-1.5 pr-1.5 pl-3"
                    key={j}
                  >
                    {k === 'pins' ? (
                      <Pin size={14} className="mt-2 text-accent shrink-0" />
                    ) : k === 'excluded' ? (
                      <Ban size={14} className="mt-2 text-error shrink-0" />
                    ) : (
                      <Check size={14} className="mt-2 text-accent shrink-0" />
                    )}
                    {isEditing ? (
                      <form
                        className="flex flex-1 min-w-0 items-center gap-1 py-0.5"
                        onSubmit={(e) => {
                          e.preventDefault()
                          commitEdit()
                        }}
                      >
                        <input
                          autoFocus
                          maxLength={3000}
                          aria-label="항목 내용 수정"
                          className={ui.input + ' flex-1 min-w-0 py-1 px-2 text-xs'}
                          value={editing.value}
                          onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation()
                              setEditing(null)
                            }
                          }}
                        />
                        <button
                          type="submit"
                          aria-label="수정 저장"
                          title="수정 저장"
                          disabled={!editing.value.trim()}
                          className={ui.iconBtnSm + ' h-7 w-7 min-h-7 min-w-7 text-good hover:bg-good-bg'}
                        >
                          <Check size={14} />
                        </button>
                        <button
                          type="button"
                          aria-label="수정 취소"
                          title="수정 취소"
                          className={ui.iconBtnSm + ' h-7 w-7 min-h-7 min-w-7'}
                          onClick={() => setEditing(null)}
                        >
                          <X size={14} />
                        </button>
                      </form>
                    ) : (
                      <>
                        <span className="flex-1 min-w-0 text-ink py-1">
                          {typeof item === 'string' ? (
                            item
                          ) : (
                            <>
                              <strong className="font-semibold">{item.label}</strong>
                              <br />
                              {item.value}
                            </>
                          )}
                        </span>
                        <div className="flex items-center shrink-0">
                          {editable && (
                            <button
                              type="button"
                              className={ui.iconBtnSm + ' h-7 w-7 min-h-7 min-w-7 shrink-0'}
                              aria-label="항목 편집"
                              title="항목 편집"
                              onClick={() => setEditing({ key: k, index: j, value: rawValue })}
                            >
                              <Pencil size={13} />
                            </button>
                          )}
                          {app.signed && k !== 'context' && k !== 'excluded' && (
                            <button
                              type="button"
                              className={ui.iconBtnSm + ' h-7 w-7 min-h-7 min-w-7 shrink-0'}
                              aria-label="개인 선호로 저장"
                              title="개인 선호로 저장"
                              onClick={() => remember(rawValue)}
                            >
                              <BookmarkPlus size={14} />
                            </button>
                          )}
                          <button
                            type="button"
                            className={
                              ui.iconBtnSm +
                              ' h-7 w-7 min-h-7 min-w-7 shrink-0 hover:text-error hover:bg-error-bg'
                            }
                            aria-label={k === 'context' ? '이 선호 항목 제외' : '조건 삭제'}
                            title={k === 'context' ? '이 선호 항목 제외' : '조건 삭제'}
                            onClick={() => remove(k, j)}
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
              {k === 'pins' && (
                <button
                  type="button"
                  className="text-[13px] font-semibold text-link hover:underline mt-1"
                  onClick={() => request({ action: 'keep' })}
                >
                  이것만 유지
                </button>
              )}
            </div>
          ),
      )}
      <form
        className="mt-1 mb-4 flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          save(adding, text)
        }}
      >
        <label>
          <select
            className="w-auto border-0 bg-transparent py-1 pr-2 text-[13px] font-semibold text-ink cursor-pointer"
            value={adding}
            aria-label="조건 유형"
            onChange={(e) => add(e.target.value as typeof adding)}
          >
            <option value="pins">고정한 요구사항</option>
            <option value="decisions">확정한 결정</option>
            <option value="excluded">제외할 방향</option>
          </select>
        </label>
        <div className="flex items-center gap-1.5">
          <input
            className={ui.input + ' flex-1 min-w-0 py-1.5 text-[13px]'}
            maxLength={3000}
            aria-label="조건 내용"
            placeholder="추가할 내용을 입력하세요"
            value={text}
            onChange={(e) => change(e.target.value)}
          />
          <button
            type="submit"
            disabled={!text.trim()}
            aria-label="조건 추가"
            title="조건 추가"
            className={ui.iconBtnSm + ' shrink-0 border border-edge bg-panel hover:bg-surface-hover'}
          >
            <Plus size={16} />
          </button>
        </div>
      </form>
      {!!suggestions.length && (
        <div className="note-group mt-1 mb-4">
          <h3 className="mb-2 text-[13px] font-semibold text-body">아직 확인하지 않은 가설</h3>
          {suggestions.map((v) => (
            <div className="rounded-md bg-caution-bg border border-caution/20 p-3 mb-2 text-ink" key={v}>
              <p className="m-0 leading-relaxed">{v}</p>
              <div className="flex items-center flex-wrap gap-3 mt-1.5">
                <button
                  type="button"
                  className="text-[13px] font-semibold text-link hover:underline"
                  onClick={() => save('decisions', v)}
                >
                  이 프로젝트에서 확정
                </button>
                {app.signed && (
                  <button
                    type="button"
                    className="text-[13px] font-semibold text-link hover:underline"
                    onClick={() => remember(v)}
                  >
                    개인 선호로 저장
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {app.signed && (
        <button
          type="button"
          className="text-[13px] font-semibold text-link hover:underline"
          onClick={() => app.show('preferences')}
        >
          개인 선호 관리
        </button>
      )}
    </div>
  )
}
