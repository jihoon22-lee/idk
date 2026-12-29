import { useEffect, useId, useState } from 'react'
import { Modal } from './common.tsx'

export type ConfirmOptions = {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

export type PromptOptions = {
  title: string
  message?: string
  label?: string
  defaultValue?: string
  placeholder?: string
  confirmLabel?: string
  cancelLabel?: string
  maxLength?: number
  multiline?: boolean
}

type Request =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (value: string | null) => void }

type Listener = (req: Request | null) => void

const queue: Request[] = []
let active: Request | null = null
const listeners = new Set<Listener>()

function notify() {
  for (const fn of listeners) fn(active)
}

function pump() {
  if (active || !queue.length) return
  active = queue.shift() ?? null
  notify()
}

function finish(value: boolean | string | null) {
  const current = active
  active = null
  notify()
  if (current) {
    if (current.kind === 'confirm') current.resolve(Boolean(value))
    else current.resolve(typeof value === 'string' ? value : null)
  }
  pump()
}

export function askConfirm(options: string | ConfirmOptions): Promise<boolean> {
  const opts: ConfirmOptions = typeof options === 'string' ? { message: options } : options
  if (!listeners.size) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    queue.push({ kind: 'confirm', opts, resolve })
    pump()
  })
}

export function askPrompt(options: PromptOptions): Promise<string | null> {
  if (!listeners.size) return Promise.resolve(null)
  return new Promise<string | null>((resolve) => {
    queue.push({ kind: 'prompt', opts: options, resolve })
    pump()
  })
}

export function ConfirmHost() {
  const inputId = useId()
  const [req, setReq] = useState<Request | null>(active)
  const [value, setValue] = useState('')

  useEffect(() => {
    const listener: Listener = (next) => {
      setReq(next)
      if (next?.kind === 'prompt') setValue(next.opts.defaultValue ?? '')
    }
    listeners.add(listener)
    listener(active)
    return () => {
      listeners.delete(listener)
    }
  }, [])

  if (!req) return null

  if (req.kind === 'confirm') {
    const { title = '확인', message, confirmLabel = '확인', cancelLabel = '취소', danger = false } = req.opts
    return (
      <Modal title={title} layer="confirm" close={() => finish(false)}>
        <p className="sub whitespace-pre-line">{message}</p>
        <div className="row end mt-4">
          <button type="button" className="ghost" onClick={() => finish(false)}>
            {cancelLabel}
          </button>
          <button
            type="button"
            autoFocus
            className={danger ? 'primary danger-fill' : 'primary'}
            onClick={() => finish(true)}
          >
            {confirmLabel}
          </button>
        </div>
      </Modal>
    )
  }

  const {
    title,
    message,
    label,
    placeholder,
    confirmLabel = '확인',
    cancelLabel = '취소',
    maxLength = 500,
    multiline = false,
  } = req.opts

  return (
    <Modal title={title} description={message} layer="confirm" close={() => finish(null)}>
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault()
          finish(value)
        }}
      >
        <label htmlFor={inputId} className="field">
          {label || title}
          {multiline ? (
            <textarea
              id={inputId}
              autoFocus
              rows={3}
              maxLength={maxLength}
              placeholder={placeholder}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          ) : (
            <input
              id={inputId}
              autoFocus
              maxLength={maxLength}
              placeholder={placeholder}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </label>
        <div className="row end">
          <button type="button" className="ghost" onClick={() => finish(null)}>
            {cancelLabel}
          </button>
          <button type="submit" className="primary">
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  )
}
