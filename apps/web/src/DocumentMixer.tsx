import { useMemo, useState, useRef } from 'react'
import {
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
  Pin,
  Sparkles,
  FileCheck2,
  ArrowRight,
  GripVertical,
} from 'lucide-react'
import type { Artifact } from '@idk/contracts'
import { paragraphs, composeDocument, bodyLimit, type Piece } from '@idk/engine/composition'
import { Modal, IconButton, useLeaveWarning, useNarrow, clean, failText, classNames } from './common.tsx'
import { useApp } from './state.tsx'
import { Prose } from './Document.tsx'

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
      contentClassName="w-[min(1040px,95vw)] h-[min(810px,92dvh)]"
      bodyClassName="flex flex-1 flex-col pb-2.5 max-[730px]:px-3.5"
      descriptionClassName="[@media(max-height:500px)]:hidden"
      footer={
        <div className="flex-none border-t border-line px-3 py-2.5 min-[731px]:px-6 min-[731px]:pt-3.5 min-[731px]:pb-5 [@media(max-height:500px)]:py-1.5">
          {error && (
            <p role="alert" className="mb-2 text-[13px] font-medium break-words text-error">
              {error}
            </p>
          )}
          <div className="flex min-w-0 items-center justify-between gap-2.5">
            <button
              type="button"
              className="ghost small max-[730px]:gap-1 max-[730px]:px-2 max-[390px]:[&>svg]:hidden"
              disabled={busy}
              onClick={() => {
                if (!dirty || confirm('직접 조합 중인 초안을 닫고 원문으로 AI 조합을 검토할까요?')) review()
              }}
            >
              <Sparkles size={15} />
              AI 조합 검토
            </button>
            <button
              type="button"
              className="primary max-[730px]:gap-1 max-[730px]:px-3 max-[730px]:text-[13px] max-[390px]:[&>svg]:hidden"
              disabled={!canSave || busy}
              onClick={() => void save()}
            >
              <FileCheck2 size={16} />새 문서 만들기
            </button>
          </div>
        </div>
      }
    >
      <div className="mix-doc flex min-w-0 flex-1 flex-col gap-3">
        <label className="field flex-none">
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
          <details className="rounded-md border border-accent-edge/70 bg-accent-soft/60 px-3 py-2 text-[13px] text-link open:max-h-[96px] open:overflow-auto">
            <summary className="flex cursor-pointer items-center gap-1.5 font-semibold">
              <Pin size={13} />
              고정한 문장 {pins.length}개
            </summary>
            {pins.map((p) => (
              <p
                key={p.id}
                className="mt-1.5 max-h-[80px] overflow-auto border-l-2 border-accent-edge pl-2 break-words text-ink"
              >
                {p.value}
              </p>
            ))}
          </details>
        )}
        <div className="grid min-h-[270px] flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 min-[731px]:grid-cols-2">
          <div className="col-span-full flex min-w-0 items-center justify-between gap-2.5">
            <span className="hidden items-center gap-2 text-sm font-semibold text-ink min-[731px]:flex">
              원문 {sources.length}개 <ArrowRight size={14} className="text-muted" /> 문단을 눌러 추가
            </span>
            <div className="seg max-[730px]:flex-1 max-[730px]:justify-around">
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
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="원문에서 문단 고르기"
            >
              <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-line p-2.5 min-[731px]:flex-nowrap">
                {sources.map((v, i) => (
                  <button
                    type="button"
                    key={v.id}
                    title={v.artifact.title}
                    aria-label={v.letter + ' 원문'}
                    aria-pressed={i === index}
                    className="grid h-8 w-8 flex-none place-items-center rounded-[9px] border border-line bg-panel text-[13px] font-bold text-body transition-colors hover:border-edge-strong hover:text-ink aria-pressed:border-transparent aria-pressed:bg-accent aria-pressed:text-surface"
                    onClick={() => choose(i)}
                  >
                    {v.letter}
                  </button>
                ))}
                <strong className="ml-1 truncate text-sm font-semibold text-ink max-[730px]:basis-full">
                  {source.artifact.title}
                </strong>
              </div>
              <div
                className="min-h-0 flex-1 space-y-2 overflow-auto overscroll-contain p-2.5 [scrollbar-width:thin]"
                key={source.id}
              >
                {blocks.map((text, i) => {
                  const key = source.id + '/' + i
                  const pos = chosen.get(key)
                  return (
                    <button
                      key={key}
                      disabled={busy || !!pos}
                      type="button"
                      className={classNames(
                        'flex w-full items-start justify-between gap-2.5 rounded-[11px] border p-3 text-left text-sm leading-relaxed transition-colors',
                        pos
                          ? 'cursor-default border-accent-edge/60 bg-accent-soft text-muted disabled:opacity-100'
                          : 'border-line bg-panel text-ink hover:border-accent hover:shadow-card',
                      )}
                      onClick={() =>
                        add({ key, text, letter: source.letter, candidateId: source.id, ordinal: i + 1 })
                      }
                    >
                      <span className="sr-only">
                        {source.letter + ' 문단 ' + (i + 1) + (pos ? ' 선택됨' : ' 추가')}{' '}
                      </span>
                      <span className="max-h-[200px] overflow-auto break-words whitespace-pre-wrap [scrollbar-width:thin]">
                        {text}
                      </span>
                      <b
                        className={classNames(
                          'grid h-6 w-6 flex-none place-items-center rounded-sm text-xs font-bold text-link',
                          pos ? 'bg-panel' : 'bg-accent-soft',
                        )}
                      >
                        {pos ?? <Plus size={15} />}
                      </b>
                    </button>
                  )
                })}
              </div>
            </section>
          )}
          {(!compact || page !== 'sources') && (
            <section
              className="mix-result flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="조합한 문서"
            >
              {!pieces.length ? (
                <div className="flex h-full min-w-0 flex-col items-center justify-center gap-2 p-4 text-center">
                  <FileCheck2 size={24} className="text-accent" />
                  <strong className="text-[15px] font-semibold text-ink">여기에 새 문서가 만들어져요</strong>
                  <span className="text-[13px] text-muted">두 원문에서 한 문단씩 골라 보세요.</span>
                </div>
              ) : preview ? (
                <div className="paper min-h-0 w-full max-w-none flex-1 overflow-auto overscroll-contain bg-panel p-5 break-words [scrollbar-width:thin]">
                  <h1>{title}</h1>
                  <Prose text={pieces.map((b) => b.text).join('\n\n')} />
                </div>
              ) : (
                <div
                  className="min-h-0 flex-1 space-y-2 overflow-auto overscroll-contain p-2.5 [scrollbar-width:thin]"
                  ref={selected}
                >
                  {pieces.map((piece, i) => (
                    <div
                      className="rounded-[11px] border border-line bg-panel px-2.5 pt-2 pb-2.5 shadow-card transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15 hover:border-edge-strong"
                      key={piece.key}
                    >
                      <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
                        <strong className="flex items-center gap-1.5 text-[13px] font-bold text-link">
                          <GripVertical size={14} className="text-muted" aria-hidden />
                          <span className="grid h-5 w-5 place-items-center rounded-xs bg-accent-soft text-xs font-bold text-link">
                            {i + 1}
                          </span>
                          <span className="text-xs font-medium text-muted">
                            원문 {piece.letter} · {piece.ordinal}번
                          </span>
                        </strong>
                        <div className="inline gap-0.5">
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
                        className="block max-h-[220px] min-h-[54px] w-full resize-none border-0 bg-transparent p-1 text-base leading-relaxed text-ink [field-sizing:content] sm:text-sm"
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
        <div
          className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted min-[731px]:text-[13px]"
          role="status"
        >
          <span>
            {count < 2
              ? '원문을 두 개 이상 사용하세요.'
              : '원문 ' + count + '개 · 문단 ' + pieces.length + '개'}
          </span>
          <span className={classNames('tabular-nums', size > bodyLimit && 'font-medium text-error')}>
            {size.toLocaleString('ko-KR')}자{size > bodyLimit ? ' / 최대 30만 자' : ''}
          </span>
        </div>
      </div>
    </Modal>
  )
}
