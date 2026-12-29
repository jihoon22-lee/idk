import { parentPort, workerData } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { parseDocx, parsePptx } from './office.ts'
import { parseCsv, parseOds, parseXlsx } from './spreadsheet.ts'

type WorkerInput = {
  kind: 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'ods' | 'csv'
  name: string
  bytes: Uint8Array
}

async function run(input: WorkerInput) {
  const bytes = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes)
  if (input.kind === 'pdf') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const entry = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({
      data: bytes,
      useSystemFonts: false,
      disableFontFace: true,
      standardFontDataUrl: fileURLToPath(new URL('../../standard_fonts/', entry)),
      cMapUrl: fileURLToPath(new URL('../../cmaps/', entry)),
      cMapPacked: true,
    })
    let text = ''
    let numPages = 0
    let pagesRead = 0
    try {
      const doc = await task.promise
      numPages = doc.numPages
      pagesRead = Math.min(numPages, 60)
      for (let n = 1; n <= pagesRead && text.length < 50000; n++) {
        const page = await doc.getPage(n)
        text += (await page.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ') + '\n'
        page.cleanup()
      }
    } finally {
      await task.destroy()
    }
    return { text, numPages, pagesRead }
  }
  if (input.kind === 'docx') return { text: parseDocx(bytes) }
  if (input.kind === 'pptx') return { text: parsePptx(bytes) }
  if (input.kind === 'xlsx') return { text: parseXlsx(bytes) }
  if (input.kind === 'ods') return { text: parseOds(bytes) }
  return { text: parseCsv(bytes, input.name) }
}

if (parentPort) {
  run(workerData as WorkerInput).then(
    (result) => parentPort?.postMessage({ ok: true, result }),
    (err) =>
      parentPort?.postMessage({
        ok: false,
        error: err instanceof Error ? err.message : '첨부 문서를 읽을 수 없습니다.',
      }),
  )
}
