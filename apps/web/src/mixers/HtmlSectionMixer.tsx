import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CircleAlert,
  FileCheck2,
  GripVertical,
  Layers,
  Monitor,
  Palette,
  Pin,
  Plus,
  Smartphone,
  Sparkles,
  Tablet,
  Trash2,
  Zap,
} from 'lucide-react'
import type { Artifact } from '@idk/contracts'
import {
  composeHtml,
  extractCssTokenBlock,
  extractHtmlSections,
  fileSizeLimit,
  type HtmlSection,
} from '@idk/engine/composition'
import { Modal, IconButton, useLeaveWarning, useNarrow, clean, failText, classNames } from '../common.tsx'
import { askConfirm } from '../ConfirmDialog.tsx'
import { PreviewFrame } from '../Preview.tsx'
import { useApp } from '../state.tsx'
import { ui } from '../ui/primitives.tsx'

export type HtmlMixerCandidate = {
  id: string
  label: string
  roundLabel?: string
  artifact: Artifact
}

type Props = {
  candidates: HtmlMixerCandidate[]
  roundId: string
  headerExtra?: ReactNode
  close: () => void
  review: () => void
}

type SelectedSection = {
  key: string
  candidateId: string
  candidateLabel: string
  roundLabel?: string
  section: HtmlSection
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/** Read <style> CSS, non-empty inline <script> blocks, and fallback body HTML via a detached document (never mounted). */
function readDetachedHtml(html: string): { styles: string[]; scripts: string[]; bodyHtml: string } {
  const doc = document.implementation.createHTMLDocument('')
  doc.documentElement.innerHTML = html
  const styles: string[] = []
  doc.querySelectorAll('style').forEach((node) => {
    const css = (node.textContent ?? '').replace(/<\/style/gi, '<\\/style').trim()
    if (css) styles.push(css)
  })
  const scripts: string[] = []
  doc.querySelectorAll('script').forEach((node) => {
    if (node.hasAttribute('src')) return
    const type = (node.getAttribute('type') ?? '').trim().toLowerCase()
    if (type && type !== 'text/javascript' && type !== 'application/javascript' && type !== 'module') return
    const js = (node.textContent ?? '').replace(/<\/script/gi, '<\\/script').trim()
    if (js) scripts.push(js)
  })
  return { styles, scripts, bodyHtml: doc.body?.innerHTML?.trim() ?? '' }
}

function extractSwatches(tokenBlock?: string): string[] {
  if (!tokenBlock) return []
  const matches = tokenBlock.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|rgba?\([^)]+\)/g)
  if (!matches) return []
  return [...new Set(matches)].slice(0, 5)
}

export default function HtmlSectionMixer({ candidates, roundId, headerExtra, close, review }: Props) {
  const app = useApp()
  const htmlCandidates = useMemo(
    () => candidates.filter((c) => Boolean(c.artifact.files['index.html'])),
    [candidates],
  )
  const originalTitle = clean(app.project!.title, 100) + ' · 화면 조합'
  const [title, setTitle] = useState(originalTitle)
  const [sourceIdx, setSourceIdx] = useState(0)
  const [selected, setSelected] = useState<SelectedSection[]>([])
  const [includeScripts, setIncludeScripts] = useState(false)
  const [previewWidth, setPreviewWidth] = useState(0)
  const [mobileTab, setMobileTab] = useState<'sections' | 'order' | 'preview'>('sections')
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const seq = useRef(0)
  const compact = useNarrow('(max-width:920px)')

  const parsedCandidates = useMemo(() => {
    return htmlCandidates.map((c) => {
      const rawHtml = c.artifact.files['index.html']
      const extracted = extractHtmlSections(rawHtml)
      const detached = readDetachedHtml(rawHtml)
      const sections: HtmlSection[] = extracted.length
        ? extracted
        : detached.bodyHtml
          ? [{ id: 'body-1', label: '전체 화면 본문', html: detached.bodyHtml, tag: 'body' }]
          : []
      const tokenBlock = extractCssTokenBlock(rawHtml)
      const swatches = extractSwatches(tokenBlock)
      return {
        ...c,
        sections,
        styles: detached.styles,
        scripts: detached.scripts,
        tokenBlock,
        swatches,
      }
    })
  }, [htmlCandidates])

  const [themeCandidateId, setThemeCandidateId] = useState<string>(
    () => parsedCandidates.find((c) => Boolean(c.tokenBlock))?.id ?? parsedCandidates[0]?.id ?? '',
  )

  const dirty = selected.length > 0 || title !== originalTitle
  useLeaveWarning(dirty)

  const elementPins = useMemo(
    () => app.project!.state.pins.filter((p) => Boolean(p.element) || p.label === '문장'),
    [app.project!.state.pins],
  )

  const safeIdx = Math.min(sourceIdx, Math.max(0, parsedCandidates.length - 1))
  const activeCandidate = parsedCandidates[safeIdx]

  const effectiveTheme = useMemo(
    () => parsedCandidates.find((c) => c.id === themeCandidateId),
    [parsedCandidates, themeCandidateId],
  )

  const parentIds = useMemo(() => {
    const ids = new Set<string>()
    for (const item of selected) ids.add(item.candidateId)
    if (selected.length > 0 && effectiveTheme?.tokenBlock) ids.add(effectiveTheme.id)
    return [...ids]
  }, [selected, effectiveTheme])

  const selectedHasScripts = useMemo(() => {
    const pickedIds = new Set(selected.map((s) => s.candidateId))
    return parsedCandidates.some((c) => pickedIds.has(c.id) && c.scripts.length > 0)
  }, [selected, parsedCandidates])

  const assembledHtml = useMemo(() => {
    const styleChunks: string[] = []
    const scriptChunks: string[] = []
    const addedCandidates = new Set<string>()
    for (const item of selected) {
      if (addedCandidates.has(item.candidateId)) continue
      addedCandidates.add(item.candidateId)
      const src = parsedCandidates.find((c) => c.id === item.candidateId)
      if (src) {
        styleChunks.push(...src.styles)
        if (includeScripts && src.scripts.length) {
          scriptChunks.push(...src.scripts)
        }
      }
    }
    if (effectiveTheme?.tokenBlock) {
      styleChunks.push(effectiveTheme.tokenBlock)
    }
    const body = selected.length
      ? selected.map((s) => s.section.html).join('\n')
      : '<main style="font-family:system-ui,sans-serif;padding:48px 24px;text-align:center;color:#686675"><p>왼쪽에서 화면 섹션을 추가하면 이곳에 실시간으로 조립됩니다.</p></main>'
    const scriptBlock = scriptChunks.length
      ? `\n<script>\n${scriptChunks.map((js) => `try {\n${js}\n} catch (e) { console.warn('idk-mixer-script:', e); }`).join('\n')}\n</script>`
      : ''
    return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title.trim() || '화면 조합')}</title>
<style>
${styleChunks.join('\n\n')}
</style>
</head>
<body>
${body}${scriptBlock}
</body>
</html>`
  }, [selected, parsedCandidates, effectiveTheme, title, includeScripts])

  const pinChecklist = useMemo(() => {
    if (!elementPins.length) return []
    const doc = document.implementation.createHTMLDocument('')
    doc.documentElement.innerHTML = assembledHtml
    doc.querySelectorAll('script,style,noscript,template').forEach((n) => {
      n.remove()
    })
    const visibleText = (doc.body?.textContent ?? '').replace(/\s+/g, ' ').trim()
    return elementPins.map((p) => {
      if (p.element) {
        const isHtmlFile = /\.html?$/i.test(p.element.file)
        if (!isHtmlFile) return { pin: p, present: true, kind: 'element' as const }
        let matched = false
        try {
          matched = Boolean(doc.querySelector(p.element.selector.trim()))
        } catch {
          matched = false
        }
        return { pin: p, present: matched, kind: 'element' as const }
      }
      const needle = p.value.replace(/\s+/g, ' ').trim()
      return { pin: p, present: !needle || visibleText.includes(needle), kind: 'sentence' as const }
    })
  }, [elementPins, assembledHtml])

  const missingPinCount = pinChecklist.filter((item) => !item.present).length
  const byteSize = useMemo(() => new TextEncoder().encode(assembledHtml).byteLength, [assembledHtml])

  const canSave =
    !!title.trim() &&
    selected.length >= 1 &&
    parentIds.length >= 2 &&
    missingPinCount === 0 &&
    byteSize <= fileSizeLimit &&
    !busy

  function addSection(candidate: (typeof parsedCandidates)[number], section: HtmlSection) {
    if (busy) return
    setSelected((prev) => [
      ...prev,
      {
        key: `${candidate.id}/${section.id}/${++seq.current}`,
        candidateId: candidate.id,
        candidateLabel: candidate.label,
        roundLabel: candidate.roundLabel,
        section,
      },
    ])
    setError('')
  }

  function moveSection(i: number, delta: number) {
    const next = selected.slice()
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setSelected(next)
    setError('')
  }

  function reorderSection(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= selected.length || to >= selected.length) return
    const next = selected.slice()
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setSelected(next)
    setError('')
  }

  async function requestClose() {
    if (busy) return
    if (
      !dirty ||
      (await askConfirm({
        title: '화면 조합 닫기',
        message: '조합 중인 화면을 저장하지 않고 닫을까요?',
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
        message: '직접 조합 중인 화면을 닫고 AI 조합을 검토할까요?',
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
      await app.update((s) => composeHtml(s, app.jobs, roundId, title, assembledHtml, parentIds))
      app.notify('새 화면 시안을 만들었습니다. 사용한 원문은 탐색 지도에서 다시 열 수 있습니다.')
      close()
    } catch (e) {
      setError(failText(e))
    } finally {
      setBusy(false)
    }
  }

  const tokenCandidates = parsedCandidates.filter((c) => Boolean(c.tokenBlock))

  return (
    <Modal
      title="화면 섹션 조합"
      wide
      close={() => void requestClose()}
      description="후보별 CSS 테마 토큰과 시맨틱 섹션을 골라 새 화면 시안을 조립합니다."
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
              <FileCheck2 size={16} />새 화면 만들기
            </button>
          </div>
        </div>
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
        <div className="flex flex-none flex-wrap items-end gap-2.5">
          <label className="field flex-1 min-w-[200px]">
            새 화면 제목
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

        {/* CSS Token Theme Picker */}
        <div className="flex flex-none flex-wrap items-center gap-2 rounded-md border border-line bg-soft px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1 font-semibold text-ink">
            <Palette size={14} className="text-accent" />
            CSS 테마 토큰
          </span>
          {tokenCandidates.length ? (
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="radiogroup"
              aria-label="테마 토큰 선택"
            >
              {tokenCandidates.map((c) => {
                const active = effectiveTheme?.id === c.id
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={classNames(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors',
                      active
                        ? 'border-accent bg-accent-soft text-link'
                        : 'border-edge bg-panel text-body hover:border-edge-strong hover:text-ink',
                    )}
                    onClick={() => setThemeCandidateId(c.id)}
                  >
                    <span>
                      {c.roundLabel ? `${c.roundLabel} ` : ''}
                      {c.label} 테마
                    </span>
                    {c.swatches.length > 0 && (
                      <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                        {c.swatches.map((hex, i) => (
                          <i
                            key={i}
                            className="inline-block h-2.5 w-2.5 rounded-full border border-black/15"
                            style={{ background: hex }}
                          />
                        ))}
                      </span>
                    )}
                  </button>
                )
              })}
              <button
                type="button"
                role="radio"
                aria-checked={!effectiveTheme}
                className={classNames(
                  'inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  !effectiveTheme
                    ? 'border-accent bg-accent-soft text-link'
                    : 'border-edge bg-panel text-muted hover:text-ink',
                )}
                onClick={() => setThemeCandidateId('')}
              >
                토큰 덮어쓰기 안 함
              </button>
            </div>
          ) : (
            <span className="text-muted">추출된 :root CSS 토큰이 없어 각 섹션 기본 스타일을 유지합니다.</span>
          )}
        </div>

        {pinChecklist.length > 0 && (
          <div className="flex flex-none flex-wrap items-center gap-2 rounded-md border border-line bg-soft px-3 py-2 text-xs">
            <span className="inline-flex items-center gap-1 font-semibold text-ink">
              <Pin size={13} className="shrink-0 text-accent" />
              고정 조건 실시간 확인 ({pinChecklist.length - missingPinCount}/{pinChecklist.length})
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {pinChecklist.map(({ pin, present, kind }) => (
                <span
                  key={pin.id}
                  title={kind === 'element' ? pin.element?.selector : pin.value}
                  className={classNames(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                    present
                      ? 'border-good/30 bg-good-bg text-good'
                      : 'border-caution/40 bg-caution-bg text-caution',
                  )}
                >
                  {present ? <CheckCircle2 size={11} /> : <CircleAlert size={11} />}
                  {kind === 'element' ? `${pin.label} · ${clean(pin.value, 22)}` : clean(pin.value, 26)}
                </span>
              ))}
            </div>
          </div>
        )}

        {selectedHasScripts && (
          <div className="flex flex-none flex-wrap items-center justify-between gap-2 rounded-md border border-caution/35 bg-caution-bg/70 px-3 py-2 text-xs text-ink">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <AlertTriangle size={14} className="shrink-0 text-caution" />
              원문 HTML에 인터랙션 &lt;script&gt;가 있습니다. 기본 조합에서는 충돌 방지를 위해 제외됩니다.
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-ink">
              <input
                type="checkbox"
                className="h-4 w-4 accent-accent cursor-pointer"
                checked={includeScripts}
                disabled={busy}
                onChange={(e) => setIncludeScripts(e.target.checked)}
              />
              선택한 후보의 스크립트 함께 포함
            </label>
          </div>
        )}

        {compact && (
          <div className="seg flex-none">
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'sections'}
              onClick={() => setMobileTab('sections')}
            >
              섹션 선택
            </button>
            <button
              type="button"
              className="flex-1"
              aria-pressed={mobileTab === 'order'}
              onClick={() => setMobileTab('order')}
            >
              순서 ({selected.length})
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

        <div className="grid min-h-[260px] flex-1 grid-cols-1 gap-3 min-[921px]:grid-cols-[250px_250px_minmax(0,1fr)]">
          {/* Source Sections */}
          {(!compact || mobileTab === 'sections') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="원문 섹션 목록"
            >
              <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-line p-2">
                {parsedCandidates.map((c, i) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={i === safeIdx}
                    title={c.roundLabel ? `${c.roundLabel} · ${c.artifact.title}` : c.artifact.title}
                    className="inline-flex h-7 min-w-7 items-center justify-center rounded-sm border border-line bg-panel px-2 text-xs font-bold text-body transition-colors hover:border-edge-strong aria-pressed:border-transparent aria-pressed:bg-accent aria-pressed:text-surface"
                    onClick={() => setSourceIdx(i)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <div className="min-h-0 flex-1 space-y-1.5 overflow-auto overscroll-contain p-2 [scrollbar-width:thin]">
                {activeCandidate?.sections.map((sec) => {
                  const count = selected.filter(
                    (item) => item.candidateId === activeCandidate.id && item.section.id === sec.id,
                  ).length
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      disabled={busy}
                      className="flex w-full min-w-0 items-center justify-between gap-2 rounded-md border border-line bg-panel px-2.5 py-2 text-left transition-colors hover:border-accent hover:shadow-card"
                      onClick={() => addSection(activeCandidate, sec)}
                    >
                      <div className="min-w-0 flex-1">
                        <span className="inline-block rounded-xs bg-inset px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted">
                          &lt;{sec.tag}&gt;
                        </span>
                        <strong className="mt-1 block truncate text-xs font-semibold text-ink">
                          {sec.label}
                        </strong>
                      </div>
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-xs bg-accent-soft text-xs font-bold text-link">
                        {count > 0 ? count : <Plus size={14} />}
                      </span>
                    </button>
                  )
                })}
                {!activeCandidate?.sections.length && (
                  <p className="p-3 text-center text-xs text-muted">추출된 HTML 섹션이 없습니다.</p>
                )}
              </div>
            </section>
          )}

          {/* Selected Order */}
          {(!compact || mobileTab === 'order') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-soft"
              aria-label="선택한 섹션 순서"
            >
              <div className="flex flex-none items-center justify-between border-b border-line px-3 py-2 text-xs font-semibold text-ink">
                <span className="inline-flex items-center gap-1.5">
                  <Layers size={13} className="text-accent" />
                  조합 순서 ({selected.length})
                </span>
                {selected.length > 0 && (
                  <button
                    type="button"
                    className="text-[11px] font-medium text-muted hover:text-error"
                    onClick={() => setSelected([])}
                  >
                    비우기
                  </button>
                )}
              </div>
              <div className="min-h-0 flex-1 space-y-1.5 overflow-auto overscroll-contain p-2 [scrollbar-width:thin]">
                {selected.map((item, idx) => (
                  // biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop section row has keyboard up/down reorder buttons inside
                  <div
                    key={item.key}
                    draggable={!busy}
                    onDragStart={(e) => {
                      setDragIdx(idx)
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/plain', String(idx))
                    }}
                    onDragOver={(e) => {
                      if (dragIdx === null) return
                      e.preventDefault()
                      if (dragOverIdx !== idx) setDragOverIdx(idx)
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      const from = dragIdx ?? Number(e.dataTransfer.getData('text/plain'))
                      if (Number.isInteger(from)) reorderSection(from, idx)
                      setDragIdx(null)
                      setDragOverIdx(null)
                    }}
                    onDragEnd={() => {
                      setDragIdx(null)
                      setDragOverIdx(null)
                    }}
                    className={classNames(
                      'flex items-center gap-1.5 rounded-md border bg-panel p-2 shadow-card transition-colors',
                      dragOverIdx === idx && dragIdx !== idx
                        ? 'border-accent ring-2 ring-accent/25'
                        : 'border-line',
                      dragIdx === idx && 'opacity-55',
                    )}
                  >
                    <GripVertical size={13} className="shrink-0 cursor-grab text-muted" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 text-[10px] font-semibold text-muted">
                        <span className="text-link">
                          {item.roundLabel ? `${item.roundLabel} ` : ''}
                          {item.candidateLabel}
                        </span>
                        <span>·</span>
                        <span className="font-mono">&lt;{item.section.tag}&gt;</span>
                      </div>
                      <strong className="block truncate text-xs font-semibold text-ink">
                        {item.section.label}
                      </strong>
                    </div>
                    <div className="flex shrink-0 items-center">
                      <IconButton
                        label={`${idx + 1}번 섹션 위로`}
                        className="!h-6 !w-6 !min-h-6 !min-w-6"
                        disabled={idx === 0 || busy}
                        onClick={() => moveSection(idx, -1)}
                      >
                        <ArrowUp size={12} />
                      </IconButton>
                      <IconButton
                        label={`${idx + 1}번 섹션 아래로`}
                        className="!h-6 !w-6 !min-h-6 !min-w-6"
                        disabled={idx === selected.length - 1 || busy}
                        onClick={() => moveSection(idx, 1)}
                      >
                        <ArrowDown size={12} />
                      </IconButton>
                      <IconButton
                        label={`${idx + 1}번 섹션 제거`}
                        className="!h-6 !w-6 !min-h-6 !min-w-6"
                        disabled={busy}
                        onClick={() => setSelected((prev) => prev.filter((s) => s.key !== item.key))}
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    </div>
                  </div>
                ))}
                {!selected.length && (
                  <p className="p-4 text-center text-xs text-muted">왼쪽에서 섹션을 클릭해 추가하세요.</p>
                )}
              </div>
            </section>
          )}

          {/* Live Sandboxed Preview */}
          {(!compact || mobileTab === 'preview') && (
            <section
              className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel"
              aria-label="실시간 화면 미리보기"
            >
              <div className="flex flex-none items-center justify-between gap-2 border-b border-line bg-soft px-3 py-1.5">
                <strong className="text-xs font-semibold text-ink">실시간 격리 미리보기</strong>
                <div className="flex items-center gap-0.5">
                  {(
                    [
                      [0, '맞춤', null],
                      [1280, 'PC', Monitor],
                      [768, '태블릿', Tablet],
                      [390, '모바일', Smartphone],
                    ] as const
                  ).map(([w, label, Icon]) => (
                    <button
                      key={w}
                      type="button"
                      aria-pressed={previewWidth === w}
                      className={classNames(
                        'inline-flex items-center gap-1 rounded-xs px-2 py-1 text-[11px] font-semibold transition-colors',
                        previewWidth === w
                          ? 'bg-accent-soft text-link'
                          : 'text-muted hover:bg-surface-hover hover:text-ink',
                      )}
                      onClick={() => setPreviewWidth(w)}
                    >
                      {Icon && <Icon size={12} />}
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <PreviewFrame html={assembledHtml} width={previewWidth} />
            </section>
          )}
        </div>

        <div
          className="flex min-w-0 flex-none flex-wrap items-center justify-between gap-2 text-xs text-muted"
          role="status"
        >
          <span>
            {parentIds.length < 2
              ? '두 개 이상의 원문에서 섹션 또는 테마를 선택하세요.'
              : missingPinCount > 0
                ? `고정 조건 ${missingPinCount}개가 현재 조합에 포함되지 않았습니다.`
                : `원문 ${parentIds.length}개 · 섹션 ${selected.length}개`}
          </span>
          <span className={classNames('tabular-nums', byteSize > fileSizeLimit && 'font-medium text-error')}>
            {(byteSize / 1024).toFixed(1)} KB{byteSize > fileSizeLimit ? ' / 최대 1.5MB' : ''}
          </span>
        </div>
      </div>
    </Modal>
  )
}
