import { useEffect, useMemo, useState } from 'react'
import { AlignCenter, AlignLeft, AlignRight, ArrowRight, EyeOff, RotateCcw } from 'lucide-react'
import sanitize from 'dompurify'
import type { Artifact, Candidate, Constraint, ElementPin } from '@idk/contracts'
import { byId, contentOf } from '@idk/engine'
import { Modal, clean, useLeaveWarning, classNames } from './common.tsx'
import { askConfirm } from './ConfirmDialog.tsx'
import { useApp } from './state.tsx'
import { PreviewFrame } from './Preview.tsx'
import type { Request } from './Composer.tsx'
import { btn, ui } from './ui/primitives.tsx'

type TextAlign = 'left' | 'center' | 'right'
type Inputs = {
  text?: string
  color?: string
  background?: string
  radius?: number
  fontSize?: number
  fontWeight?: string
  padding?: number
  textAlign?: TextAlign
  hidden?: boolean
  component?: string
}
type ReadStyles = {
  color: string
  background: string
  radius?: number
  fontSize?: number
  fontWeight: string
  padding?: number
  textAlign?: TextAlign
  hidden: boolean
  importantProps: Set<string>
}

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
  return undefined
}

const NON_TEXT_TAGS = new Set([
  'VIDEO',
  'AUDIO',
  'IMG',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'EMBED',
  'CANVAS',
  'SVG',
  'BR',
  'HR',
  'SOURCE',
  'LINK',
  'IFRAME',
])

const ICON_TAGS = new Set(['SVG', 'I', 'IMG'])

function isIconElement(el: Element): boolean {
  if (ICON_TAGS.has(el.tagName)) return true
  if (
    el.tagName === 'SPAN' &&
    el.childElementCount > 0 &&
    Array.from(el.children).every((c) => ICON_TAGS.has(c.tagName))
  ) {
    return !(el.textContent ?? '').trim()
  }
  return false
}

function isSimpleLabelSpan(el: Element): boolean {
  return el.tagName === 'SPAN' && el.childElementCount === 0
}

function canType(n?: HTMLElement): boolean {
  if (!n || NON_TEXT_TAGS.has(n.tagName)) return false
  if (!n.childElementCount) return true
  const children = Array.from(n.children)
  const hasIcons = children.some(isIconElement)
  const allIconOrLabel = children.every((c) => isIconElement(c) || isSimpleLabelSpan(c))
  if (!hasIcons || !allIconOrLabel) return false
  const labelSpans = children.filter((c) => !isIconElement(c) && isSimpleLabelSpan(c))
  if (labelSpans.length > 1) return false
  const directText = Array.from(n.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent ?? '')
    .join('')
    .trim()
  return Boolean(directText || labelSpans.length === 1)
}

function readNodeText(node?: HTMLElement): string {
  if (!node || !canType(node)) return ''
  if (!node.childElementCount) return node.textContent ?? ''
  const directTexts = Array.from(node.childNodes).filter(
    (c) => c.nodeType === Node.TEXT_NODE && (c.textContent ?? '').trim().length > 0,
  )
  if (directTexts.length) {
    return directTexts.map((c) => (c.textContent ?? '').trim()).join(' ')
  }
  const labelSpan = Array.from(node.children).find((c) => !isIconElement(c) && isSimpleLabelSpan(c))
  return labelSpan?.textContent ?? ''
}

function writeNodeText(node: HTMLElement, text: string) {
  if (!node.childElementCount) {
    node.textContent = text
    return
  }
  const directTexts = Array.from(node.childNodes).filter(
    (c) => c.nodeType === Node.TEXT_NODE && (c.textContent ?? '').trim().length > 0,
  )
  if (directTexts.length) {
    const first = directTexts[0]
    const raw = first.textContent ?? ''
    const lead = /^\s+/.exec(raw)?.[0] ?? ''
    const trail = /\s+$/.exec(raw)?.[0] ?? ''
    first.textContent = lead + text + trail
    for (let i = 1; i < directTexts.length; i++) directTexts[i].textContent = ''
    return
  }
  const labelSpan = Array.from(node.children).find((c) => !isIconElement(c) && isSimpleLabelSpan(c))
  if (labelSpan) {
    labelSpan.textContent = text
    return
  }
  node.appendChild(node.ownerDocument.createTextNode(' ' + text))
}

const NAMED_COLORS: Record<string, string> = {
  white: '#ffffff',
  black: '#000000',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  gray: '#808080',
  grey: '#808080',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  navy: '#000080',
  teal: '#008080',
}

function toHexColor(value?: string): string | undefined {
  if (!value) return undefined
  const v = value.trim().toLowerCase()
  if (!v || v === 'transparent' || v === 'inherit' || v === 'initial' || v === 'currentcolor')
    return undefined
  if (NAMED_COLORS[v]) return NAMED_COLORS[v]
  if (/^#[0-9a-f]{6}$/.test(v)) return v
  if (/^#[0-9a-f]{3}$/.test(v)) return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v)
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]]
      .map((n) =>
        Math.max(0, Math.min(255, Number(n)))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
    return '#' + hex
  }
  return undefined
}

function parsePx(value?: string): number | undefined {
  if (!value) return undefined
  const first = value.trim().split(/\s+/)[0]
  if (!first) return undefined
  const px = /^(-?\d+(?:\.\d+)?)px$/i.exec(first)
  if (px) return Math.round(Number(px[1]))
  const rem = /^(-?\d+(?:\.\d+)?)rem$/i.exec(first)
  if (rem) return Math.round(Number(rem[1]) * 16)
  if (first === '0') return 0
  return undefined
}

function normalizeFontWeight(value?: string): string {
  if (!value) return ''
  const v = value.trim().toLowerCase()
  if (v === 'normal') return '400'
  if (v === 'bold') return '700'
  if (/^[1-9]00$/.test(v)) return v
  return ''
}

function readElementStyles(node?: HTMLElement): ReadStyles {
  const props = new Map<string, string>()
  const importantProps = new Set<string>()

  if (node) {
    const styleEls = Array.from(node.ownerDocument.querySelectorAll('style'))
    for (const styleEl of styleEls) {
      const css = (styleEl.textContent ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
      const ruleRe = /([^{}@]+)\{([^{}]+)\}/g
      let m: RegExpExecArray | null
      while ((m = ruleRe.exec(css)) !== null) {
        const selectors = m[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        let matched = false
        for (const sel of selectors) {
          if (sel.includes(':')) continue
          try {
            if (node.matches(sel)) {
              matched = true
              break
            }
          } catch {}
        }
        if (!matched) continue
        for (const decl of m[2].split(';')) {
          const colon = decl.indexOf(':')
          if (colon <= 0) continue
          const prop = decl.slice(0, colon).trim().toLowerCase()
          const rawVal = decl.slice(colon + 1).trim()
          const isImp = /!important\s*$/i.test(rawVal)
          const val = rawVal.replace(/!important\s*$/i, '').trim()
          if (!val) continue
          if (isImp) importantProps.add(prop)
          if (isImp || !importantProps.has(prop)) props.set(prop, val)
        }
      }
    }

    const inlineProps = [
      'color',
      'background-color',
      'background',
      'border-radius',
      'font-size',
      'font-weight',
      'padding',
      'text-align',
      'display',
    ]
    for (const prop of inlineProps) {
      const val = node.style.getPropertyValue(prop).trim()
      if (val) {
        props.set(prop, val)
        if (node.style.getPropertyPriority(prop) === 'important') importantProps.add(prop)
      }
    }
  }

  const alignRaw = props.get('text-align')?.trim().toLowerCase()
  const textAlign: TextAlign | undefined =
    alignRaw === 'left' || alignRaw === 'center' || alignRaw === 'right' ? alignRaw : undefined

  return {
    color: toHexColor(props.get('color')) ?? '#22212b',
    background: toHexColor(props.get('background-color') ?? props.get('background')) ?? '#ffffff',
    radius: parsePx(props.get('border-radius')),
    fontSize: parsePx(props.get('font-size')),
    fontWeight: normalizeFontWeight(props.get('font-weight')),
    padding: parsePx(props.get('padding')),
    textAlign,
    hidden: props.get('display')?.trim().toLowerCase() === 'none',
    importantProps,
  }
}

function setStyleClean(node: HTMLElement, prop: string, value: string, importantProps: Set<string>) {
  const needsImportant = importantProps.has(prop) || node.style.getPropertyPriority(prop) === 'important'
  node.style.setProperty(prop, value, needsImportant ? 'important' : '')
}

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
    const existing = readElementStyles(node)
    if (form.text !== undefined && canType(node)) writeNodeText(node, form.text)
    if (form.color) setStyleClean(node, 'color', form.color, existing.importantProps)
    if (form.background) setStyleClean(node, 'background-color', form.background, existing.importantProps)
    if (form.radius !== undefined)
      setStyleClean(node, 'border-radius', form.radius + 'px', existing.importantProps)
    if (form.fontSize !== undefined)
      setStyleClean(node, 'font-size', form.fontSize + 'px', existing.importantProps)
    if (form.fontWeight) setStyleClean(node, 'font-weight', form.fontWeight, existing.importantProps)
    if (form.padding !== undefined)
      setStyleClean(node, 'padding', form.padding + 'px', existing.importantProps)
    if (form.textAlign) setStyleClean(node, 'text-align', form.textAlign, existing.importantProps)
    if (form.hidden === true) {
      setStyleClean(node, 'display', 'none', existing.importantProps)
    } else if (form.hidden === false) {
      if (existing.hidden) setStyleClean(node, 'display', 'revert', existing.importantProps)
      else node.style.removeProperty('display')
    }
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
  const initialStyles = useMemo(() => readElementStyles(reference), [reference])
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
  const formText = readNodeText(reference)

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

  async function requestClose() {
    if (pending) return
    if (
      !dirty ||
      (await askConfirm({
        title: '화면 수정 닫기',
        message: '수정한 화면과 요청을 저장하지 않고 닫을까요?',
        confirmLabel: '저장하지 않고 닫기',
        danger: true,
      }))
    ) {
      close()
    }
  }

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

  const activeAlign = form.textAlign ?? initialStyles.textAlign
  const activeHidden = form.hidden ?? initialStyles.hidden

  return (
    <Modal title="화면 일부 수정" wide close={() => void requestClose()}>
      <div className="flex flex-col gap-4">
        <p className="text-[13px] text-muted">
          선택한 요소　
          <code className="rounded-xs border border-line bg-soft px-1.5 py-0.5 font-mono text-xs text-ink">
            {clean(target.selector, 95)}
          </code>
        </p>
        {unavailable ? (
          <div className={ui.notice}>{unavailable}</div>
        ) : (
          <>
            {!!components.length && (
              <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
                다른 시안의 요소 가져오기
                <select
                  className={ui.select + ' w-full font-normal'}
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
              <p className={ui.notice}>
                요소 구조를 복사하고 이 화면의 스타일을 적용합니다. 동작과 원래 스타일도 옮기려면 아래에서 AI
                조합을 요청하세요.
              </p>
            ) : (
              <>
                {canType(reference) && (
                  <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
                    표시할 문구
                    <input
                      className={ui.input + ' font-normal'}
                      maxLength={3000}
                      value={form.text ?? formText}
                      onChange={(e) => set({ ...form, text: e.target.value })}
                    />
                  </label>
                )}
                <div className="grid grid-cols-1 gap-3 rounded-md border border-line bg-soft/60 p-3 text-[13px] font-semibold text-ink sm:grid-cols-2">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <label className="flex items-center gap-2">
                      글자색
                      <input
                        type="color"
                        className="w-9 h-7 rounded-xs border border-edge bg-panel p-0.5 cursor-pointer"
                        value={form.color ?? initialStyles.color}
                        onChange={(e) => set({ ...form, color: e.target.value })}
                      />
                    </label>
                    <label className="flex items-center gap-2">
                      배경색
                      <input
                        type="color"
                        className="w-9 h-7 rounded-xs border border-edge bg-panel p-0.5 cursor-pointer"
                        value={form.background ?? initialStyles.background}
                        onChange={(e) => set({ ...form, background: e.target.value })}
                      />
                    </label>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>정렬</span>
                    <div className={ui.segTrack} role="group" aria-label="정렬">
                      {(
                        [
                          ['left', AlignLeft, '왼쪽 정렬'],
                          ['center', AlignCenter, '가운데 정렬'],
                          ['right', AlignRight, '오른쪽 정렬'],
                        ] as const
                      ).map(([val, Icon, label]) => (
                        <button
                          key={val}
                          type="button"
                          aria-label={label}
                          title={label}
                          aria-pressed={activeAlign === val}
                          className={ui.segItem + ' !min-h-7 !px-2'}
                          onClick={() => set({ ...form, textAlign: val })}
                        >
                          <Icon size={14} />
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="flex items-center justify-between gap-2">
                    <span>글자 크기</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        className="w-24 cursor-pointer accent-accent"
                        min={10}
                        max={72}
                        value={form.fontSize ?? initialStyles.fontSize ?? 16}
                        onChange={(e) => set({ ...form, fontSize: Number(e.target.value) })}
                      />
                      <span className="tabular-nums text-body font-medium min-w-10 text-right">
                        {form.fontSize ?? initialStyles.fontSize ?? '–'} px
                      </span>
                    </div>
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span>글자 굵기</span>
                    <select
                      className={ui.select + ' w-36 font-normal'}
                      value={form.fontWeight ?? initialStyles.fontWeight}
                      onChange={(e) => set({ ...form, fontWeight: e.target.value || undefined })}
                    >
                      <option value="">기본</option>
                      <option value="400">보통 (400)</option>
                      <option value="500">중간 (500)</option>
                      <option value="600">세미볼드 (600)</option>
                      <option value="700">굵게 (700)</option>
                      <option value="800">매우 굵게 (800)</option>
                    </select>
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span>안쪽 여백</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        className="w-24 cursor-pointer accent-accent"
                        min={0}
                        max={64}
                        value={form.padding ?? initialStyles.padding ?? 0}
                        onChange={(e) => set({ ...form, padding: Number(e.target.value) })}
                      />
                      <span className="tabular-nums text-body font-medium min-w-10 text-right">
                        {form.padding ?? initialStyles.padding ?? '–'} px
                      </span>
                    </div>
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span>모서리</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        className="w-24 cursor-pointer accent-accent"
                        min={0}
                        max={64}
                        value={form.radius ?? initialStyles.radius ?? 0}
                        onChange={(e) => set({ ...form, radius: Number(e.target.value) })}
                      />
                      <span className="tabular-nums text-body font-medium min-w-10 text-right">
                        {form.radius ?? initialStyles.radius ?? '–'} px
                      </span>
                    </div>
                  </label>
                  <div className="sm:col-span-2 flex items-center justify-between border-t border-line pt-2.5">
                    <span
                      id="screen-editor-hide-label"
                      className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink"
                    >
                      <EyeOff size={14} className="text-muted" aria-hidden="true" />
                      요소 숨기기
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-labelledby="screen-editor-hide-label"
                      aria-checked={activeHidden}
                      className={classNames(
                        'relative inline-flex h-6 w-10 items-center rounded-full transition-colors',
                        activeHidden ? 'bg-solid' : 'bg-control-edge',
                      )}
                      onClick={() => set({ ...form, hidden: !activeHidden })}
                    >
                      <span
                        className={classNames(
                          'inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform',
                          activeHidden ? 'translate-x-5' : 'translate-x-1',
                        )}
                      />
                    </button>
                  </div>
                </div>
              </>
            )}
            {modified ? (
              <div className="flex flex-col h-[clamp(160px,32dvh,400px)] overflow-hidden rounded-md border border-line">
                <PreviewFrame html={modified} />
              </div>
            ) : (
              <div role="alert" className={ui.noticeError}>
                복사할 수 없는 요소입니다.
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <button type="button" className={btn('ghost', 'sm')} onClick={() => set({})}>
                <RotateCcw size={14} />
                되돌리기
              </button>
              <button
                type="button"
                className={btn('primary', 'sm')}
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
          <div className="flex items-center gap-2 pt-3.5 border-t border-line">
            <input
              className={ui.input + ' flex-1 min-w-0'}
              aria-label="부분 수정 요청"
              placeholder="이 부분을 AI로 바꾸려면 적어주세요."
              value={note}
              maxLength={12000}
              onChange={(e) => request(e.target.value)}
            />
            <button
              type="button"
              className={btn('secondary', 'sm', 'shrink-0')}
              disabled={!note.trim() && !piece}
              onClick={send}
            >
              {piece ? 'AI 조합' : 'AI 수정'}
              <ArrowRight size={14} />
            </button>
          </div>
        )}
      </div>
    </Modal>
  )
}
