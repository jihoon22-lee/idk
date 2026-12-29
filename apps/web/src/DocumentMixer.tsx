import { useMemo, useState, useRef, type ReactNode } from 'react'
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
  Code2,
  Eye,
  Pilcrow,
  Check,
  AlertCircle,
  ListChecks,
} from 'lucide-react'
import type { Artifact } from '@idk/contracts'
import { paragraphs, composeDocument, bodyLimit, type Piece } from '@idk/engine/composition'
import { Modal, IconButton, useLeaveWarning, useNarrow, clean, failText, classNames } from './common.tsx'
import { askConfirm } from './ConfirmDialog.tsx'
import { useApp } from './state.tsx'
import { Prose } from './Document.tsx'

export type SourceDocument = { id: string; letter: string; roundLabel?: string; artifact: Artifact }
type Block = Piece & { key: string; letter: string; roundLabel?: string; ordinal: number; custom?: boolean }
type Props = {
  roundId: string
  sources: SourceDocument[]
  headerExtra?: ReactNode
  close: () => void
  review: () => void
  saved?: () => void
}

function headingLevel(block: string): number {
  const firstLine = block.split('\n').find((line) => line.trim().length > 0) ?? ''
  if (/^\s*(`{3,}|~{3,})/.test(firstLine)) return 0
  const m = /^\s*(#{1,6})\s+\S/.exec(firstLine)
  return m ? m[1].length : 0
}

function sectionIndices(blocks: string[], start: number): number[] {
  const level = headingLevel(blocks[start] ?? '')
  if (!level) return [start]
  const indices = [start]
  for (let j = start + 1; j < blocks.length; j++) {
    const nextLevel = headingLevel(blocks[j])
    if (nextLevel > 0 && nextLevel <= level) break
    indices.push(j)
  }
  return indices
}

/** Extract Markdown reference link definitions `[id]: url ...` outside fenced code blocks */
function extractReferenceDefs(markdown: string): Map<string, string> {
  const defs = new Map<string, string>()
  let inFence = false
  for (const line of markdown.split('\n')) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^\s{0,3}\[([^\]]+)\]:\s+\S+.*$/.exec(line)
    if (m) {
      const id = m[1].trim().replace(/\s+/g, ' ').toLowerCase()
      if (!defs.has(id)) defs.set(id, line.trimEnd())
    }
  }
  return defs
}

/** Find reference link IDs referenced in markdown text */
function findUsedReferences(markdown: string): Set<string> {
  const used = new Set<string>()
  const stripped = markdown.replace(/(^|\n)[ \t]*(`{3,}|~{3,})[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '\n')
  const fullRef = /\[[^\]]+\]\[([^\]]+)\]/g
  let m: RegExpExecArray | null
  while ((m = fullRef.exec(stripped)) !== null) {
    used.add(m[1].trim().replace(/\s+/g, ' ').toLowerCase())
  }
  const collapsedOrShortcut = /\[([^\]]+)\](?:\[\])?(?!\(|:)/g
  while ((m = collapsedOrShortcut.exec(stripped)) !== null) {
    used.add(m[1].trim().replace(/\s+/g, ' ').toLowerCase())
  }
  return used
}

function normalizeDraftVisible(markdown: string): string {
  return markdown
    .replace(/^\s{0,3}\[[^\]]+\]:\s+\S+.*$/gm, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export default function DocumentMixer({ roundId, sources, headerExtra, close, review, saved }: Props) {
  const app = useApp()
  const originalTitle = clean(app.project!.title, 100) + ' · 조합'
  const [title, rename] = useState(originalTitle)
  const [index, choose] = useState(0)
  const [pieces, arrange] = useState<Block[]>([])
  const [page, view] = useState<'sources' | 'edit' | 'preview'>('sources')
  const [renderSources, setRenderSources] = useState(false)
  const [addingCustom, setAddingCustom] = useState(false)
  const [customText, setCustomText] = useState('')
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const customSeq = useRef(0)
  const compact = useNarrow('(max-width:730px)')
  const selected = useRef<HTMLDivElement>(null)
  const dirty = !!pieces.length || title !== originalTitle || !!customText.trim()
  useLeaveWarning(dirty)
  const safeIndex = Math.min(index, Math.max(0, sources.length - 1))
  const source = sources[safeIndex]
  const hasMultipleRounds = useMemo(
    () => new Set(sources.map((s) => s.roundLabel).filter(Boolean)).size > 1,
    [sources],
  )
  const blocks = useMemo(() => (source ? paragraphs(source.artifact) : []), [source])
  const pins = useMemo(
    () => app.project!.state.pins.filter((p) => p.label === '문장'),
    [app.project!.state.pins],
  )
  const pinValues = useMemo(() => pins.map((p) => p.value), [pins])

  const sourceRefDefs = useMemo(() => {
    const map = new Map<string, Map<string, string>>()
    for (const src of sources) {
      map.set(src.id, extractReferenceDefs(src.artifact.markdown))
    }
    return map
  }, [sources])

  const missingRefDefs = useMemo(() => {
    if (!pieces.length) return [] as { candidateId: string; line: string }[]
    const combined = pieces.map((b) => b.text).join('\n\n')
    const alreadyDefined = extractReferenceDefs(combined)
    const used = findUsedReferences(combined)
    if (!used.size) return [] as { candidateId: string; line: string }[]
    const appended: { candidateId: string; line: string }[] = []
    const addedKeys = new Set<string>()
    const contributingIds = [...new Set(pieces.filter((b) => !b.custom).map((b) => b.candidateId))]
    for (const cid of contributingIds) {
      const defs = sourceRefDefs.get(cid)
      if (!defs) continue
      for (const id of used) {
        if (alreadyDefined.has(id) || addedKeys.has(id)) continue
        const defLine = defs.get(id)
        if (defLine) {
          addedKeys.add(id)
          appended.push({ candidateId: cid, line: defLine })
        }
      }
    }
    return appended
  }, [pieces, sourceRefDefs])

  const previewMarkdown = useMemo(() => {
    const parts = pieces.map((b) => b.text)
    if (missingRefDefs.length) parts.push(missingRefDefs.map((d) => d.line).join('\n'))
    return parts.join('\n\n')
  }, [pieces, missingRefDefs])

  const pinStatus = useMemo(() => {
    if (!pins.length) return { total: 0, included: 0, missing: [] as string[] }
    const normalized = normalizeDraftVisible(previewMarkdown)
    const rawNormalized = previewMarkdown.replace(/\s+/g, ' ').trim()
    const missing: string[] = []
    for (const p of pins) {
      const needle = p.value.replace(/\s+/g, ' ').trim()
      if (!needle) continue
      if (!normalized.includes(needle) && !rawNormalized.includes(needle)) missing.push(p.value)
    }
    return { total: pins.length, included: pins.length - missing.length, missing }
  }, [pins, previewMarkdown])

  const realSourceIds = useMemo(
    () => new Set(pieces.filter((b) => !b.custom && b.text.trim()).map((b) => b.candidateId)),
    [pieces],
  )
  const count = realSourceIds.size
  const size = previewMarkdown.length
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
  function toggleSection(startIndex: number) {
    if (busy) return
    const idxs = sectionIndices(blocks, startIndex)
    const keys = idxs.map((idx) => source.id + '/' + idx)
    const allChosen = keys.every((k) => chosen.has(k))
    if (allChosen) {
      const keySet = new Set(keys)
      change(pieces.filter((b) => !keySet.has(b.key)))
    } else {
      const toAdd: Block[] = []
      for (const idx of idxs) {
        const key = source.id + '/' + idx
        if (chosen.has(key)) continue
        toAdd.push({
          key,
          text: blocks[idx],
          letter: source.letter,
          roundLabel: source.roundLabel,
          candidateId: source.id,
          ordinal: idx + 1,
        })
      }
      if (toAdd.length) {
        change([...pieces, ...toAdd])
        view(compact ? 'sources' : 'edit')
        requestAnimationFrame(() => selected.current?.lastElementChild?.scrollIntoView({ block: 'nearest' }))
      }
    }
  }
  function addCustomBlock() {
    const raw = customText
    if (!raw.trim() || busy) return
    const key = 'custom/' + ++customSeq.current
    const block: Block = {
      key,
      text: raw,
      letter: '직접',
      candidateId: sources[0].id,
      ordinal: customSeq.current,
      custom: true,
    }
    change([...pieces, block])
    setCustomText('')
    setAddingCustom(false)
    view('edit')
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
  function reorder(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= pieces.length || to >= pieces.length) return
    const next = pieces.slice()
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    change(next)
  }
  async function requestClose() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: '문단 조합 닫기',
        message: '조합 중인 문서를 저장하지 않고 닫을까요?',
        confirmLabel: '저장하지 않고 닫기',
        danger: true,
      }))
    ) {
      close()
    }
  }
  async function requestReview() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: 'AI 조합 검토로 전환',
        message: '직접 조합 중인 초안을 닫고 원문으로 AI 조합을 검토할까요?',
        confirmLabel: '전환하기',
      }))
    ) {
      review()
    }
  }
  async function save() {
    if (!canSave || busy) return
    wait(true)
    try {
      const primarySourceId = [...realSourceIds][0]
      const payloadPieces: Piece[] = pieces.map((b) => ({
        candidateId: b.custom ? primarySourceId : b.candidateId,
        text: b.text,
      }))
      if (missingRefDefs.length) {
        payloadPieces.push({
          candidateId: missingRefDefs[0].candidateId,
          text: missingRefDefs.map((d) => d.line).join('\n'),
        })
      }
      await app.update((s) => composeDocument(s, app.jobs, roundId, title, payloadPieces))
      if (saved) saved()
      else {
        app.notify('새 문서를 만들었습니다. 사용한 원문은 탐색 지도에서 다시 열 수 있습니다.')
        close()
      }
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
      close={() => void requestClose()}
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
              onClick={() => void requestReview()}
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
        {headerExtra}
        {!!pins.length && (
          <details className="rounded-md border border-accent-edge/70 bg-accent-soft/60 px-3 py-2 text-[13px] text-link open:max-h-[96px] open:overflow-auto">
            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <Pin size={13} />
                고정한 문장 {pins.length}개
              </span>
              <span
                className={classNames(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                  pinStatus.missing.length === 0 ? 'bg-good-bg text-good' : 'bg-caution-bg text-caution',
                )}
                title={
                  pinStatus.missing.length === 0
                    ? '모든 고정 문장이 초안에 포함되었습니다.'
                    : '미포함 고정 문장:\n' + pinStatus.missing.map((m) => '• ' + clean(m, 80)).join('\n')
                }
              >
                {pinStatus.missing.length === 0 ? <Check size={12} /> : <AlertCircle size={12} />}
                고정 문장 {pinStatus.included}/{pinStatus.total} 포함
              </span>
            </summary>
            {pins.map((p) => {
              const missing = pinStatus.missing.includes(p.value)
              return (
                <p
                  key={p.id}
                  className={classNames(
                    'mt-1.5 max-h-[80px] overflow-auto border-l-2 pl-2 break-words',
                    missing ? 'border-caution text-ink' : 'border-good text-muted',
                  )}
                >
                  {p.value}
                </p>
              )
            })}
          </details>
        )}
        <div className="grid min-h-[270px] flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 min-[731px]:grid-cols-2">
          <div className="col-span-full flex min-w-0 flex-wrap items-center justify-between gap-2">
            <span className="hidden items-center gap-2 text-sm font-semibold text-ink min-[731px]:flex">
              원문 {sources.length}개 <ArrowRight size={14} className="text-muted" /> 문단을 눌러 추가
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 min-[731px]:flex-none">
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
              <button
                type="button"
                className="ghost small shrink-0 max-[390px]:px-2 max-[390px]:text-xs"
                disabled={busy}
                onClick={() => {
                  setAddingCustom((v) => !v)
                  view('edit')
                }}
              >
                <Pilcrow size={14} />
                직접 문단 추가
              </button>
            </div>
          </div>
          {(!compact || page === 'sources') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="원문에서 문단 고르기"
            >
              <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-line p-2.5">
                {sources.map((v, i) => (
                  <button
                    type="button"
                    key={v.id}
                    title={v.roundLabel ? `${v.roundLabel} · ${v.artifact.title}` : v.artifact.title}
                    aria-label={v.letter + ' 원문'}
                    aria-pressed={i === safeIndex}
                    className="inline-flex h-8 min-w-8 flex-none items-center justify-center rounded-[9px] border border-line bg-panel px-2 text-[13px] font-bold text-body transition-colors hover:border-edge-strong hover:text-ink aria-pressed:border-transparent aria-pressed:bg-accent aria-pressed:text-surface"
                    onClick={() => choose(i)}
                  >
                    {v.letter}
                  </button>
                ))}
                {hasMultipleRounds && source?.roundLabel && (
                  <span className="shrink-0 rounded-xs bg-inset px-1.5 py-0.5 text-[11px] font-semibold text-muted">
                    {source.roundLabel}
                  </span>
                )}
                <strong className="ml-1 min-w-0 flex-1 truncate text-sm font-semibold text-ink">
                  {source?.artifact.title}
                </strong>
                <div className="seg flex-none" role="group" aria-label="원문 표시 방식">
                  <button
                    type="button"
                    className="!min-h-7 !px-2 !text-xs"
                    aria-pressed={!renderSources}
                    onClick={() => setRenderSources(false)}
                  >
                    <Code2 size={13} />
                    원문 보기
                  </button>
                  <button
                    type="button"
                    className="!min-h-7 !px-2 !text-xs"
                    aria-pressed={renderSources}
                    onClick={() => setRenderSources(true)}
                  >
                    <Eye size={13} />
                    렌더링 보기
                  </button>
                </div>
              </div>
              <div
                className="min-h-0 flex-1 space-y-2 overflow-auto overscroll-contain p-2.5 [scrollbar-width:thin]"
                key={source?.id}
              >
                {blocks.map((text, i) => {
                  const key = source.id + '/' + i
                  const pos = chosen.get(key)
                  const secIndices = sectionIndices(blocks, i)
                  const isSectionHead = secIndices.length > 1
                  const sectionAllChosen =
                    isSectionHead && secIndices.every((idx) => chosen.has(source.id + '/' + idx))
                  return (
                    <div key={key} className="space-y-1">
                      {isSectionHead && (
                        <div className="flex items-center justify-end">
                          <button
                            type="button"
                            disabled={busy}
                            className="inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-semibold text-link transition-colors hover:bg-accent-soft"
                            onClick={() => toggleSection(i)}
                          >
                            <ListChecks size={12} />
                            {sectionAllChosen
                              ? `섹션 해제 (${secIndices.length}개)`
                              : `섹션 전체 선택 (${secIndices.length}개)`}
                          </button>
                        </div>
                      )}
                      <button
                        disabled={busy || !!pos}
                        type="button"
                        className={classNames(
                          'flex w-full items-start justify-between gap-2.5 rounded-[11px] border p-3 text-left text-sm leading-relaxed transition-colors',
                          pos
                            ? 'cursor-default border-accent-edge/60 bg-accent-soft text-muted disabled:opacity-100'
                            : 'border-line bg-panel text-ink hover:border-accent hover:shadow-card',
                        )}
                        onClick={() =>
                          add({
                            key,
                            text,
                            letter: source.letter,
                            roundLabel: source.roundLabel,
                            candidateId: source.id,
                            ordinal: i + 1,
                          })
                        }
                      >
                        <span className="sr-only">
                          {source.letter + ' 문단 ' + (i + 1) + (pos ? ' 선택됨' : ' 추가')}{' '}
                        </span>
                        {renderSources ? (
                          <div className="paper !m-0 !w-full max-h-[200px] min-w-0 flex-1 overflow-auto !p-0 !text-[13px] !leading-relaxed break-words [scrollbar-width:thin]">
                            <Prose text={text} pins={pinValues} />
                          </div>
                        ) : (
                          <span className="max-h-[200px] min-w-0 flex-1 overflow-auto break-words whitespace-pre-wrap [scrollbar-width:thin]">
                            {text}
                          </span>
                        )}
                        <b
                          className={classNames(
                            'grid h-6 w-6 flex-none place-items-center rounded-sm text-xs font-bold text-link',
                            pos ? 'bg-panel' : 'bg-accent-soft',
                          )}
                        >
                          {pos ?? <Plus size={15} />}
                        </b>
                      </button>
                    </div>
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
              {addingCustom && !preview && (
                <div className="flex-none border-b border-line bg-panel p-2.5">
                  <label className="flex flex-col gap-1.5 text-xs font-semibold text-ink">
                    새 문단 직접 작성 (Markdown)
                    <textarea
                      rows={3}
                      autoFocus
                      value={customText}
                      maxLength={bodyLimit}
                      placeholder="조합 문서에 추가할 연결 문단이나 소제목을 작성하세요."
                      className="w-full resize-y rounded-sm border border-edge bg-soft px-2.5 py-1.5 text-base font-normal text-ink sm:text-sm"
                      onChange={(e) => setCustomText(e.target.value)}
                    />
                  </label>
                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      className="ghost small"
                      onClick={() => {
                        setAddingCustom(false)
                        setCustomText('')
                      }}
                    >
                      취소
                    </button>
                    <button
                      type="button"
                      className="primary small"
                      disabled={!customText.trim() || busy}
                      onClick={addCustomBlock}
                    >
                      문단 삽입
                    </button>
                  </div>
                </div>
              )}
              {!pieces.length ? (
                <div className="flex h-full min-w-0 flex-col items-center justify-center gap-2 p-4 text-center">
                  <FileCheck2 size={24} className="text-accent" />
                  <strong className="text-[15px] font-semibold text-ink">여기에 새 문서가 만들어져요</strong>
                  <span className="text-[13px] text-muted">두 원문에서 한 문단씩 골라 보세요.</span>
                </div>
              ) : preview ? (
                <div className="paper min-h-0 w-full max-w-none flex-1 overflow-auto overscroll-contain bg-panel p-5 break-words [scrollbar-width:thin]">
                  <h1>{title}</h1>
                  <Prose text={previewMarkdown} pins={pinValues} />
                </div>
              ) : (
                <div
                  className="min-h-0 flex-1 space-y-2 overflow-auto overscroll-contain p-2.5 [scrollbar-width:thin]"
                  ref={selected}
                >
                  {pieces.map((piece, i) => (
                    // biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop card has keyboard up/down reorder buttons inside
                    <div
                      draggable={!busy}
                      onDragStart={(e) => {
                        if ((e.target as HTMLElement).tagName === 'TEXTAREA') {
                          e.preventDefault()
                          return
                        }
                        setDragIndex(i)
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('text/plain', String(i))
                      }}
                      onDragOver={(e) => {
                        if (dragIndex === null) return
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        if (dragOverIndex !== i) setDragOverIndex(i)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        const from = dragIndex ?? Number(e.dataTransfer.getData('text/plain'))
                        if (Number.isInteger(from)) reorder(from, i)
                        setDragIndex(null)
                        setDragOverIndex(null)
                      }}
                      onDragEnd={() => {
                        setDragIndex(null)
                        setDragOverIndex(null)
                      }}
                      className={classNames(
                        'rounded-[11px] border bg-panel px-2.5 pt-2 pb-2.5 shadow-card transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15 hover:border-edge-strong',
                        dragOverIndex === i && dragIndex !== i
                          ? 'border-accent ring-2 ring-accent/25'
                          : 'border-line',
                        dragIndex === i && 'opacity-55',
                      )}
                      key={piece.key}
                    >
                      <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
                        <strong
                          className="flex cursor-grab items-center gap-1.5 text-[13px] font-bold text-link active:cursor-grabbing"
                          title="드래그하여 순서 변경"
                        >
                          <GripVertical size={14} className="text-muted" aria-hidden />
                          <span className="grid h-5 w-5 place-items-center rounded-xs bg-accent-soft text-xs font-bold text-link">
                            {i + 1}
                          </span>
                          <span className="text-xs font-medium text-muted">
                            {piece.custom
                              ? '직접 작성'
                              : `${hasMultipleRounds && piece.roundLabel ? piece.roundLabel + ' · ' : ''}원문 ${piece.letter} · ${piece.ordinal}번`}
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
                  {!!missingRefDefs.length && (
                    <p className="rounded-sm border border-line bg-panel/70 px-2.5 py-1.5 text-xs text-muted">
                      참조 링크 정의 {missingRefDefs.length}개가 저장 시 자동으로 유지됩니다.
                    </p>
                  )}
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
