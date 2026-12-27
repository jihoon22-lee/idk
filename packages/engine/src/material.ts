import { lookup } from 'node:dns/promises'
import { fileURLToPath } from 'node:url'
import { get } from 'node:https'
import { isIP } from 'node:net'
import ip from 'ipaddr.js'
import { parseDocument } from 'htmlparser2'
import { unzipSync } from 'fflate'
import type { Citation, RunInput } from '@idk/contracts'
const maxBytes = 1_500_000
export function publicAddress(address: string) {
  try {
    const addr = ip.process(address)
    return addr.range() === 'unicast' && (addr.kind() === 'ipv4' || /^[23][0-9a-f]{3}:/i.test(address))
  } catch {
    return false
  }
}
const skipArticle = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'footer',
  'nav',
  'aside',
  'form',
  'template',
  'iframe',
  'object',
])
const blockArticle =
  /^(article|main|section|h[1-6]|p|div|br|hr|li|dt|dd|tr|td|th|blockquote|pre|figure|figcaption)$/

export function articleText(source: string) {
  if (Buffer.byteLength(source) > maxBytes) throw new Error('웹 본문이 너무 깁니다.')
  const doc = parseDocument(source)
  const chunks = { title: [] as string[], content: [] as string[], rest: [] as string[] }
  type Bucket = keyof typeof chunks | 'head'
  type Node = (typeof doc.children)[number]
  // Explicit stack keeps deeply nested documents off the JavaScript call stack.
  type Frame = { nodes: Node[]; position: number; bucket: Bucket; block: boolean }
  const stack: Frame[] = [{ nodes: doc.children, position: 0, bucket: 'rest', block: false }]
  while (stack.length) {
    const frame = stack.at(-1)!
    const node = frame.nodes[frame.position++]
    if (!node) {
      if (frame.block && frame.bucket !== 'head') chunks[frame.bucket].push(' ')
      stack.pop()
      continue
    }
    if (node.type === 'text') {
      if (frame.bucket !== 'head') chunks[frame.bucket].push(node.data)
      continue
    }
    if (
      node.type !== 'tag' ||
      skipArticle.has(node.name) ||
      Object.hasOwn(node.attribs, 'hidden') ||
      node.attribs['aria-hidden'] === 'true'
    )
      continue
    const bucket: Bucket =
      node.name === 'title'
        ? 'title'
        : node.name === 'head'
          ? 'head'
          : node.name === 'main' || node.name === 'article'
            ? 'content'
            : frame.bucket
    const block = blockArticle.test(node.name)
    if (block && bucket !== 'head') chunks[bucket].push(' ')
    stack.push({ nodes: node.children, position: 0, bucket, block })
  }
  const join = (parts: string[]) => parts.join('').replace(/\s+/g, ' ').trim()
  return { title: join(chunks.title).slice(0, 180), text: join(chunks.content) || join(chunks.rest) }
}
// A single DNS resolution is pinned to the actual HTTPS request, also on every redirect.
export async function site(url: string, signal: AbortSignal, hops = 0): Promise<Citation> {
  const target = new URL(url)
  if (
    hops > 3 ||
    target.protocol !== 'https:' ||
    target.port ||
    target.username ||
    target.password ||
    isIP(target.hostname.replace(/^\[|\]$/g, ''))
  )
    throw new Error('일반 HTTPS 웹 주소를 사용하세요.')
  const hosts = await lookup(target.hostname, { all: true, order: 'ipv4first' })
  if (!hosts.length || hosts.some((h) => !publicAddress(h.address)))
    throw new Error('공개된 사이트만 참고할 수 있습니다.')
  signal.throwIfAborted()
  const result = await new Promise<{ redirect?: string; text?: string; type?: string }>((resolve, reject) => {
    const req = get(
      target,
      {
        agent: false,
        signal,
        headers: {
          'User-Agent': 'idk-research/1.0',
          Accept: 'text/html,text/plain,application/json',
          'Accept-Encoding': 'identity',
        },
        family: hosts[0].family,
        lookup: (_host, _o, cb) => cb(null, hosts[0].address, hosts[0].family),
      },
      (res) => {
        res.on('error', reject)
        const type = String(res.headers['content-type'] ?? '')
        const status = res.statusCode ?? 500
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          resolve({ redirect: res.headers.location })
          res.destroy()
          return
        }
        if (
          status !== 200 ||
          !/^(text\/(html|plain|markdown)|application\/(json|xhtml\+xml))\b/i.test(type)
        ) {
          reject(new Error('웹 본문을 읽을 수 없습니다.'))
          res.destroy()
          return
        }
        const parts: Buffer[] = []
        let len = 0
        res.on('data', (b: Buffer) => {
          len += b.length
          if (len > maxBytes) {
            reject(new Error('웹 본문이 너무 깁니다.'))
            res.destroy()
          } else parts.push(b)
        })
        res.on('end', () => resolve({ text: Buffer.concat(parts).toString('utf8'), type }))
      },
    )
    req.on('error', reject)
  })
  if (result.redirect) return site(new URL(result.redirect, target).href, signal, hops + 1)
  let text = result.text ?? '',
    title = target.hostname
  if (result.type?.toLowerCase().includes('html')) {
    const article = articleText(text)
    title = article.title || title
    text = article.text
  }
  const quote = text.replace(/\s+/g, ' ').trim().slice(0, 12000)
  if (!quote) throw new Error('웹 본문이 비어 있습니다.')
  return { title, url: target.href, quote }
}
export async function search(query: string, key: string, signal: AbortSignal): Promise<Citation[]> {
  const u = new URL('https://api.search.brave.com/res/v1/web/search')
  u.searchParams.set('q', query.slice(0, 380))
  u.searchParams.set('count', '5')
  const r = await fetch(u, {
    redirect: 'error',
    signal,
    headers: { 'X-Subscription-Token': key, Accept: 'application/json' },
  })
  if (!r.ok) throw new Error('검색 요청에 실패했습니다. 검색 설정을 확인하세요.')
  const data = (await r.json()) as {
    web?: { results?: { url: string; title: string; description: string }[] }
  }
  return (
    data.web?.results?.flatMap((v) =>
      v.url?.startsWith('https://')
        ? [
            {
              title: v.title,
              url: v.url,
              quote: (v.description ?? '').replace(/<[^>]*>/g, '').slice(0, 1200),
            },
          ]
        : [],
    ) ?? []
  )
}
export async function readAttachment(u: RunInput['uploads'][number]) {
  const bytes = Buffer.from(u.data, 'base64')
  let text = ''
  let partial = false
  if (/\.pdf$/i.test(u.name) || u.mimeType === 'application/pdf') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    // Read PDF support data only from the installed package, including Korean CMaps.
    const entry = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: false,
      disableFontFace: true,
      standardFontDataUrl: fileURLToPath(new URL('../../standard_fonts/', entry)),
      cMapUrl: fileURLToPath(new URL('../../cmaps/', entry)),
      cMapPacked: true,
    })
    try {
      const doc = await task.promise
      partial = doc.numPages > 60
      for (let n = 1; n <= Math.min(doc.numPages, 60) && text.length < 50000; n++) {
        const p = await doc.getPage(n)
        text += (await p.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ') + '\n'
        p.cleanup()
      }
    } finally {
      await task.destroy()
    }
  } else if (/\.docx$/i.test(u.name)) {
    const entries = unzipSync(bytes, {
      filter: (e) => e.name === 'word/document.xml' && e.originalSize < 2_000_000,
    })
    const doc = entries['word/document.xml']
    if (!doc || doc.length > 2_000_000) throw new Error('워드 본문을 읽을 수 없습니다.')
    text = Buffer.from(doc)
      .toString()
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]*>/g, '')
  } else {
    if (bytes.includes(0)) throw new Error('텍스트·소스·PDF·DOCX·이미지 파일을 첨부해 주세요.')
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  if (!text.trim()) throw new Error('첨부한 문서에서 텍스트를 찾지 못했습니다.')
  return {
    name: u.name,
    text: text.slice(0, 50000),
    coverage: partial || text.length > 50000 ? '부분 발췌' : '텍스트 추출본',
  }
}
