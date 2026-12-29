import { lookup } from 'node:dns/promises'
import { fileURLToPath } from 'node:url'
import { get } from 'node:https'
import { isIP } from 'node:net'
import { Worker } from 'node:worker_threads'
import { createGunzip, createInflate, createInflateRaw } from 'node:zlib'
import { Readable } from 'node:stream'
import ip from 'ipaddr.js'
import { parseDocument } from 'htmlparser2'
import type { Citation, RunInput } from '@idk/contracts'
import { parseDocx, parsePptx } from './parsers/office.ts'
import { parseCsv, parseOds, parseXlsx } from './parsers/spreadsheet.ts'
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

function normalizeCharsetLabel(raw: string | undefined): string {
  const clean = (raw ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase()
  if (!clean) return 'utf-8'
  if (['utf-8', 'utf8'].includes(clean)) return 'utf-8'
  if (['euc-kr', 'euckr', 'ks_c_5601-1987', 'ksc5601', 'cp949', 'ms949', 'x-windows-949'].includes(clean))
    return 'euc-kr'
  if (['shift_jis', 'shift-jis', 'sjis', 'ms_kanji', 'windows-31j'].includes(clean)) return 'shift-jis'
  if (['iso-8859-1', 'latin1', 'latin-1', 'windows-1252'].includes(clean)) return 'iso-8859-1'
  return clean
}

export function detectCharset(bytes: Uint8Array, contentType = ''): string {
  const headerMatch = /;\s*charset\s*=\s*["']?([a-zA-Z0-9._-]+)/i.exec(contentType)
  if (headerMatch?.[1]) return normalizeCharsetLabel(headerMatch[1])

  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 4096))).toString('latin1')
  const metaCharset = /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i.exec(head)
  if (metaCharset?.[1]) return normalizeCharsetLabel(metaCharset[1])

  const metaHttp =
    /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?content-type["']?[^>]*\bcontent\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)/i.exec(
      head,
    ) ??
    /<meta\b[^>]*\bcontent\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)[^"']*["'][^>]*\bhttp-equiv\s*=\s*["']?content-type["']?/i.exec(
      head,
    )
  if (metaHttp?.[1]) return normalizeCharsetLabel(metaHttp[1])

  return 'utf-8'
}

export function decodeResponseBytes(bytes: Uint8Array, contentType = ''): string {
  const charset = detectCharset(bytes, contentType)
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes)
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  }
}

export async function decompressBounded(
  stream: Readable,
  encoding: string | undefined,
  limit = maxBytes,
): Promise<Buffer> {
  const enc = (encoding ?? '').trim().toLowerCase()
  const readBounded = (source: Readable, upstream?: Readable) =>
    new Promise<Buffer>((resolve, reject) => {
      const parts: Buffer[] = []
      let len = 0
      let rawLen = 0
      let settled = false
      const fail = (err: Error) => {
        if (settled) return
        settled = true
        source.destroy()
        upstream?.destroy()
        stream.destroy()
        reject(err)
      }
      if (upstream && upstream !== source) {
        upstream.on('error', (err) =>
          fail(err instanceof Error ? err : new Error('웹 본문을 읽을 수 없습니다.')),
        )
        upstream.on('data', (chunk: Buffer) => {
          rawLen += chunk.length
          if (rawLen > limit) fail(new Error('웹 본문이 너무 깁니다.'))
        })
      }
      source.on('error', (err) => fail(err instanceof Error ? err : new Error('웹 본문을 읽을 수 없습니다.')))
      source.on('data', (chunk: Buffer) => {
        len += chunk.length
        if (len > limit) {
          fail(new Error('웹 본문이 너무 깁니다.'))
          return
        }
        parts.push(chunk)
      })
      source.on('end', () => {
        if (settled) return
        settled = true
        resolve(Buffer.concat(parts))
      })
    })

  if (!enc || enc === 'identity') return readBounded(stream)
  if (enc === 'gzip' || enc === 'x-gzip') {
    const gunzip = createGunzip()
    stream.pipe(gunzip)
    return readBounded(gunzip, stream)
  }
  if (enc === 'deflate') {
    const raw = await readBounded(stream)
    try {
      const inflate = createInflate()
      const src = Readable.from([raw])
      src.pipe(inflate)
      return await readBounded(inflate)
    } catch (err) {
      if (err instanceof Error && err.message === '웹 본문이 너무 깁니다.') throw err
      const inflateRaw = createInflateRaw()
      const src = Readable.from([raw])
      src.pipe(inflateRaw)
      return await readBounded(inflateRaw)
    }
  }
  return readBounded(stream)
}

export function articleText(
  source: string,
  options?: { structured?: boolean },
): { title: string; text: string; description?: string } {
  if (Buffer.byteLength(source) > maxBytes) throw new Error('웹 본문이 너무 깁니다.')
  const structured = options?.structured === true
  const doc = parseDocument(source)
  const chunks = { title: [] as string[], content: [] as string[], rest: [] as string[] }
  let metaDescription = ''
  let ogTitle = ''
  let ogDescription = ''
  type Bucket = keyof typeof chunks | 'head'
  type Node = (typeof doc.children)[number]
  // Explicit stack keeps deeply nested documents off the JavaScript call stack.
  type Frame = { nodes: Node[]; position: number; bucket: Bucket; block: boolean; newline: boolean }
  const stack: Frame[] = [{ nodes: doc.children, position: 0, bucket: 'rest', block: false, newline: false }]
  while (stack.length) {
    const frame = stack.at(-1)!
    const node = frame.nodes[frame.position++]
    if (!node) {
      if (frame.block && frame.bucket !== 'head') chunks[frame.bucket].push(frame.newline ? '\n' : ' ')
      stack.pop()
      continue
    }
    if (node.type === 'text') {
      if (frame.bucket !== 'head') chunks[frame.bucket].push(node.data)
      continue
    }
    if (node.type !== 'tag') continue
    if (node.name === 'meta') {
      const name = (node.attribs.name ?? '').toLowerCase().trim()
      const prop = (node.attribs.property ?? '').toLowerCase().trim()
      const content = (node.attribs.content ?? '').trim()
      if (content) {
        if (name === 'description' && !metaDescription) metaDescription = content
        if (prop === 'og:title' && !ogTitle) ogTitle = content
        if (prop === 'og:description' && !ogDescription) ogDescription = content
      }
      continue
    }
    if (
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
    let newline = false
    if (structured && bucket !== 'head' && bucket !== 'title') {
      const heading = /^h([1-6])$/.exec(node.name)
      if (heading) {
        chunks[bucket].push('\n' + '#'.repeat(Number(heading[1])) + ' ')
        newline = true
      } else if (node.name === 'li') {
        chunks[bucket].push('\n- ')
        newline = true
      } else if (block) {
        chunks[bucket].push('\n')
        newline = true
      }
    } else if (block && bucket !== 'head') {
      chunks[bucket].push(' ')
    }
    stack.push({ nodes: node.children, position: 0, bucket, block, newline })
  }
  const joinFlat = (parts: string[]) => parts.join('').replace(/\s+/g, ' ').trim()
  const joinStructured = (parts: string[]) =>
    parts
      .join('')
      .replace(/[ \t\r]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  const title = (joinFlat(chunks.title) || ogTitle.replace(/\s+/g, ' ').trim()).slice(0, 180)
  const description = (metaDescription || ogDescription).replace(/\s+/g, ' ').trim().slice(0, 600)
  const join = structured ? joinStructured : joinFlat
  let text = join(chunks.content) || join(chunks.rest)
  if (!text && description) text = description
  else if (structured && description && !text.includes(description)) text = description + '\n\n' + text
  return {
    title,
    text,
    ...(description ? { description } : {}),
  }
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
  const result = await new Promise<{ redirect?: string; bytes?: Buffer; type?: string }>(
    (resolve, reject) => {
      const req = get(
        target,
        {
          agent: false,
          signal,
          headers: {
            'User-Agent': 'idk-research/1.0',
            Accept: 'text/html,text/plain,application/json',
            'Accept-Encoding': 'gzip, deflate',
          },
          family: hosts[0].family,
          lookup: (_host, _o, cb) => cb(null, hosts[0].address, hosts[0].family),
        },
        (res) => {
          res.on('error', reject)
          const type = String(res.headers['content-type'] ?? '')
          const encoding = String(res.headers['content-encoding'] ?? '')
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
          decompressBounded(res, encoding, maxBytes).then((bytes) => resolve({ bytes, type }), reject)
        },
      )
      req.on('error', reject)
    },
  )
  if (result.redirect) return site(new URL(result.redirect, target).href, signal, hops + 1)
  let text = decodeResponseBytes(result.bytes ?? Buffer.alloc(0), result.type ?? ''),
    title = target.hostname
  const isHtml = !!result.type?.toLowerCase().includes('html')
  if (isHtml) {
    const article = articleText(text, { structured: true })
    title = article.title || title
    text = article.text
  }
  const quote = isHtml
    ? text
        .replace(/[ \t\r]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, 12000)
    : text.replace(/\s+/g, ' ').trim().slice(0, 12000)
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
const WORKER_OFFLOAD_BYTES = 128 * 1024
const PARSER_WORKER_TIMEOUT_MS = 15_000
const PARSER_WORKER_URL = new URL('./parsers/parser-worker.ts', import.meta.url)

function parseInWorker(
  kind: 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'ods' | 'csv',
  name: string,
  bytes: Uint8Array,
): Promise<{ text: string; numPages?: number; pagesRead?: number }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(PARSER_WORKER_URL, {
      workerData: { kind, name, bytes },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 64 },
    })
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      void worker.terminate()
      reject(new Error('첨부 문서 분석 시간이 초과되었습니다. 파일 크기를 줄여 주세요.'))
    }, PARSER_WORKER_TIMEOUT_MS)
    timer.unref()
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    worker.once(
      'message',
      (msg: {
        ok: boolean
        result?: { text: string; numPages?: number; pagesRead?: number }
        error?: string
      }) => {
        finish(() => {
          if (msg.ok && msg.result) resolve(msg.result)
          else reject(new Error(msg.error || '첨부 문서를 읽을 수 없습니다.'))
        })
      },
    )
    worker.once('error', (err) => {
      finish(() => reject(new Error(err.message || '첨부 문서를 읽을 수 없습니다.')))
    })
    worker.once('exit', (code) => {
      finish(() => {
        if (code !== 0) reject(new Error('첨부 문서 분석 중 메모리 또는 처리 한도를 초과했습니다.'))
      })
    })
  })
}

export async function readAttachment(
  u: RunInput['uploads'][number],
): Promise<{ name: string; text: string; coverage: string; scanned?: boolean }> {
  const bytes = Buffer.from(u.data, 'base64')
  const mime = (u.mimeType ?? '').toLowerCase().split(';')[0].trim()
  let text = ''
  let partial = false
  let scanned = false
  const isPdf = /\.pdf$/i.test(u.name) || mime === 'application/pdf'
  const isDocx =
    /\.docx$/i.test(u.name) ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const isPptx =
    /\.pptx$/i.test(u.name) ||
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  const isXlsx =
    /\.xlsx$/i.test(u.name) || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const isOds = /\.ods$/i.test(u.name) || mime === 'application/vnd.oasis.opendocument.spreadsheet'
  const isCsv = /\.(csv|tsv)$/i.test(u.name) || mime === 'text/csv' || mime === 'text/tab-separated-values'
  const offload = bytes.byteLength >= WORKER_OFFLOAD_BYTES

  if (isPdf) {
    let numPages = 0
    let pagesRead = 0
    if (offload) {
      const out = await parseInWorker('pdf', u.name, new Uint8Array(bytes))
      text = out.text
      numPages = out.numPages ?? 0
      pagesRead = out.pagesRead ?? 0
      partial = numPages > 60
    } else {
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
        numPages = doc.numPages
        partial = numPages > 60
        pagesRead = Math.min(numPages, 60)
        for (let n = 1; n <= pagesRead && text.length < 50000; n++) {
          const p = await doc.getPage(n)
          text += (await p.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ') + '\n'
          p.cleanup()
        }
      } finally {
        await task.destroy()
      }
    }
    const trimmed = text.trim()
    const avgCharsPerPage = pagesRead > 0 ? trimmed.length / pagesRead : 0
    if ((numPages >= 1 && !trimmed) || (numPages >= 2 && avgCharsPerPage < 40)) {
      scanned = true
      const note = trimmed
        ? `${trimmed}\n\n[참고: 총 ${numPages}페이지에서 추출된 텍스트가 매우 적습니다(페이지당 평균 ${Math.round(avgCharsPerPage)}자). 스캔 PDF로 보이므로 페이지를 이미지로 첨부하거나 비전 모델 사용을 권장합니다.]`
        : `[스캔된 PDF로 보입니다 (${numPages}페이지, 추출된 텍스트 없음). 페이지를 이미지로 첨부하거나 비전 모델을 사용해 주세요.]`
      return {
        name: u.name,
        text: note.slice(0, 50000),
        coverage: '스캔 PDF (텍스트 부족 · 비전 모델 첨부 권장)',
        scanned: true,
      }
    }
  } else if (isDocx) {
    text = offload ? (await parseInWorker('docx', u.name, new Uint8Array(bytes))).text : parseDocx(bytes)
  } else if (isPptx) {
    text = offload ? (await parseInWorker('pptx', u.name, new Uint8Array(bytes))).text : parsePptx(bytes)
  } else if (isXlsx) {
    text = offload ? (await parseInWorker('xlsx', u.name, new Uint8Array(bytes))).text : parseXlsx(bytes)
  } else if (isOds) {
    text = offload ? (await parseInWorker('ods', u.name, new Uint8Array(bytes))).text : parseOds(bytes)
  } else if (isCsv) {
    text = offload
      ? (await parseInWorker('csv', u.name, new Uint8Array(bytes))).text
      : parseCsv(bytes, u.name)
  } else {
    if (bytes.includes(0))
      throw new Error('텍스트·소스·PDF·DOCX·PPTX·XLSX·ODS·CSV·이미지 파일을 첨부해 주세요.')
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  if (!text.trim()) throw new Error('첨부한 문서에서 텍스트를 찾지 못했습니다.')
  return {
    name: u.name,
    text: text.slice(0, 50000),
    coverage: partial || text.length > 50000 ? '부분 발췌' : '텍스트 추출본',
    ...(scanned ? { scanned: true } : {}),
  }
}
