import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  FileCheck2,
  GitBranch,
  Pin,
  Plus,
  RotateCcw,
  Sparkles,
  Zap,
} from 'lucide-react'
import type { Artifact } from '@idk/contracts/lite'
import { composeDiagram, extractMermaidBlocks, type DiagramBlock } from '@idk/engine/composition'
import { Busy, Modal, classNames, clean, failText, useLeaveWarning, useNarrow } from '../common.tsx'
import { askConfirm } from '../ConfirmDialog.tsx'
import { useApp } from '../state.tsx'
import { ui } from '../ui/primitives.tsx'

const DiagramView = lazy(() => import('../formats/DiagramView.tsx'))

export type DiagramMixerCandidate = {
  id: string
  label: string
  roundLabel?: string
  artifact: Artifact
}

type Props = {
  candidates: DiagramMixerCandidate[]
  roundId: string
  headerExtra?: ReactNode
  close: () => void
  review: () => void
}

const DIAGRAM_BYTE_LIMIT = 200_000

const BLOCK_KIND_LABELS: Record<DiagramBlock['kind'], string> = {
  header: '선언',
  subgraph: '그룹',
  section: '구간',
  block: '블록',
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export default function DiagramMixer({ candidates, roundId, headerExtra, close, review }: Props) {
  const app = useApp()
  const diagramCandidates = useMemo(
    () => candidates.filter((c) => Boolean(c.artifact.diagram?.code.trim())),
    [candidates],
  )
  const originalTitle = clean(app.project!.title, 100) + ' · 다이어그램 조합'
  const [title, setTitle] = useState(originalTitle)
  const [sourceIdx, setSourceIdx] = useState(0)
  const [code, setCode] = useState(() => diagramCandidates[0]?.artifact.diagram?.code.trim() ?? '')
  const [usedCandidateIds, setUsedCandidateIds] = useState<string[]>(() =>
    diagramCandidates[0] ? [diagramCandidates[0].id] : [],
  )
  const [mobileTab, setMobileTab] = useState<'blocks' | 'editor' | 'preview'>('blocks')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const compact = useNarrow('(max-width:920px)')

  const parsedCandidates = useMemo(
    () =>
      diagramCandidates.map((c) => {
        const rawCode = c.artifact.diagram?.code.trim() ?? ''
        return {
          ...c,
          rawCode,
          blocks: extractMermaidBlocks(rawCode),
        }
      }),
    [diagramCandidates],
  )

  const safeIdx = Math.min(sourceIdx, Math.max(0, parsedCandidates.length - 1))
  const activeCandidate = parsedCandidates[safeIdx]

  const initialCode = parsedCandidates[0]?.rawCode ?? ''
  const dirty = code !== initialCode || title !== originalTitle
  useLeaveWarning(dirty)

  const sentencePins = useMemo(
    () =>
      app
        .project!.state.pins.filter((p) => p.label === '문장')
        .map((p) => ({
          id: p.id,
          value: p.value,
          present:
            normalizeText(code).includes(normalizeText(p.value)) ||
            normalizeText(title).includes(normalizeText(p.value)),
        })),
    [app.project!.state.pins, code, title],
  )
  const missingPins = sentencePins.filter((p) => !p.present)

  const parentIds = useMemo(() => [...new Set(usedCandidateIds)], [usedCandidateIds])
  const byteSize = useMemo(() => new TextEncoder().encode(code).byteLength, [code])

  const canSave =
    !!title.trim() &&
    !!code.trim() &&
    parentIds.length >= 2 &&
    missingPins.length === 0 &&
    byteSize <= DIAGRAM_BYTE_LIMIT &&
    !busy

  function appendBlock(candidateId: string, blockCode: string, replaceAll = false) {
    if (busy) return
    setCode((prev) => {
      if (replaceAll || !prev.trim()) return blockCode
      return prev.trimEnd() + '\n\n' + blockCode
    })
    setUsedCandidateIds((prev) => (prev.includes(candidateId) ? prev : [...prev, candidateId]))
    setError('')
    editorRef.current?.focus()
  }

  function resetCode() {
    if (busy || !parsedCandidates[0]) return
    setCode(parsedCandidates[0].rawCode)
    setUsedCandidateIds([parsedCandidates[0].id])
    setError('')
  }

  async function requestClose() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: '다이어그램 조합 닫기',
        message: '조합 중인 다이어그램을 저장하지 않고 닫을까요?',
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
        message: '직접 조합 중인 다이어그램을 닫고 AI 조합을 검토할까요?',
        confirmLabel: '전환하기',
      }))
    ) {
      review()
    }
  }

  async function save() {
    if (!canSave) return
    setBusy(true)
    setError('')
    try {
      await app.update((s) => composeDiagram(s, app.jobs, roundId, title, code, parentIds, 'mermaid'))
      app.notify('새 다이어그램을 만들었습니다. 사용한 원문은 탐색 지도에서 다시 열 수 있습니다.')
      close()
    } catch (e) {
      setError(failText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="다이어그램 조합"
      wide
      close={() => void requestClose()}
      description="후보별 Mermaid 블록과 서브그래프를 골라 새 다이어그램을 조립합니다."
      contentClassName="w-[min(1160px,96vw)] h-[min(850px,92dvh)]"
      bodyClassName="flex flex-1 flex-col pb-2.5 max-[730px]:px-3.5"
      descriptionClassName="[@media(max-height:500px)]:hidden"
      footer={
        <div className="flex-none border-t border-line px-3 py-2.5 min-[731px]:px-6 min-[731px]:pt-3.5 min-[731px]:pb-5">
          {error && (
            <p role="alert" className="mb-2 text-[13px] font-medium break-words text-error">
              {error}
            </p>
          )}
          <div className="flex min-w-0 items-center justify-between gap-2.5">
            <button
              type="button"
              className="ghost small max-[730px]:gap-1 max-[730px]:px-2"
              disabled={busy}
              onClick={() => void requestReview()}
            >
              <Sparkles size={15} />
              AI 조합 검토
            </button>
            <button
              type="button"
              className="primary max-[730px]:gap-1 max-[730px]:px-3 max-[730px]:text-[13px]"
              disabled={!canSave}
              onClick={() => void save()}
            >
              <FileCheck2 size={16} />새 다이어그램 만들기
            </button>
          </div>
        </div>
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
        <div className="flex flex-none flex-wrap items-end gap-2.5">
          <label className="field flex-1 min-w-[200px]">
            새 다이어그램 제목
            <input
              maxLength={240}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                setError('')
              }}
              disabled={busy}
            />
          </label>
          <span className={classNames(ui.pillBase, ui.pillGood, 'h-9 self-end px-3')}>
            <Zap size={13} />
            모델 호출 없음 · 즉시 조합
          </span>
        </div>

        {headerExtra}

        {sentencePins.length > 0 && (
          <div className="flex flex-none flex-wrap items-center gap-2 rounded-md border border-line bg-soft px-3 py-2 text-xs">
            <span className="inline-flex items-center gap-1 font-semibold text-ink">
              <Pin size={13} className="text-accent" />
              고정 문장 확인 ({sentencePins.length - missingPins.length}/{sentencePins.length})
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {sentencePins.map((p) => (
                <span
                  key={p.id}
                  className={classNames(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                    p.present
                      ? 'border-good/30 bg-good-bg text-good'
                      : 'border-caution/40 bg-caution-bg text-caution',
                  )}
                >
                  {p.present ? <CheckCircle2 size={11} /> : <CircleAlert size={11} />}
                  {clean(p.value, 28)}
                </span>
              ))}
            </div>
          </div>
        )}

        {compact && (
          <div className="seg flex-none">
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'blocks'}
              onClick={() => setMobileTab('blocks')}
            >
              블록 선택
            </button>
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'editor'}
              onClick={() => setMobileTab('editor')}
            >
              코드 편집
            </button>
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'preview'}
              onClick={() => setMobileTab('preview')}
            >
              미리보기
            </button>
          </div>
        )}

        <div className="grid min-h-[260px] flex-1 grid-cols-1 gap-3 min-[921px]:grid-cols-[260px_minmax(0,1fr)_minmax(0,1.1fr)]">
          {/* Source Diagram Blocks */}
          {(!compact || mobileTab === 'blocks') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="원문 다이어그램 블록"
            >
              <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-line p-2">
                {parsedCandidates.map((c, i) => {
                  const used = parentIds.includes(c.id)
                  return (
                    <button
                      key={c.id}
                      type="button"
                      aria-pressed={i === safeIdx}
                      title={c.roundLabel ? `${c.roundLabel} · ${c.artifact.title}` : c.artifact.title}
                      className={classNames(
                        'inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-sm border px-2 text-xs font-bold transition-colors',
                        i === safeIdx
                          ? 'border-transparent bg-accent text-surface'
                          : used
                            ? 'border-accent-edge bg-accent-soft text-link'
                            : 'border-line bg-panel text-body hover:border-edge-strong',
                      )}
                      onClick={() => setSourceIdx(i)}
                    >
                      {c.label}
                    </button>
                  )
                })}
              </div>
              <div className="min-h-0 flex-1 space-y-1.5 overflow-auto overscroll-contain p-2 [scrollbar-width:thin]">
                {activeCandidate && (
                  <button
                    type="button"
                    disabled={busy}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-dashed border-accent-edge bg-accent-soft/60 px-2.5 py-2 text-left text-xs font-semibold text-link transition-colors hover:bg-accent-soft"
                    onClick={() => appendBlock(activeCandidate.id, activeCandidate.rawCode, true)}
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <GitBranch size={13} className="shrink-0" />
                      {activeCandidate.label} 전체로 시작
                    </span>
                    <Plus size={13} className="shrink-0" />
                  </button>
                )}
                {activeCandidate?.blocks.map((block) => (
                  <button
                    key={block.id}
                    type="button"
                    disabled={busy}
                    className="flex w-full min-w-0 items-start justify-between gap-2 rounded-md border border-line bg-panel px-2.5 py-2 text-left transition-colors hover:border-accent hover:shadow-card"
                    onClick={() => appendBlock(activeCandidate.id, block.code)}
                  >
                    <div className="min-w-0 flex-1">
                      <span className="inline-block rounded-xs bg-inset px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                        {BLOCK_KIND_LABELS[block.kind]}
                      </span>
                      <strong className="mt-1 block truncate text-xs font-semibold text-ink">
                        {block.label}
                      </strong>
                      <pre className="mt-1 max-h-12 overflow-hidden font-mono text-[10px] leading-snug text-muted whitespace-pre-wrap">
                        {block.code.slice(0, 120)}
                      </pre>
                    </div>
                    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-xs bg-accent-soft text-xs font-bold text-link">
                      <Plus size={14} />
                    </span>
                  </button>
                ))}
                {!activeCandidate?.blocks.length && (
                  <p className="p-3 text-center text-xs text-muted">추출된 다이어그램 블록이 없습니다.</p>
                )}
              </div>
            </section>
          )}

          {/* Live Mermaid Code Editor */}
          {(!compact || mobileTab === 'editor') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel"
              aria-label="다이어그램 코드 편집"
            >
              <div className="flex flex-none items-center justify-between gap-2 border-b border-line bg-soft px-3 py-1.5">
                <strong className="text-xs font-semibold text-ink">Mermaid 코드</strong>
                <button
                  type="button"
                  disabled={busy}
                  className="inline-flex items-center gap-1 rounded-xs px-2 py-1 text-[11px] font-medium text-muted hover:bg-surface-hover hover:text-ink"
                  onClick={resetCode}
                >
                  <RotateCcw size={12} />
                  초기화
                </button>
              </div>
              <textarea
                ref={editorRef}
                aria-label="조합할 Mermaid 코드"
                spellCheck={false}
                disabled={busy}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value)
                  setError('')
                }}
                className="min-h-0 flex-1 resize-none border-0 bg-surface p-3 font-mono text-xs leading-relaxed text-ink focus-visible:outline-none [tab-size:2]"
                placeholder="왼쪽에서 블록을 추가하거나 Mermaid 코드를 직접 편집하세요."
              />
            </section>
          )}

          {/* Live Sandboxed Preview */}
          {(!compact || mobileTab === 'preview') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel"
              aria-label="실시간 다이어그램 미리보기"
            >
              <div className="flex flex-none items-center justify-between gap-2 border-b border-line bg-soft px-3 py-1.5">
                <strong className="text-xs font-semibold text-ink">실시간 격리 미리보기</strong>
                <span className="text-[11px] text-muted">샌드박스 렌더링</span>
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-2">
                {code.trim() ? (
                  <Suspense fallback={<Busy text="다이어그램을 그리는 중…" />}>
                    <DiagramView
                      artifact={{
                        title,
                        summary: '',
                        markdown: '',
                        parts: [],
                        files: {},
                        sources: [],
                        diagram: { kind: 'mermaid', code },
                      }}
                      state={app.project!.state}
                      pin={() => {}}
                    />
                  </Suspense>
                ) : (
                  <p className="p-6 text-center text-xs text-muted">
                    Mermaid 코드를 입력하면 실시간 미리보기가 표시됩니다.
                  </p>
                )}
              </div>
            </section>
          )}
        </div>

        <div
          className="flex min-w-0 flex-none flex-wrap items-center justify-between gap-2 text-xs text-muted"
          role="status"
        >
          <span>
            {parentIds.length < 2
              ? '두 개 이상의 원문에서 블록을 추가하세요.'
              : missingPins.length > 0
                ? `고정 문장 ${missingPins.length}개가 누락됐습니다.`
                : `원문 ${parentIds.length}개 참조 중`}
          </span>
          <span
            className={classNames('tabular-nums', byteSize > DIAGRAM_BYTE_LIMIT && 'font-medium text-error')}
          >
            {(byteSize / 1024).toFixed(1)} KB{byteSize > DIAGRAM_BYTE_LIMIT ? ' / 최대 200KB' : ''}
          </span>
        </div>
      </div>
    </Modal>
  )
}
