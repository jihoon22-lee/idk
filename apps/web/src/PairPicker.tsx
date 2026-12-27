import { useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  EyeOff,
  Heart,
  ListChecks,
  Merge,
  Pin,
  MousePointer2,
  RefreshCcw,
  Shuffle,
  Undo2,
  X,
  Copy,
  Layers,
  ChevronLeft,
} from 'lucide-react'
import {
  answerPair,
  contentOf,
  newReview,
  pairOrder,
  pin,
  recordReview,
  reviewScores,
  stillCurrent,
} from '@idk/engine'
import type { Artifact, Candidate, PairChoice, PairReview, Round } from '@idk/contracts'
import { useApp } from './state.tsx'
import { Modal, Empty, IconButton, useNarrow } from './common.tsx'
import DocumentView from './Document.tsx'
import { PreviewFrame } from './Preview.tsx'
import type { Request } from './Composer.tsx'
import './pair.css'

type Entry = { c: Candidate; a: Artifact }
type Props = { round: Round; close: () => void; generate: (v: Request) => void; decide: (v: Entry) => void }
export default function PairPicker(props: Props) {
  const app = useApp()
  const rows = props.round.candidates.flatMap((c) => {
    const a = contentOf(c, app.jobs)
    return !c.rejected && a ? [{ a, c }] : []
  })
  const prior = props.round.pairReview
  // A delayed third model must not reshuffle two results while someone is reading them.
  const [initialIds, replace] = useState(() => rows.map((v) => v.c.id))
  const ids = Array.isArray(prior?.ids) ? prior.ids : initialIds
  const retained = rows.filter((row) => ids.includes(row.c.id))
  const visible = retained.length === ids.length && ids.length >= 2 ? retained : rows
  if (rows.length < 2)
    return (
      <Empty
        title="두 개 이상의 결과가 필요합니다."
        description="생성이 끝난 후보 또는 직접 작성한 시안을 비교할 수 있습니다."
      >
        <button className="secondary" onClick={props.close}>
          비교로 돌아가기
        </button>
      </Empty>
    )
  return (
    <>
      {visible.length < rows.length && (
        <div className="pair-arrived" role="status">
          새로 준비된 후보가 있습니다.
          <button
            className="textlink"
            onClick={() => {
              if (
                prior?.answers.length &&
                !window.confirm('이 비교의 메모와 선택을 지우고 새 후보를 포함해 처음부터 비교할까요?')
              )
                return
              const all = rows.map((e) => e.c.id)
              app.safe(async () => {
                await app.update((s) => recordReview(s, props.round, newReview(all)))
                replace(all)
              })
            }}
          >
            전체 {rows.length}개로 다시 비교
          </button>
        </div>
      )}
      <PickSession key={visible.map((e) => e.c.id).join(',')} {...props} rows={visible} />
    </>
  )
}
const labels: Record<PairChoice, string> = {
  left: '왼쪽',
  right: '오른쪽',
  both: '둘 다',
  neither: '둘 다 아님',
  skip: '보류',
}
function PickSession({ round, close, generate, decide, rows }: Props & { rows: Entry[] }) {
  const app = useApp()
  const s = app.project!.state
  const ids = rows.map((v) => v.c.id)
  const [initial] = useState(() => newReview(ids))
  const [note, type] = useState('')
  const [reviewing, showScore] = useState(false)
  const [reset, resetting] = useState(false)
  const [picked, select] = useState<string[]>()
  const [mobileSide, slide] = useState(0)
  const [picking, pick] = useState('')
  const [condition, copyAsPin] = useState<string>()
  const compact = useNarrow('(max-width:780px)')
  const [width, resize] = useState(0)
  const [stage, mode] = useState('default')
  const [busy, wait] = useState(false)
  const review = round.pairReview && stillCurrent(round.pairReview, ids) ? round.pairReview : initial
  const pairs = pairOrder(review.ids)
  const index = review.answers.length
  const current = pairs[index]
  const finished = !current || reviewing
  const scores = reviewScores(review)
  const selected = picked ?? scores.filter((x) => x.leading).map((x) => x.id)
  const entry = (id: string) => rows.find((v) => v.c.id === id)!
  const initialLetter = (id: string) =>
    String.fromCharCode(65 + round.candidates.findIndex((c) => c.id === id))
  const html = !!current?.every((id) => entry(id).a.files['index.html'])
  function storeReview(next: PairReview, nextNote = '') {
    if (busy) return
    wait(true)
    type(nextNote)
    select(undefined)
    showScore(false)
    pick('')
    slide(0)
    app.safe(async () => {
      try {
        await app.update((state) => recordReview(state, round, next))
      } finally {
        wait(false)
      }
    })
  }
  function approve() {
    const text = condition?.trim()
    if (!text || busy) return
    wait(true)
    app.safe(async () => {
      try {
        await app.update((state) => {
          if (state.active !== round.id) throw new Error('탐색이 바뀌었습니다.')
          if (state.pins.some((v) => !v.element && v.value === text))
            throw new Error('이미 고정한 조건입니다.')
          return pin(state, { label: '요구사항', value: text })
        })
        copyAsPin(undefined)
        app.notify('이 탐색의 조건에 고정했습니다.')
      } finally {
        wait(false)
      }
    })
  }
  function vote(choice: PairChoice) {
    if (current && !busy) storeReview(answerPair(review, choice, note))
  }
  const prior = review.answers.at(-1)
  function undo() {
    if (prior) storeReview({ ...review, answers: review.answers.slice(0, -1) }, prior.note)
  }
  function apply(next: 'use' | 'mix' | 'decide') {
    if (!selected.length || busy || !selected.every((id) => entry(id))) return
    wait(true)
    app.safe(async () => {
      try {
        await app.update({ selection: selected })
        close()
        if (next === 'mix') generate({ action: 'mix', parentIds: selected })
        if (next === 'decide' && selected.length === 1) decide(entry(selected[0]))
      } finally {
        wait(false)
      }
    })
  }
  function copy() {
    const text = [
      '# 둘씩 고르기',
      round.goal,
      ...scores.map(
        (row) =>
          initialLetter(row.id) +
          ' · ' +
          entry(row.id).a.title +
          ' — ' +
          row.seen +
          '회 중 ' +
          row.chosen +
          '회 선택',
      ),
      ...review.answers.map((answer, i) => {
        const [a, b] = pairs[i].map(initialLetter)
        return (
          a +
          ' / ' +
          b +
          ' → ' +
          (answer.choice === 'left' ? a : answer.choice === 'right' ? b : labels[answer.choice]) +
          (answer.note ? ' · ' + answer.note : '')
        )
      }),
    ].join('\n\n')
    app.safe(async () => {
      await navigator.clipboard.writeText(text)
      app.notify('비교 기록을 복사했습니다.')
    })
  }
  return (
    <section className="pair-picker" aria-label="둘씩 고르기">
      <div className="pair-top">
        <div className="pair-progress">
          <span aria-live="polite">{finished ? '비교 결과' : index + 1 + ' / ' + pairs.length}</span>
          <progress aria-label="비교 진행" value={index} max={pairs.length} />
          <span className="pair-blind">
            <EyeOff size={14} />
            모델 숨김
          </span>
        </div>
        <div className="inline">
          {prior && (
            <IconButton disabled={busy} onClick={undo} label="직전 선택 취소">
              <Undo2 size={16} />
            </IconButton>
          )}
          {prior && !finished && (
            <button className="ghost small" onClick={() => showScore(true)}>
              <ListChecks size={16} />
              중간 결과
            </button>
          )}
          {finished && (
            <IconButton label="비교 기록 복사" onClick={copy}>
              <Copy size={16} />
            </IconButton>
          )}
          <IconButton label="둘씩 고르기 닫기" onClick={close}>
            <X size={18} />
          </IconButton>
        </div>
      </div>
      {!finished ? (
        <>
          <div className="pair-intro">
            <div>
              <h2>어느 쪽을 더 발전시키고 싶나요?</h2>
              <p className="truncate">{round.change || round.goal}</p>
            </div>
            {html && (
              <div className="pair-sizes">
                <select
                  className="flat-select"
                  aria-label="두 시안 크기"
                  value={width}
                  onChange={(e) => resize(Number(e.target.value))}
                >
                  <option value={0}>맞춤</option>
                  <option value={1440}>PC</option>
                  <option value={768}>태블릿</option>
                  <option value={390}>모바일</option>
                </select>
                <select
                  aria-label="두 시안 상태"
                  className="flat-select"
                  value={stage}
                  onChange={(e) => mode(e.target.value)}
                >
                  <option value="default">기본</option>
                  <option value="empty">빈 상태</option>
                  <option value="loading">로딩</option>
                  <option value="error">오류</option>
                  <option value="long">긴 글</option>
                </select>
              </div>
            )}
          </div>
          {compact && (
            <div className="pair-switch">
              {current.map((id, i) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={mobileSide === i}
                  onClick={() => {
                    pick('')
                    slide(i)
                  }}
                >
                  {i + 1}번 보기
                </button>
              ))}
            </div>
          )}
          <div className="pair-stage">
            {current.map((id, i) => {
              const { c, a } = entry(id)
              return (
                <article key={id} hidden={compact && i !== mobileSide} className="pair-card">
                  <header>
                    <b>{i + 1}</b>
                    <span className="truncate">{picking === id ? '고정할 요소를 눌러 주세요' : a.title}</span>
                    {a.files['index.html'] && (
                      <button
                        type="button"
                        className="pair-pin"
                        disabled={busy}
                        aria-label={i + 1 + '번 화면 요소 고정'}
                        aria-pressed={picking === id}
                        onClick={() => pick(picking === id ? '' : id)}
                      >
                        {picking === id ? <MousePointer2 size={15} /> : <Pin size={14} />}
                        {picking === id ? '취소' : '요소 고정'}
                      </button>
                    )}
                  </header>
                  {a.files['index.html'] ? (
                    <PreviewFrame
                      html={a.files['index.html']}
                      width={width}
                      state={stage}
                      pick={picking === id}
                      onPick={(element) => {
                        if (picking !== id) return
                        pick('')
                        app.safe(async () => {
                          const pinned = s.pins.some(
                            (v) => v.element?.selector === element.selector && v.value === element.selector,
                          )
                          await app.update((state) =>
                            pin(state, {
                              candidateId: id,
                              element,
                              label: '화면 요소',
                              value: element.selector,
                            }),
                          )
                          app.notify(pinned ? '고정을 해제했습니다.' : '화면 요소를 고정했습니다.')
                        })
                      }}
                    />
                  ) : (
                    <DocumentView
                      artifact={a}
                      state={s}
                      pin={(part) =>
                        app.safe(() => app.update((state) => pin(state, { ...part, candidateId: c.id })))
                      }
                    />
                  )}
                </article>
              )
            })}
          </div>
          <div className="pair-vote">
            <input
              type="text"
              aria-label="이번 비교 메모"
              value={note}
              maxLength={500}
              onChange={(e) => type(e.target.value)}
              placeholder="마음에 들거나 아쉬운 점을 적어 두세요. 선택 사항입니다."
            />
            <div>
              <button className="pair-action one" disabled={busy} onClick={() => vote('left')}>
                <ArrowLeft />
                1번 선택
              </button>
              <button disabled={busy} onClick={() => vote('both')}>
                <Heart />둘 다 좋아요
              </button>
              <button disabled={busy} onClick={() => vote('neither')}>
                <X />둘 다 아님
              </button>
              <button disabled={busy} onClick={() => vote('skip')}>
                보류
              </button>
              <button className="pair-action two" disabled={busy} onClick={() => vote('right')}>
                2번 선택
                <ArrowRight />
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="pair-wrap">
          <div className="pair-score">
            <span className="pair-badge">
              <ListChecks size={15} />
              {index} / {pairs.length} 비교 완료
            </span>
            <h2>{scores[0].chosen ? '계속 탐색할 결과를 골라 보세요.' : '마음에 드는 결과가 없었나요?'}</h2>
            <p>선택한 횟수 / 비교한 횟수입니다. 보류는 빼고 가장 많이 고른 후보에 표시했어요.</p>
            <div className="pair-ranks">
              {scores.map(({ id, chosen, seen }) => (
                <button
                  type="button"
                  className="pair-rank"
                  key={id}
                  aria-pressed={selected.includes(id)}
                  onClick={() =>
                    select(selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id])
                  }
                >
                  <i>{selected.includes(id) ? <Check size={15} /> : initialLetter(id)}</i>
                  <div>
                    <strong>
                      {initialLetter(id)} · {entry(id).a.title}
                    </strong>
                    <span className="pair-bar">
                      <span style={{ width: (seen ? (chosen / seen) * 100 : 0) + '%' }} />
                    </span>
                  </div>
                  <small>
                    {chosen} / {seen}회
                  </small>
                </button>
              ))}
            </div>
            <div className="pair-next">
              {current && (
                <button className="secondary small" onClick={() => showScore(false)}>
                  <ChevronLeft size={15} />
                  이어서 비교
                </button>
              )}
              <button
                className="secondary small"
                disabled={!selected.length || busy}
                onClick={() => apply('use')}
              >
                <Layers size={15} />
                선택 적용
              </button>
              {!selected.length ? (
                <button className="primary small" onClick={() => generate({ action: 'other' })}>
                  <Shuffle size={15} />
                  다른 방향 탐색
                </button>
              ) : selected.length === 1 ? (
                <button className="primary small" disabled={busy} onClick={() => apply('decide')}>
                  <Check size={15} />
                  확정 검토
                </button>
              ) : (
                <button className="primary small" disabled={busy} onClick={() => apply('mix')}>
                  <Merge size={15} />
                  조합 검토
                </button>
              )}
            </div>
            <details className="pair-records">
              <summary>비교별 선택과 메모</summary>
              {review.answers.map((answer, i) => {
                const [a, b] = pairs[i].map(initialLetter)
                return (
                  <div key={i}>
                    <span>
                      {a} / {b}
                    </span>
                    <strong>
                      {answer.choice === 'left' ? a : answer.choice === 'right' ? b : labels[answer.choice]}
                    </strong>
                    <div>
                      <p>{answer.note || '—'}</p>
                      {answer.note && (
                        <button className="textlink" onClick={() => copyAsPin(answer.note)}>
                          <Pin size={12} />
                          조건으로 검토
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </details>
            <button className="ghost small" onClick={() => resetting(true)}>
              <RefreshCcw size={15} />
              다시 비교
            </button>
          </div>
        </div>
      )}
      {condition !== undefined && (
        <Modal
          title="이번 탐색에 고정할까요?"
          description="확정한 문구만 다음 탐색에서 모델에 전달할 조건에 포함합니다. 원래 메모는 그대로 남습니다."
          close={() => {
            if (!busy) copyAsPin(undefined)
          }}
        >
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault()
              approve()
            }}
          >
            <label className="field">
              고정할 조건
              <textarea
                autoFocus
                rows={4}
                maxLength={3000}
                value={condition}
                onChange={(e) => copyAsPin(e.target.value)}
              />
            </label>
            <div className="row end">
              <button type="button" className="ghost" disabled={busy} onClick={() => copyAsPin(undefined)}>
                취소
              </button>
              <button className="primary" disabled={busy || !condition.trim()}>
                조건으로 고정
              </button>
            </div>
          </form>
        </Modal>
      )}
      {reset && (
        <Modal
          title="이 비교를 처음부터 다시 할까요?"
          description="지금까지의 비교 메모와 선택 기록만 지웁니다. 후보와 확정한 결정은 유지됩니다."
          close={() => resetting(false)}
        >
          <div className="row end">
            <button className="ghost" onClick={() => resetting(false)}>
              취소
            </button>
            <button
              className="primary"
              onClick={() => {
                resetting(false)
                storeReview(newReview(ids))
              }}
            >
              다시 비교
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
