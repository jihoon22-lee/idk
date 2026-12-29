import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { zipSync } from 'fflate'
import {
  articleText,
  decodeResponseBytes,
  decompressBounded,
  detectCharset,
  readAttachment,
} from '../src/material.ts'
import { decodeXmlEntities, parseDocx, parsePptx, safeUnzip } from '../src/parsers/office.ts'
import { parseCsv, parseOds, parseXlsx } from '../src/parsers/spreadsheet.ts'

function buildOverlappingStoredBomb(entryCount = 24, payloadBytes = 256 * 1024): Uint8Array {
  const payload = new Uint8Array(payloadBytes).fill(0x41)
  const name = new TextEncoder().encode('a.txt')
  const lfh = new Uint8Array(30 + name.length)
  const lv = new DataView(lfh.buffer)
  lv.setUint32(0, 0x04034b50, true)
  lv.setUint16(4, 20, true)
  lv.setUint16(8, 0, true)
  lv.setUint32(18, payload.length, true)
  lv.setUint32(22, 0, true)
  lv.setUint16(26, name.length, true)
  lfh.set(name, 30)

  const cdOffset = lfh.length + payload.length
  const cdParts: Uint8Array[] = []
  let cdSize = 0
  for (let i = 0; i < entryCount; i++) {
    const n = new TextEncoder().encode(`dup${i}.txt`)
    const cd = new Uint8Array(46 + n.length)
    const cv = new DataView(cd.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, 0, true)
    cv.setUint32(20, payload.length, true)
    cv.setUint32(24, 0, true)
    cv.setUint16(28, n.length, true)
    cv.setUint32(42, 0, true)
    cd.set(n, 46)
    cdParts.push(cd)
    cdSize += cd.length
  }

  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entryCount, true)
  ev.setUint16(10, entryCount, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, cdOffset, true)

  const bomb = new Uint8Array(cdOffset + cdSize + eocd.length)
  bomb.set(lfh, 0)
  bomb.set(payload, lfh.length)
  let pos = cdOffset
  for (const part of cdParts) {
    bomb.set(part, pos)
    pos += part.length
  }
  bomb.set(eocd, pos)
  return bomb
}

test('safeUnzip rejects STORED overlapping and high-ratio DEFLATED ZIP bombs quickly', () => {
  const storedBomb = buildOverlappingStoredBomb(30, 256 * 1024)
  const t0 = performance.now()
  assert.throws(() => safeUnzip(storedBomb, () => true, { maxTotalBytes: 2 * 1024 * 1024 }))
  assert.ok(performance.now() - t0 < 500, 'STORED bomb should fail immediately without expanding')

  // Highly compressible zero-filled DEFLATED payload exceeding maxTotalBytes
  const deflatedBomb = zipSync({ 'big.xml': new Uint8Array(4 * 1024 * 1024) }, { level: 9 })
  const t1 = performance.now()
  assert.throws(() => safeUnzip(deflatedBomb, () => true, { maxTotalBytes: 512 * 1024 }))
  assert.ok(performance.now() - t1 < 500, 'DEFLATED bomb should fail fast before full allocation')
})

test('office and spreadsheet parsers extract structured content cleanly', () => {
  assert.equal(decodeXmlEntities('A &amp; B &lt;C&gt; &quot;D&quot; &#x41; &#66;'), 'A & B <C> "D" A B')

  // DOCX
  const docx = zipSync({
    'word/document.xml': Buffer.from(
      '<w:document><w:body><w:p><w:r><w:t>제품 로드맵 요약</w:t></w:r></w:p></w:body></w:document>',
    ),
  })
  assert.match(parseDocx(docx), /제품 로드맵 요약/)

  // PPTX
  const pptx = zipSync({
    'ppt/slides/slide1.xml': Buffer.from('<p:sld><a:p><a:r><a:t>1분기 핵심 지표</a:t></a:r></a:p></p:sld>'),
    'ppt/notesSlides/notesSlide1.xml': Buffer.from(
      '<p:notes><a:p><a:r><a:t>발표자 메모</a:t></a:r></a:p></p:notes>',
    ),
  })
  const pptText = parsePptx(pptx)
  assert.match(pptText, /1분기 핵심 지표/)
  assert.match(pptText, /발표자 메모/)

  // CSV
  const csv = parseCsv(Buffer.from('항목,점수\n성능,95\n안정성,98\n'), 'metrics.csv')
  assert.match(csv, /항목.*점수/)
  assert.match(csv, /성능.*95/)

  // XLSX
  const xlsx = zipSync({
    'xl/workbook.xml': Buffer.from(
      '<workbook><sheets><sheet name="요약" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': Buffer.from(
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/sharedStrings.xml': Buffer.from('<sst><si><t>매출</t></si></sst>'),
    'xl/worksheets/sheet1.xml': Buffer.from(
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>420</v></c></row></sheetData></worksheet>',
    ),
  })
  const xlsxText = parseXlsx(xlsx)
  assert.match(xlsxText, /매출/)
  assert.match(xlsxText, /420/)

  // ODS
  const ods = zipSync({
    'content.xml': Buffer.from(
      '<office:document-content><office:body><office:spreadsheet>' +
        '<table:table table:name="계획"><table:table-row>' +
        '<table:table-cell><text:p>단계</text:p></table:table-cell>' +
        '<table:table-cell><text:p>완료</text:p></table:table-cell>' +
        '</table:table-row></table:table></office:spreadsheet></office:body></office:document-content>',
    ),
  })
  const odsText = parseOds(ods)
  assert.match(odsText, /단계/)
  assert.match(odsText, /완료/)
})

test('web response decompression bounds gzip bombs, detects charsets, and strips executable tags', async () => {
  const bigRaw = Buffer.alloc(600_000, 'a')
  const gzBomb = gzipSync(bigRaw)
  await assert.rejects(decompressBounded(Readable.from([gzBomb]), 'gzip', 64_000))

  const smallGz = gzipSync(Buffer.from('hello compressed'))
  const ok = await decompressBounded(Readable.from([smallGz]), 'gzip', 64_000)
  assert.equal(ok.toString('utf8'), 'hello compressed')

  const metaHtml = Buffer.from('<meta charset="cp949"><p>test</p>', 'latin1')
  assert.equal(detectCharset(metaHtml, 'text/html'), 'euc-kr')
  assert.match(
    decodeResponseBytes(Buffer.from('<p>안녕하세요</p>'), 'text/html; charset=utf-8'),
    /안녕하세요/,
  )

  const cleaned = articleText(
    '<html><head><title>테스트 문서</title><style>body{color:red}</style></head>' +
      '<body><script>alert(1)</script><main><h1>제목</h1><p>본문 내용입니다.</p></main></body></html>',
  )
  assert.match(cleaned.text, /본문 내용입니다/)
  assert.doesNotMatch(cleaned.text, /alert\(1\)|color:red/)
})

test('readAttachment handles both inline small documents and worker-offloaded large CSVs', async () => {
  const smallDocx = zipSync({
    'word/document.xml': Buffer.from(
      '<w:document><w:body><w:p><w:r><w:t>짧은 문서</w:t></w:r></w:p></w:body></w:document>',
    ),
  })
  const smallOut = await readAttachment({
    name: 'brief.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    data: Buffer.from(smallDocx).toString('base64'),
  })
  assert.match(smallOut.text ?? '', /짧은 문서/)

  // > 256 KiB triggers worker_threads offload in readAttachment
  const lines = ['colA,colB']
  for (let i = 0; i < 12_000; i++) lines.push(`row-${i},value-${i}-padding-payload`)
  const bigCsv = Buffer.from(lines.join('\n'))
  assert.ok(bigCsv.byteLength > 256 * 1024)
  const bigOut = await readAttachment({
    name: 'large.csv',
    mimeType: 'text/csv',
    data: bigCsv.toString('base64'),
  })
  assert.match(bigOut.text ?? '', /colA/)
  assert.match(bigOut.text ?? '', /row-0/)
})
