import DOMPurify from 'dompurify'

// Strict raster Base64 data URL validation — excludes untrusted svg+xml.
const SAFE_RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,[0-9a-zA-Z+/=\s]+$/i

export function isSafeRasterDataImage(src: string | undefined): src is string {
  return typeof src === 'string' && SAFE_RASTER_DATA_IMAGE_RE.test(src.trim())
}

export function isSafeHttpsUrl(url: string | undefined): url is string {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!/^https:\/\//i.test(trimmed)) return false
  try {
    return new URL(trimmed).protocol === 'https:'
  } catch {
    return false
  }
}

const RAW_SVG_PURIFY_CONFIG = {
  USE_PROFILES: { svg: true },
  SANITIZE_DOM: true,
  FORBID_TAGS: [
    'script',
    'foreignObject',
    'iframe',
    'object',
    'embed',
    'style',
    'a',
    'image',
    'feImage',
    'use',
    'animate',
    'set',
    'animateTransform',
    'animateMotion',
  ],
  FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'href', 'xlink:href', 'style'],
}

const MERMAID_SVG_PURIFY_CONFIG = {
  USE_PROFILES: { svg: true },
  SANITIZE_DOM: true,
  FORBID_TAGS: [
    'script',
    'foreignObject',
    'iframe',
    'object',
    'embed',
    'a',
    'image',
    'feImage',
    'animate',
    'set',
    'animateTransform',
    'animateMotion',
  ],
  FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'href', 'xlink:href'],
}

const ELEMENT_HTML_PURIFY_CONFIG = {
  SANITIZE_DOM: true,
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'textarea', 'link', 'meta', 'base'],
  FORBID_ATTR: ['style'],
}

function stripDangerousCss(css: string): string {
  return css
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/url\s*\([^)]*\)/gi, 'none')
    .replace(/expression\s*\([^)]*\)/gi, '')
}

let svgPrefixSeq = 0

export function stripUnsafeMermaidDirectives(code: string): string {
  return code.replace(/%%\{[\s\S]*?\}%%/g, (directive) => {
    if (/(?:themeCSS|@import|url\s*\(|securityLevel|htmlLabels|maxTextSize|maxEdges)/i.test(directive)) {
      return ''
    }
    return directive
  })
}

export function sanitizeSvgMarkup(
  rawSvg: string,
  options: { allowMermaidStyle?: boolean; idPrefix?: string } = {},
): string {
  const allowMermaidStyle = Boolean(options.allowMermaidStyle)
  const cleanSvg = String(
    DOMPurify.sanitize(rawSvg, allowMermaidStyle ? MERMAID_SVG_PURIFY_CONFIG : RAW_SVG_PURIFY_CONFIG),
  )
  if (!cleanSvg.trim() || typeof DOMParser === 'undefined') return cleanSvg
  try {
    const doc = new DOMParser().parseFromString(cleanSvg, 'image/svg+xml')
    const svgEl = doc.querySelector('svg')
    if (!svgEl || doc.querySelector('parsererror')) return cleanSvg

    if (allowMermaidStyle) {
      for (const styleEl of Array.from(svgEl.querySelectorAll('style'))) {
        styleEl.textContent = stripDangerousCss(styleEl.textContent ?? '')
      }
      for (const el of Array.from(svgEl.querySelectorAll('[style]'))) {
        const cleaned = stripDangerousCss(el.getAttribute('style') ?? '')
        if (cleaned.trim()) el.setAttribute('style', cleaned)
        else el.removeAttribute('style')
      }
    } else {
      for (const styleEl of Array.from(svgEl.querySelectorAll('style'))) styleEl.remove()
      for (const el of Array.from(svgEl.querySelectorAll('[style]'))) el.removeAttribute('style')
    }

    // Namespace SVG IDs so exported/sandboxed diagrams never collide with external IDs.
    const prefix = options.idPrefix ?? `idk_svg_${++svgPrefixSeq}_`
    const idMap = new Map<string, string>()
    for (const el of Array.from(svgEl.querySelectorAll('[id]'))) {
      const oldId = el.getAttribute('id')
      if (!oldId || oldId.startsWith(prefix)) continue
      const nextId = prefix + oldId
      idMap.set(oldId, nextId)
      el.setAttribute('id', nextId)
    }
    if (idMap.size > 0) {
      for (const el of Array.from(svgEl.querySelectorAll('*'))) {
        for (const attr of Array.from(el.attributes)) {
          if (attr.value.includes('url(#')) {
            const nextVal = attr.value.replace(/url\(#([^)]+)\)/g, (m, ref: string) =>
              idMap.has(ref) ? `url(#${idMap.get(ref)})` : m,
            )
            if (nextVal !== attr.value) el.setAttribute(attr.name, nextVal)
          }
        }
      }
      if (allowMermaidStyle) {
        for (const styleEl of Array.from(svgEl.querySelectorAll('style'))) {
          let css = styleEl.textContent ?? ''
          for (const [oldId, nextId] of idMap) {
            const escaped = oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            css = css.replace(new RegExp(`#${escaped}(?![A-Za-z0-9_-])`, 'g'), `#${nextId}`)
          }
          styleEl.textContent = css
        }
      }
    }

    const vb = svgEl.getAttribute('viewBox')
    if (vb) {
      const parts = vb
        .trim()
        .split(/[\s,]+/)
        .map(Number)
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        const wAttr = svgEl.getAttribute('width')?.trim() ?? ''
        const hAttr = svgEl.getAttribute('height')?.trim() ?? ''
        if (!wAttr || wAttr.endsWith('%')) svgEl.setAttribute('width', String(Math.ceil(parts[2])))
        if (!hAttr || hAttr.endsWith('%')) svgEl.setAttribute('height', String(Math.ceil(parts[3])))
      }
    }
    return new XMLSerializer().serializeToString(svgEl)
  } catch {
    return cleanSvg
  }
}

export function buildIsolatedSvgDoc(sanitizedSvg: string, darkCanvas: boolean): string {
  const bg = darkCanvas ? '#191920' : '#ffffff'
  const fg = darkCanvas ? '#eceaf5' : '#1f1e29'
  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'"
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<style>
  html, body { width: 100%; height: 100%; margin: 0; padding: 0; overflow: hidden; background: ${bg}; color: ${fg}; }
  body { display: flex; align-items: center; justify-content: center; box-sizing: border-box; padding: 12px; }
  svg { max-width: 100%; max-height: 100%; width: auto; height: auto; display: block; }
</style>
</head>
<body>${sanitizedSvg}</body>
</html>`
}

export function sanitizeElementHtml(rawHtml: string): string {
  return String(DOMPurify.sanitize(rawHtml, ELEMENT_HTML_PURIFY_CONFIG)).slice(0, 15_000)
}
