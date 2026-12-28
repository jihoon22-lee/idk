import { useState, useEffect, useRef } from 'react'
import { Check, ArrowRight, Pin, X, Plus, Ban } from 'lucide-react'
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
import { Busy, StatusBadge } from './common.tsx'
import { type Request } from './Composer.tsx'
import { Prose } from './Document.tsx'
import { btn, ui } from './ui/primitives.tsx'

export const letter = (i: number) => String.fromCharCode(65 + i)
type Choose = (request: Request) => void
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
  const selected = availableSelections(s, app.jobs)
  const suggestions = [
    ...new Set([
      s.hypothesis,
      ...(r?.candidates ?? []).filter((c) => !c.rejected).map((c) => contentOf(c, app.jobs)?.assumption),
    ]),
  ].filter(Boolean) as string[]
  function remove(key: 'decisions' | 'excluded' | 'context' | 'pins', i: number) {
    app.safe(() =>
      app.update((s) => {
        let updated = s
        if (key === 'excluded')
          for (const c of activeRound(s)?.candidates ?? [])
            if (c.reason === s.excluded[i])
              updated = mark(updated, c.id, { rejected: false, reason: undefined })
        if (key === 'context')
          return patchWorkspace(updated, { context: [], settings: { ...s.settings, autoPersonalize: false } })
        if (key === 'decisions') {
          for (const c of activeRound(s)?.candidates ?? [])
            if (c.decision === s.decisions[i])
              updated = mark({ ...updated, completed: undefined }, c.id, {
                selected: false,
                decision: undefined,
              })
        }
        return patchWorkspace(updated, { [key]: s[key].filter((_, j) => j !== i) })
      }),
    )
  }
  function save(kind: 'decisions' | 'pins' | 'excluded', value: string) {
    const v = value.trim()
    if (!v) return
    app.safe(async () => {
      await app.update((s) =>
        kind === 'pins'
          ? pin(s, { label: '요구사항', value: v })
          : patchWorkspace(s, { [kind]: Array.from(new Set([...s[kind], v])) }),
      )
      change('')
    })
  }
  const chat = useRef<HTMLDivElement>(null)
  const last = r?.chat?.at(-1)
  const latest = runFor(app.jobs, last?.ticket)
  useEffect(() => {
    const el = chat.current
    if (el) el.scrollTop = el.scrollHeight
  }, [r?.id, last?.ticket, latest?.status, tab])
  if (tab === 'thread')
    return (
      <div
        className="flex-1 min-h-0 overflow-auto overscroll-contain [scrollbar-width:thin] text-[13px] leading-relaxed [overflow-wrap:anywhere] space-y-4"
        ref={chat}
      >
        {s.rounds.length === 0 && (
          <p className="text-[13px] text-muted leading-relaxed">
            어떤 결과를 찾고 있는지 한 줄로 적어보세요.
          </p>
        )}
        {s.rounds.map(
          (round, i) =>
            round.id === s.active && (
              <div key={round.id}>
                <small className="text-xs text-muted">
                  {i + 1}차 · {actions[round.action]}
                </small>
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
                                  await app.update((s) => ({
                                    ...s,
                                    active: id,
                                    selection: [],
                                    rounds: [...s.rounds, version],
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
                          {job.error && <p className="m-0">{job.error}</p>}
                          {isActive(job) && (
                            <button
                              type="button"
                              className={btn('ghost', 'sm')}
                              onClick={() => app.safe(() => app.cancel(job))}
                            >
                              중단
                            </button>
                          )}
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
            ),
        )}
      </div>
    )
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
              <h3 className="mb-2 text-[13px] font-semibold text-body">
                {['고정한 요소', '확정한 결정', '제외한 방향', '가져온 선호'][i]}
              </h3>
              {s[k].map((item, j) => (
                <div
                  className="note flex items-start gap-2 min-w-0 my-1.5 rounded-md bg-soft border border-line/70 py-1.5 pr-1.5 pl-3"
                  key={j}
                >
                  {k === 'pins' ? (
                    <Pin size={14} className="mt-2 text-accent shrink-0" />
                  ) : k === 'excluded' ? (
                    <Ban size={14} className="mt-2 text-error shrink-0" />
                  ) : (
                    <Check size={14} className="mt-2 text-accent shrink-0" />
                  )}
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
                  {app.signed && k !== 'context' && k !== 'excluded' && (
                    <button
                      type="button"
                      className={ui.iconBtnSm + ' shrink-0'}
                      aria-label="개인 선호로 저장"
                      title="개인 선호로 저장"
                      onClick={() => remember(typeof item === 'string' ? item : item.value)}
                    >
                      <Plus size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className={ui.iconBtnSm + ' shrink-0'}
                    aria-label={k === 'context' ? '이 프로젝트의 개인 선호 사용 끄기' : '조건 삭제'}
                    title={k === 'context' ? '이 프로젝트의 개인 선호 사용 끄기' : '조건 삭제'}
                    onClick={() => remove(k, j)}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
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
