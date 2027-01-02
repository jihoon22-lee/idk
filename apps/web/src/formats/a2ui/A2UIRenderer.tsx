import { useState, type ReactNode } from 'react'
import { Pin } from 'lucide-react'
import type { A2UIDocument, A2UINode, Constraint } from '@idk/contracts/lite'
import { classNames } from '../../common.tsx'
import { btn, ui } from '../../ui/primitives.tsx'

/** Only allow https:// or same-document #hash URLs in declarative A2UI nodes. */
export function safeA2UIUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('#')) return trimmed
  try {
    const u = new URL(trimmed)
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : undefined
  } catch {
    return undefined
  }
}

function getAtPointer(model: Record<string, unknown>, pointer?: string): unknown {
  if (!pointer || !pointer.startsWith('/')) return undefined
  const parts = pointer.split('/').slice(1).filter(Boolean)
  let cur: unknown = model
  for (const part of parts) {
    if (['__proto__', 'prototype', 'constructor'].includes(part)) return undefined
    if (!cur || typeof cur !== 'object' || Array.isArray(cur) || !Object.hasOwn(cur, part)) return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

function setAtPointer(
  model: Record<string, unknown>,
  pointer: string,
  value: unknown,
): Record<string, unknown> {
  const parts = pointer.split('/').slice(1).filter(Boolean)
  if (!parts.length || parts.some((p) => ['__proto__', 'prototype', 'constructor'].includes(p))) return model
  const next = structuredClone(model)
  let cur: Record<string, unknown> = next
  for (const part of parts.slice(0, -1)) {
    const existing = Object.hasOwn(cur, part) ? cur[part] : undefined
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      cur[part] = {}
    }
    cur = cur[part] as Record<string, unknown>
  }
  cur[parts.at(-1)!] = value
  return next
}

function asText(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return fallback
}

function asNum(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : fallback
}

function asNumArray(v: unknown): number[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => Number(x)).filter((n) => Number.isFinite(n))
}

function asStrArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => asText(x))
}

function MiniChart({ kind, values, labels }: { kind: 'bar' | 'line'; values: number[]; labels: string[] }) {
  if (!values.length) return <p className="text-xs text-muted">표시할 데이터가 없습니다.</p>
  const max = Math.max(1, ...values.map((v) => Math.abs(v)))
  if (kind === 'bar') {
    return (
      <div className="flex items-end gap-1.5 h-28 pt-2" role="img" aria-label="막대 차트">
        {values.slice(0, 24).map((val, idx) => (
          <div key={idx} className="flex flex-1 min-w-0 flex-col items-center gap-1 h-full justify-end">
            <div
              className="w-full rounded-t-xs bg-accent/85 transition-all"
              style={{ height: `${Math.max(4, Math.round((Math.max(0, val) / max) * 100))}%` }}
              title={`${labels[idx] ?? idx + 1}: ${val}`}
            />
            {labels[idx] && <span className="max-w-full truncate text-[10px] text-muted">{labels[idx]}</span>}
          </div>
        ))}
      </div>
    )
  }
  const width = 320
  const height = 100
  const pts = values.slice(0, 48).map((val, idx, arr) => {
    const x = arr.length === 1 ? width / 2 : (idx / (arr.length - 1)) * (width - 16) + 8
    const y = height - 10 - (Math.max(0, val) / max) * (height - 20)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-28" role="img" aria-label="선 차트">
      <polyline
        fill="none"
        stroke="var(--idk-accent)"
        strokeWidth="2.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={pts.join(' ')}
      />
    </svg>
  )
}

export function A2UIRenderer({
  doc,
  picking = false,
  onPinNode,
  onAction,
}: {
  doc: A2UIDocument
  picking?: boolean
  onPinNode?: (pin: Omit<Constraint, 'id'>) => void
  onAction?: (name: string, payload: Record<string, unknown>, dataModel: Record<string, unknown>) => void
}) {
  const [model, setModel] = useState<Record<string, unknown>>(() => structuredClone(doc.dataModel))
  const [activeTab, setActiveTab] = useState<Record<string, number>>({})
  const [lastAction, setLastAction] = useState('')

  function updateBind(pointer: string | undefined, value: unknown) {
    if (!pointer) return
    setModel((prev) => setAtPointer(prev, pointer, value))
  }

  function triggerAction(node: A2UINode) {
    if (!node.action) return
    const payload = node.action.payload ?? {}
    setLastAction(`${node.action.name} 실행됨`)
    onAction?.(node.action.name, payload, model)
  }

  function wrapPinnable(node: A2UINode, content: ReactNode) {
    if (!picking || !onPinNode) return content
    return (
      <div
        key={node.id}
        data-a2ui-node={node.id}
        className="group relative rounded-sm outline outline-1 outline-dashed outline-accent/40 hover:outline-2 hover:outline-accent"
      >
        <button
          type="button"
          className="absolute top-1 right-1 z-10 inline-flex items-center gap-1 rounded-xs bg-solid px-1.5 py-0.5 text-[10px] font-semibold text-white opacity-90 shadow-card hover:opacity-100"
          aria-label={`${node.type} ${node.id} 고정`}
          onClick={(e) => {
            e.stopPropagation()
            onPinNode({
              label: `앱 컴포넌트 (${node.type})`,
              value: asText(node.props?.title ?? node.props?.label ?? node.props?.text, node.id).slice(
                0,
                120,
              ),
              element: {
                selector: `[data-a2ui-node="${node.id}"]`,
                html: `<div data-a2ui-node="${node.id}" data-type="${node.type}"></div>`,
                file: 'app.a2ui.json',
                appNodeId: node.id,
              },
            })
          }}
        >
          <Pin size={10} />
          고정
        </button>
        {content}
      </div>
    )
  }

  function renderNode(node: A2UINode): ReactNode {
    const p = node.props ?? {}
    const bound = getAtPointer(model, node.bind)
    const kids = (node.children ?? []).map((child) => renderNode(child))

    let el: ReactNode
    switch (node.type) {
      case 'Surface':
      case 'Column':
        el = (
          <div key={node.id} data-a2ui-node={node.id} className="flex flex-col gap-3">
            {kids}
          </div>
        )
        break
      case 'Row':
        el = (
          <div key={node.id} data-a2ui-node={node.id} className="flex flex-wrap items-center gap-2.5">
            {kids}
          </div>
        )
        break
      case 'Grid': {
        const cols = Math.max(1, Math.min(4, Math.round(asNum(p.columns, 2))))
        el = (
          <div
            key={node.id}
            data-a2ui-node={node.id}
            className="grid gap-3"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
          >
            {kids}
          </div>
        )
        break
      }
      case 'Card':
        el = (
          <section
            key={node.id}
            data-a2ui-node={node.id}
            className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel p-4 shadow-card"
          >
            {p.title && <h4 className="text-sm font-bold text-ink">{asText(p.title)}</h4>}
            {kids}
          </section>
        )
        break
      case 'Heading':
        el = (
          <h3 key={node.id} data-a2ui-node={node.id} className="text-base font-bold tracking-tight text-ink">
            {asText(bound ?? p.text ?? p.title)}
          </h3>
        )
        break
      case 'Text': {
        const href = safeA2UIUrl(p.href)
        const text = asText(bound ?? p.text ?? p.value)
        el = href ? (
          <a
            key={node.id}
            data-a2ui-node={node.id}
            href={href}
            target={href.startsWith('#') ? undefined : '_blank'}
            rel={href.startsWith('#') ? undefined : 'noopener noreferrer nofollow'}
            className="text-sm text-link underline"
          >
            {text}
          </a>
        ) : (
          <p key={node.id} data-a2ui-node={node.id} className="text-sm leading-relaxed text-body">
            {text}
          </p>
        )
        break
      }
      case 'Badge': {
        const tone = asText(p.tone, 'neutral')
        const toneCls =
          tone === 'good'
            ? ui.pillGood
            : tone === 'warn'
              ? ui.pillCaution
              : tone === 'bad'
                ? ui.pillError
                : tone === 'accent'
                  ? ui.pillAccent
                  : ui.pillNeutral
        el = (
          <span key={node.id} data-a2ui-node={node.id} className={classNames(ui.pillBase, toneCls)}>
            {asText(bound ?? p.text ?? p.label)}
          </span>
        )
        break
      }
      case 'Metric':
        el = (
          <div
            key={node.id}
            data-a2ui-node={node.id}
            className="flex flex-col gap-0.5 rounded-md border border-line bg-soft px-3.5 py-2.5"
          >
            <span className="text-xs font-medium text-muted">{asText(p.label)}</span>
            <strong className="text-xl font-bold tabular-nums text-ink">{asText(bound ?? p.value)}</strong>
            {p.note && <span className="text-[11px] text-muted">{asText(p.note)}</span>}
          </div>
        )
        break
      case 'Progress': {
        const max = Math.max(1, asNum(p.max, 100))
        const val = Math.max(0, Math.min(max, asNum(bound ?? p.value, 0)))
        el = (
          <div key={node.id} data-a2ui-node={node.id} className="flex flex-col gap-1">
            {p.label && (
              <div className="flex justify-between text-xs text-muted">
                <span>{asText(p.label)}</span>
                <span className="tabular-nums font-semibold text-ink">{Math.round((val / max) * 100)}%</span>
              </div>
            )}
            <progress
              value={val}
              max={max}
              aria-label={asText(p.label, '진행률')}
              className="h-2 w-full overflow-hidden rounded-full bg-inset accent-solid"
            />
          </div>
        )
        break
      }
      case 'Button':
        el = (
          <button
            key={node.id}
            type="button"
            data-a2ui-node={node.id}
            className={btn(p.variant === 'primary' ? 'primary' : 'secondary', 'sm')}
            onClick={() => triggerAction(node)}
          >
            {asText(p.label ?? p.text, '실행')}
          </button>
        )
        break
      case 'TextField':
        el = (
          <label
            key={node.id}
            data-a2ui-node={node.id}
            className="flex flex-col gap-1 text-xs font-medium text-body"
          >
            {p.label && <span>{asText(p.label)}</span>}
            <input
              type="text"
              className="rounded-sm border border-edge bg-surface px-2.5 py-1.5 text-sm text-ink"
              placeholder={asText(p.placeholder)}
              value={asText(bound ?? p.value)}
              onChange={(e) => updateBind(node.bind, e.target.value)}
            />
          </label>
        )
        break
      case 'Select': {
        const options = asStrArray(p.options)
        el = (
          <label
            key={node.id}
            data-a2ui-node={node.id}
            className="flex flex-col gap-1 text-xs font-medium text-body"
          >
            {p.label && <span>{asText(p.label)}</span>}
            <select
              className={ui.select}
              value={asText(bound ?? p.value ?? options[0])}
              onChange={(e) => updateBind(node.bind, e.target.value)}
            >
              {options.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        )
        break
      }
      case 'Toggle': {
        const checked = Boolean(bound ?? p.value ?? p.checked)
        el = (
          <label
            key={node.id}
            data-a2ui-node={node.id}
            className="inline-flex cursor-pointer items-center gap-2 text-sm text-ink"
          >
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => updateBind(node.bind, e.target.checked)}
              className="h-4 w-4 accent-solid"
            />
            <span>{asText(p.label ?? p.text)}</span>
          </label>
        )
        break
      }
      case 'Slider': {
        const min = asNum(p.min, 0)
        const max = asNum(p.max, 100)
        const step = asNum(p.step, 1) || 1
        const val = asNum(bound ?? p.value, min)
        el = (
          <label
            key={node.id}
            data-a2ui-node={node.id}
            className="flex flex-col gap-1 text-xs font-medium text-body"
          >
            <span className="flex justify-between">
              <span>{asText(p.label)}</span>
              <b className="tabular-nums text-ink">{val}</b>
            </span>
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={val}
              onChange={(e) => updateBind(node.bind, Number(e.target.value))}
              className="w-full accent-solid"
            />
          </label>
        )
        break
      }
      case 'Table': {
        const cols = asStrArray(p.columns)
        const rowsRaw = Array.isArray(p.rows) ? p.rows : []
        el = (
          <div
            key={node.id}
            data-a2ui-node={node.id}
            className="overflow-x-auto rounded-sm border border-line"
          >
            <table className="w-full border-collapse text-left text-xs">
              {cols.length > 0 && (
                <thead className="bg-soft text-muted">
                  <tr>
                    {cols.map((c, i) => (
                      <th key={i} className="border-b border-line px-2.5 py-1.5 font-semibold">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody>
                {rowsRaw.slice(0, 100).map((row, rIdx) => {
                  const cells = Array.isArray(row) ? row : [row]
                  return (
                    <tr key={rIdx} className="border-b border-line last:border-b-0">
                      {cells.map((cell, cIdx) => (
                        <td key={cIdx} className="px-2.5 py-1.5 text-ink">
                          {asText(cell)}
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
        break
      }
      case 'Tabs': {
        const labels = asStrArray(p.labels)
        const currentIdx = Math.min(activeTab[node.id] ?? 0, Math.max(0, kids.length - 1))
        el = (
          <div key={node.id} data-a2ui-node={node.id} className="flex flex-col gap-2.5">
            <div className={ui.segTrack} role="tablist">
              {labels.map((label, idx) => (
                <button
                  key={idx}
                  type="button"
                  role="tab"
                  aria-selected={currentIdx === idx}
                  className={
                    ui.segItem +
                    ' !min-h-7 !px-2.5 !text-xs ' +
                    (currentIdx === idx ? 'bg-panel text-ink shadow-card' : '')
                  }
                  onClick={() => setActiveTab((prev) => ({ ...prev, [node.id]: idx }))}
                >
                  {label}
                </button>
              ))}
            </div>
            <div>{kids[currentIdx] ?? null}</div>
          </div>
        )
        break
      }
      case 'ChartBar':
      case 'ChartLine':
        el = (
          <div key={node.id} data-a2ui-node={node.id} className="flex flex-col gap-1">
            {p.title && <span className="text-xs font-semibold text-body">{asText(p.title)}</span>}
            <MiniChart
              kind={node.type === 'ChartBar' ? 'bar' : 'line'}
              values={asNumArray(bound ?? p.values)}
              labels={asStrArray(p.labels)}
            />
          </div>
        )
        break
      case 'Divider':
        el = <hr key={node.id} data-a2ui-node={node.id} className="border-0 border-t border-line" />
        break
      default:
        el = null
    }
    return wrapPinnable(node, el)
  }

  return (
    <div className="flex flex-col gap-3 p-4 overflow-auto min-h-0 flex-1 [scrollbar-width:thin]">
      {doc.nodes.map((node) => renderNode(node))}
      {lastAction && (
        <p role="status" className="text-xs text-muted border-t border-line pt-2">
          최근 동작: <strong className="text-ink">{lastAction}</strong>
        </p>
      )}
    </div>
  )
}
