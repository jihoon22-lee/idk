import { useMemo, useState, useRef } from 'react'
import { Plus, ArrowUp, ArrowDown, Trash2, Pin, Sparkles, FileCheck2, ArrowRight } from 'lucide-react'
import type { Artifact } from '@idk/contracts'
import { paragraphs, composeDocument, bodyLimit, type Piece } from '@idk/engine/composition'
import { Modal, IconButton, useLeaveWarning, useNarrow, clean, failText } from './common.tsx'
import { useApp } from './state.tsx'
import { Prose } from './Document.tsx'
import './mixer.css'

export type SourceDocument = { id: string; letter: string; artifact: Artifact }
type Block = Piece & { key: string; letter: string; ordinal: number }
type Props = {
  roundId: string
  sources: SourceDocument[]
  close: () => void
  review: () => void
  saved: () => void
}

export default function DocumentMixer({ roundId, sources, close, review, saved }: Props) {
  const app = useApp()
  const originalTitle = clean(app.project!.title, 100) + ' · 조합'
  const [title, rename] = useState(originalTitle)
  const [index, choose] = useState(0)
  const [pieces, arrange] = useState<Block[]>([])
  const [page, view] = useState<'sources' | 'edit' | 'preview'>('sources')
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const compact = useNarrow('(max-width:730px)')
  const selected = useRef<HTMLDivElement>(null)
  const dirty = !!pieces.length || title !== originalTitle
  useLeaveWarning(dirty)
  const source = sources[index]
  const blocks = useMemo(() => paragraphs(source.artifact), [source])
  const pins = app.project!.state.pins.filter((p) => p.label === '문장')
  const count = new Set(pieces.filter((b) => b.text.trim()).map((b) => b.candidateId)).size
  const size = pieces.reduce((sum, b) => sum + b.text.length, Math.max(0, pieces.length - 1) * 2)
  const chosen = new Map(pieces.map((b, i) => [b.key, i + 1]))
  const preview = page === 'preview'
  const canSave = !!title.trim() && count >= 2 && size <= bodyLimit && pieces.every((b) => !!b.text.trim())
  function change(next: Block[]) {
    arrange(next)
    warn('')
  }
  function add(block: Block) {
    if (chosen.has(block.key) || busy) return
    change([...pieces, block])
    view(compact ? 'sources' : 'edit')
    requestAnimationFrame(() => selected.current?.lastElementChild?.scrollIntoView({ block: 'nearest' }))
  }
  function move(i: number, delta: number) {
    const next = pieces.slice()
    next.splice(i + delta, 0, ...next.splice(i, 1))
    change(next)
    requestAnimationFrame(() => {
      const moved = selected.current?.children[i + delta]
      moved?.scrollIntoView({ block: 'nearest' })
      moved?.querySelector('textarea')?.focus({ preventScroll: true })
    })
  }
  function exit() {
    return !busy && (!dirty || confirm('조합 중인 문서를 저장하지 않고 닫을까요?'))
  }
  async function save() {
    if (!canSave || busy) return
    wait(true)
    try {
      await app.update((s) => composeDocument(s, app.jobs, roundId, title, pieces))
      saved()
    } catch (e) {
      warn(failText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="문단 조합"
      wide
      close={() => {
        if (exit()) close()
      }}
      description="원문에서 문단을 고르고 순서와 표현을 다듬으세요. 원문과 참고 자료는 남습니다."
      footer={
        <div className="mix-footer">
          {error && (
            <p role="alert" className="mix-error">
              {error}
            </p>
          )}
          <div className="mix-row">
            <button
              type="button"
              className="ghost small"
              disabled={busy}
              onClick={() => {
                if (!dirty || confirm('직접 조합 중인 초안을 닫고 원문으로 AI 조합을 검토할까요?')) review()
              }}
            >
              <Sparkles size={15} />
              AI 조합 검토
            </button>
            <button className="primary" disabled={!canSave || busy} onClick={() => void save()}>
              <FileCheck2 size={16} />새 문서 만들기
            </button>
          </div>
        </div>
      }
    >
      <div className="mix-doc">
        <label className="field">
          새 문서 제목
          <input
            maxLength={240}
            value={title}
            onChange={(e) => {
              rename(e.target.value)
              warn('')
            }}
            disabled={busy}
          />
        </label>
        {!!pins.length && (
          <details className="mix-fixed">
            <summary>
              <Pin size={13} />
              고정한 문장 {pins.length}개
            </summary>
            {pins.map((p) => (
              <p key={p.id}>{p.value}</p>
            ))}
          </details>
        )}
        <div className="mix-split">
          <div className="mix-row mix-top">
            <span className="mix-guide">
              원문 {sources.length}개 <ArrowRight size={14} /> 문단을 눌러 추가
            </span>
            <div className="seg">
              {compact && (
                <button type="button" aria-pressed={page === 'sources'} onClick={() => view('sources')}>
                  원문
                </button>
              )}
              <button
                type="button"
                aria-pressed={compact ? page === 'edit' : !preview}
                onClick={() => view('edit')}
              >
                조합 {pieces.length}
              </button>
              <button type="button" aria-pressed={preview} onClick={() => view('preview')}>
                미리보기
              </button>
            </div>
          </div>
          {(!compact || page === 'sources') && (
            <section className="mix-pane" aria-label="원문에서 문단 고르기">
              <div className="mix-tabs">
                {sources.map((v, i) => (
                  <button
                    type="button"
                    key={v.id}
                    title={v.artifact.title}
                    aria-label={v.letter + ' 원문'}
                    aria-pressed={i === index}
                    onClick={() => choose(i)}
                  >
                    {v.letter}
                  </button>
                ))}
                <strong className="truncate">{source.artifact.title}</strong>
              </div>
              <div className="mix-scroll" key={source.id}>
                {blocks.map((text, i) => {
                  const key = source.id + '/' + i,
                    pos = chosen.get(key)
                  return (
                    <button
                      key={key}
                      className="mix-source"
                      disabled={busy || !!pos}
                      type="button"
                      onClick={() =>
                        add({ key, text, letter: source.letter, candidateId: source.id, ordinal: i + 1 })
                      }
                    >
                      <span className="sr-only">
                        {source.letter + ' 문단 ' + (i + 1) + (pos ? ' 선택됨' : ' 추가')}{' '}
                      </span>
                      <span className="mix-text">{text}</span>
                      <b>{pos ?? <Plus size={16} />}</b>
                    </button>
                  )
                })}
              </div>
            </section>
          )}
          {(!compact || page !== 'sources') && (
            <section className="mix-pane mix-result" aria-label="조합한 문서">
              {!pieces.length ? (
                <div className="mix-blank">
                  <FileCheck2 size={24} />
                  <strong>여기에 새 문서가 만들어져요</strong>
                  <span>두 원문에서 한 문단씩 골라 보세요.</span>
                </div>
              ) : preview ? (
                <div className="mix-scroll paper">
                  <h1>{title}</h1>
                  <Prose text={pieces.map((b) => b.text).join('\n\n')} />
                </div>
              ) : (
                <div className="mix-scroll mix-stack" ref={selected}>
                  {pieces.map((piece, i) => (
                    <div className="mix-block" key={piece.key}>
                      <div className="mix-row">
                        <strong>
                          {i + 1}
                          <span>
                            원문 {piece.letter} · {piece.ordinal}번
                          </span>
                        </strong>
                        <div className="inline">
                          <IconButton
                            label={i + 1 + '번 문단 위로'}
                            disabled={!i || busy}
                            onClick={() => move(i, -1)}
                          >
                            <ArrowUp size={15} />
                          </IconButton>
                          <IconButton
                            label={i + 1 + '번 문단 아래로'}
                            disabled={i === pieces.length - 1 || busy}
                            onClick={() => move(i, 1)}
                          >
                            <ArrowDown size={15} />
                          </IconButton>
                          <IconButton
                            label={i + 1 + '번 문단 빼기'}
                            disabled={busy}
                            onClick={() => change(pieces.filter((b) => b.key !== piece.key))}
                          >
                            <Trash2 size={15} />
                          </IconButton>
                        </div>
                      </div>
                      <textarea
                        rows={3}
                        spellCheck={false}
                        aria-label={i + 1 + '번 문단 내용'}
                        disabled={busy}
                        value={piece.text}
                        maxLength={bodyLimit}
                        onChange={(e) =>
                          change(pieces.map((b, j) => (j === i ? { ...b, text: e.target.value } : b)))
                        }
                      />
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
        <div className="mix-status" role="status">
          <span>
            {count < 2
              ? '원문을 두 개 이상 사용하세요.'
              : '원문 ' + count + '개 · 문단 ' + pieces.length + '개'}
          </span>
          <span className={size > bodyLimit ? 'mix-error' : ''}>
            {size.toLocaleString('ko-KR')}자{size > bodyLimit ? ' / 최대 30만 자' : ''}
          </span>
        </div>
      </div>
    </Modal>
  )
}
