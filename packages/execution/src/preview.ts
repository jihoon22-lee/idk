import { parse, serialize, defaultTreeAdapter, html, type DefaultTreeAdapterTypes } from 'parse5'
import { extname, posix } from 'node:path'
import type { Tree } from './files.ts'
import { moduleMap } from './modules.ts'

// The transport and history layer accepts 12 MiB. Keep the embedded preview
// below half of that including base64 expansion of fonts and other CSS assets.
const MAX_DOC = 6 * 1024 * 1024
const types: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}
const origin = 'https://preview.invalid'
const policy =
  "default-src 'none'; script-src 'unsafe-inline' data: blob:; style-src 'unsafe-inline' data:; connect-src 'none'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; child-src 'none'; worker-src 'none'; base-uri 'none'; object-src 'none'"

export function decodeCapture(raw: string): { tree: Tree; clipped: boolean } {
  const body = JSON.parse(raw)
  const tree: Tree = new Map()
  if (!body || !body.output || typeof body.clipped !== 'boolean') throw new Error('Invalid sandbox capture')
  for (const [url, value] of Object.entries(body.output)) {
    if (
      typeof value !== 'string' ||
      !url.startsWith('/') ||
      url.startsWith('//') ||
      url.length > 1024 ||
      tree.size >= 100
    )
      throw new Error('Invalid sandbox asset')
    const key = decodeURIComponent(url)
    if (tree.has(key)) throw new Error('Duplicate sandbox asset')
    tree.set(key, Buffer.from(value, 'base64'))
  }
  return { tree, clipped: body.clipped }
}

/** Convert a static bundle to one srcdoc document. No scripts run during serialization.
 * A caller must still use a sandboxed, opaque-origin iframe. */
export function toPreview(tree: Tree, clipped = false) {
  const entry = tree.get('/index.html') ?? tree.get('/')
  if (!entry?.length) return { clipped }
  if (entry.length > 3 * 1024 * 1024) return { clipped: true }
  const doc = parse(entry.toString('utf8'))
  const modules = moduleMap(tree)
  let inlineId = 0
  let budget = MAX_DOC - entry.length
  const style = (css: string, base: string) =>
    css.replace(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi, (_whole, link: string) => {
      if (link.toLowerCase().includes('.css')) {
        clipped = true
        return 'url("")'
      }
      return 'url("' + asset(link, base, true) + '")'
    })
  const asset = (input: string, base = '/', nested = false): string => {
    if (!input || input.startsWith('data:') || input.startsWith('#')) return input
    try {
      const url = new URL(input, origin + base)
      const path = posix.normalize(decodeURIComponent(url.pathname))
      const raw = tree.get(path)
      const kind = types[extname(path).toLowerCase()]
      if (url.origin !== origin || !raw || !kind || budget < raw.length) {
        clipped = true
        return ''
      }
      let value = raw
      if (kind === 'text/css') {
        if (nested) {
          clipped = true
          return ''
        }
        const remaining = budget
        const text = style(raw.toString('utf8'), path)
        // Embedded CSS assets count once, as part of the stylesheet.
        budget = remaining
        value = Buffer.from(text)
      }
      const encoded = 'data:' + kind + ';base64,' + value.toString('base64')
      if ((budget -= encoded.length) < 0) {
        clipped = true
        return ''
      }
      return encoded
    } catch {
      clipped = true
      return ''
    }
  }
  const inlineStylesheet = (href: string): string | undefined => {
    if (!href || href.startsWith('data:') || href.startsWith('#')) return undefined
    try {
      const url = new URL(href, origin + '/')
      const path = posix.normalize(decodeURIComponent(url.pathname))
      const raw = tree.get(path)
      const kind = types[extname(path).toLowerCase()]
      if (url.origin !== origin || !raw || kind !== 'text/css' || budget < raw.length) {
        clipped = true
        return undefined
      }
      const remaining = budget
      const text = style(raw.toString('utf8'), path).replace(/<\/(?=style\b)/gi, '<\\/')
      budget = remaining - Buffer.byteLength(text)
      if (budget < 0) {
        clipped = true
        return undefined
      }
      return text
    } catch {
      clipped = true
      return undefined
    }
  }
  function visit(parent: DefaultTreeAdapterTypes.ParentNode, depth = 0) {
    if (depth > 120) throw new Error('Preview document is too deeply nested')
    const nextNodes: DefaultTreeAdapterTypes.ChildNode[] = []
    for (const n of parent.childNodes) {
      if (!('tagName' in n)) {
        nextNodes.push(n)
        continue
      }
      if (['base', 'iframe', 'object', 'embed', 'frame', 'frameset'].includes(n.tagName)) continue
      if (n.tagName === 'meta' && n.attrs.some((a) => a.name === 'http-equiv')) continue
      if (n.tagName === 'link') {
        if (!n.attrs.some((a) => a.name === 'rel' && a.value.toLowerCase() === 'stylesheet')) continue
        const href = n.attrs.find((a) => a.name === 'href')?.value
        if (href && !href.startsWith('data:')) {
          const cssText = inlineStylesheet(href)
          if (cssText === undefined) continue
          const media = n.attrs.find((a) => a.name === 'media')?.value
          const styleEl = defaultTreeAdapter.createElement(
            'style',
            html.NS.HTML,
            media ? [{ name: 'media', value: media }] : [],
          )
          defaultTreeAdapter.insertText(styleEl, cssText)
          nextNodes.push(styleEl)
          continue
        }
      }
      if (n.tagName === 'style')
        for (const child of n.childNodes) if ('value' in child) child.value = style(child.value, '/')
      if (
        n.tagName === 'script' &&
        n.attrs.some((a) => a.name === 'type' && a.value.trim().toLowerCase() === 'module')
      ) {
        const src = n.attrs.find((a) => a.name === 'src')?.value
        if (!src?.startsWith('data:')) {
          try {
            const url = src ? new URL(src, origin) : undefined
            if (url && url.origin !== origin) throw new Error('External module')
            const name = url
              ? modules.register(url.pathname + url.search)
              : modules.register(
                  '/#inline-' + inlineId++,
                  n.childNodes.map((child) => ('value' in child ? child.value : '')).join(''),
                )
            n.attrs = n.attrs.filter((a) => a.name !== 'src')
            n.childNodes = []
            defaultTreeAdapter.insertText(n, 'import "' + name + '"')
          } catch {
            clipped = true
            continue
          }
        }
      }
      n.attrs = n.attrs.filter((a) => {
        if (
          ['integrity', 'crossorigin', 'srcset', 'ping', 'srcdoc', 'action', 'formaction', 'target'].includes(
            a.name,
          )
        )
          return false
        if (a.name === 'style') a.value = style(a.value, '/')
        if (['src', 'href', 'poster', 'data'].includes(a.name)) {
          if (n.tagName === 'a') return a.name === 'href' && a.value.startsWith('#')
          a.value = asset(a.value)
          return !!a.value
        }
        return true
      })
      visit(n, depth + 1)
      nextNodes.push(n)
    }
    parent.childNodes = nextNodes
  }
  visit(doc)
  const root = doc.childNodes.find(
    (n) => 'tagName' in n && n.tagName === 'html',
  ) as DefaultTreeAdapterTypes.Element
  const head = root?.childNodes.find(
    (n) => 'tagName' in n && n.tagName === 'head',
  ) as DefaultTreeAdapterTypes.Element
  if (!head) throw new Error('Preview missing document head')
  if (Object.keys(modules.imports).length) {
    const map = defaultTreeAdapter.createElement('script', html.NS.HTML, [
      { name: 'type', value: 'importmap' },
    ])
    defaultTreeAdapter.insertText(map, JSON.stringify({ imports: modules.imports }))
    head.childNodes.unshift(map)
  }
  const csp = defaultTreeAdapter.createElement('meta', html.NS.HTML, [
    { name: 'http-equiv', value: 'Content-Security-Policy' },
    { name: 'content', value: policy },
  ])
  head.childNodes.unshift(csp)
  const result = serialize(doc)
  return Buffer.byteLength(result) > MAX_DOC ? { clipped: true } : { preview: result, clipped }
}
