import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, RotateCcw } from 'lucide-react'
import sanitize from 'dompurify'
import type { Artifact, Candidate, Constraint, ElementPin } from '@idk/contracts'
import { byId, contentOf } from '@idk/engine'
import { Modal, clean, useLeaveWarning } from './common.tsx'
import { useApp } from './state.tsx'
import { PreviewFrame } from './Preview.tsx'
import type { Request } from './Composer.tsx'

type Inputs = { text?: string; color?: string; background?: string; radius?: number; component?: string }
type Props = {
  c: Candidate
  a: Artifact
  target: ElementPin
  close: () => void
  save: (a: Artifact, fromId?: string) => Promise<void>
  ask: (r: Request) => void
}
// Only return detached nodes. Never mount a candidate's markup in the host document.
function locate(html: string, selector: string) {
  if (!html || !selector || selector.length > 1200) return
  const detached = document.implementation.createHTMLDocument('')
  detached.documentElement.innerHTML = html
  try {
    const matches = detached.querySelectorAll(selector)
    const node = matches[0]
    if (
      matches.length === 1 &&
      node instanceof HTMLElement &&
      detached.body.contains(node) &&
      node !== detached.body &&
      !['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'NOSCRIPT'].includes(node.tagName)
    )
      return node
  } catch {}
}
const canType = (n?: HTMLElement) =>
  !!n &&
  !n.childElementCount &&
  !['VIDEO', 'IMG', 'INPUT', 'TEXTAREA', 'EMBED', 'CANVAS', 'SVG', 'BR', 'HR', 'SOURCE', 'LINK'].includes(
    n.tagName,
  )

function applyScreenChanges(html: string, selector: string, form: Inputs, piece?: Constraint) {
  const node = locate(html, selector)
  if (!node) return
  const doc = node.ownerDocument
  if (piece?.element) {
    // Copy structure and inline styles only. The receiving candidate keeps its scripts.
    const fragment = sanitize.sanitize(piece.element.html, {
      RETURN_DOM_FRAGMENT: true,
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'link', 'meta', 'base'],
      FORBID_ATTR: ['src', 'srcset', 'action', 'formaction', 'href', 'autofocus'],
    })
    if (!fragment) return
    const element = fragment.firstElementChild
    if (!element || fragment.childElementCount !== 1) return
    node.replaceWith(doc.importNode(element, true))
  } else {
    if (form.text !== undefined && canType(node)) node.textContent = form.text
    if (form.color) node.style.setProperty('color', form.color, 'important')
    if (form.background) node.style.setProperty('background-color', form.background, 'important')
    if (form.radius !== undefined) node.style.setProperty('border-radius', form.radius + 'px', 'important')
  }
  return '<!doctype html>\n' + doc.documentElement.outerHTML
}

export default function ScreenEditor({ c, a, target, save, ask, close }: Props) {
  const app = useApp()
  const s = app.project!.state
  const html = a.files[target.file]
  const [form, set] = useState<Inputs>({})
  const [debouncedForm, setDebouncedForm] = useState<Inputs>(form)
  const [note, request] = useState('')
  const [pending, saving] = useState(false)
  const reference = useMemo(() => locate(html, target.selector), [html, target.selector])
  const hits = useMemo(
    () =>
      s.pins.filter((p) => {
        if (!p.element || p.element.file !== target.file || !reference) return false
        try {
          const el = reference.ownerDocument.querySelector(p.element.selector)
          return !!el && (reference.contains(el) || el.contains(reference))
        } catch {
          return false
        }
      }),
    [s.pins, target.file, reference],
  )
  const components = useMemo(
    () => s.pins.filter((p) => !!p.element && p.candidateId && p.candidateId !== c.id),
    [s.pins, c.id],
  )
  const piece = components.find((p) => p.id === form.component)
  const debouncedPiece = components.find((p) => p.id === debouncedForm.component)
  const formText = canType(reference) ? (reference!.textContent ?? '') : ''

  useEffect(() => {
    if (form.component !== debouncedForm.component || !Object.keys(form).length) {
      setDebouncedForm(form)
      return
    }
    const timer = window.setTimeout(() => setDebouncedForm(form), 120)
    return () => window.clearTimeout(timer)
  }, [form, debouncedForm.component])

  const modified = useMemo(() => {
    if (!reference || hits.length) return
    return applyScreenChanges(html, target.selector, debouncedForm, debouncedPiece)
  }, [debouncedForm, target.selector, reference, hits.length, debouncedPiece, html])
  const isChanged = Object.keys(form).length > 0
  const dirty = isChanged || !!note.trim()
  useLeaveWarning(dirty)
  const unavailable = !reference
    ? '실행 중에 만들어진 요소이거나 같은 요소가 여러 개입니다. AI에게 이 부분을 지정해 요청할 수 있습니다.'
    : hits.length
      ? '고정한 요소가 이 영역에 포함되어 있습니다. 먼저 고정을 해제하세요.'
      : ''
  const send = () => {
    const extra = piece
      ? '다른 후보에서 고정한 이 요소를 동작과 함께 연결해 줘. ' + piece.label + ' ' + piece.value
      : ''
    const change = [
      '수정할 요소 ' + target.selector,
      '대상 요소를 제외한 구조와 동작을 유지해 줘.',
      extra,
      note.trim(),
    ]
      .filter(Boolean)
      .join('\n')
    close()
    ask({
      action: piece ? 'mix' : 'branch',
      parentIds: piece?.candidateId ? [c.id, piece.candidateId] : [c.id],
      text: change,
      format: 'prototype',
    })
  }
  return (
    <Modal
      title="화면 일부 수정"
      wide
      close={() => {
        if (!pending && (!dirty || confirm('수정한 화면과 요청을 저장하지 않고 닫을까요?'))) close()
      }}
    >
      <div className="form-stack">
        <p className="sub">
          선택한 요소　<code>{clean(target.selector, 95)}</code>
        </p>
        {unavailable ? (
          <div className="notice">{unavailable}</div>
        ) : (
          <>
            {!!components.length && (
              <label className="field">
                다른 시안의 요소 가져오기
                <select
                  value={form.component ?? ''}
                  onChange={(e) => set(e.target.value ? { component: e.target.value } : {})}
                >
                  <option value="">현재 요소 직접 수정</option>
                  {components.map((p) => {
                    const src = byId(s, p.candidateId)
                    return (
                      <option key={p.id} value={p.id}>
                        {src ? contentOf(src, app.jobs)?.title : '이전 시안'} · {clean(p.value, 48)}
                      </option>
                    )
                  })}
                </select>
              </label>
            )}
            {piece ? (
              <p className="notice">
                요소 구조를 복사하고 이 화면의 스타일을 적용합니다. 동작과 원래 스타일도 옮기려면 아래에서 AI
                조합을 요청하세요.
              </p>
            ) : (
              <>
                {canType(reference) && (
                  <label className="field">
                    표시할 문구
                    <input
                      maxLength={3000}
                      value={form.text ?? formText}
                      onChange={(e) => set({ ...form, text: e.target.value })}
                    />
                  </label>
                )}
                <div className="screen-props">
                  <label>
                    글자색
                    <input
                      type="color"
                      value={form.color ?? '#22212b'}
                      onChange={(e) => set({ ...form, color: e.target.value })}
                    />
                  </label>
                  <label>
                    배경색
                    <input
                      type="color"
                      value={form.background ?? '#ffffff'}
                      onChange={(e) => set({ ...form, background: e.target.value })}
                    />
                  </label>
                  <label>
                    모서리{' '}
                    <input
                      type="range"
                      min={0}
                      max={64}
                      value={form.radius ?? 0}
                      onChange={(e) => set({ ...form, radius: Number(e.target.value) })}
                    />
                    {form.radius ?? '–'} px
                  </label>
                </div>
              </>
            )}
            {modified ? (
              <div className="edit-screen-preview">
                <PreviewFrame html={modified} />
              </div>
            ) : (
              <div role="alert" className="notice">
                복사할 수 없는 요소입니다.
              </div>
            )}
            <div className="row">
              <button className="ghost small" onClick={() => set({})}>
                <RotateCcw size={14} />
                되돌리기
              </button>
              <button
                className="primary small"
                disabled={!modified || !isChanged || pending}
                onClick={() => {
                  const latest =
                    form === debouncedForm ? modified : applyScreenChanges(html, target.selector, form, piece)
                  if (!latest) return
                  saving(true)
                  app.safe(async () => {
                    try {
                      await save({ ...a, files: { ...a.files, [target.file]: latest } }, piece?.candidateId)
                      close()
                    } finally {
                      saving(false)
                    }
                  })
                }}
              >
                새 버전으로 저장
              </button>
            </div>
          </>
        )}
        {!hits.length && (
          <div className="inline screen-feedback">
            <input
              className="input"
              aria-label="부분 수정 요청"
              placeholder="이 부분을 AI로 바꾸려면 적어주세요."
              value={note}
              maxLength={12000}
              onChange={(e) => request(e.target.value)}
            />
            <button className="secondary small" disabled={!note.trim() && !piece} onClick={send}>
              {piece ? 'AI 조합' : 'AI 수정'}
              <ArrowRight size={14} />
            </button>
          </div>
        )}
      </div>
    </Modal>
  )
}
