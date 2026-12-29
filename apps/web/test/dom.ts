import { Window } from 'happy-dom'

const DOM_KEYS = [
  'window',
  'document',
  'EventTarget',
  'HTMLElement',
  'SVGElement',
  'Element',
  'Node',
  'NodeFilter',
  'DocumentFragment',
  'Text',
  'Event',
  'CustomEvent',
  'KeyboardEvent',
  'MouseEvent',
  'FocusEvent',
  'PointerEvent',
  'MutationObserver',
  'DOMParser',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'navigator',
] as const

export function installDom() {
  const win = new Window({ url: 'http://localhost:4310/' })
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const g = globalThis as unknown as Record<string, unknown>
  const w = win as unknown as Record<string, unknown>

  // React 19 checks IS_REACT_ACT_ENVIRONMENT to suppress spurious act() warnings in unit harnesses.
  const prevAct = g.IS_REACT_ACT_ENVIRONMENT
  g.IS_REACT_ACT_ENVIRONMENT = true

  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    const value =
      key === 'window'
        ? win
        : key === 'requestAnimationFrame'
          ? (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0)
          : key === 'cancelAnimationFrame'
            ? (id: number) => clearTimeout(id)
            : w[key]
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    })
  }

  return () => {
    for (const key of DOM_KEYS) {
      const desc = saved.get(key)
      if (desc) {
        Object.defineProperty(globalThis, key, desc)
      } else {
        delete g[key]
      }
    }
    if (prevAct === undefined) delete g.IS_REACT_ACT_ENVIRONMENT
    else g.IS_REACT_ACT_ENVIRONMENT = prevAct
    win.happyDOM.close()
  }
}
