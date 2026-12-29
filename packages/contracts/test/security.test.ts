import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertSafeZip, redactSensitive, ZipValidationError } from '@idk/contracts'

/** Build a valid non-overlapping STORED ZIP archive using pure Uint8Array (no external zip dep). */
function makeValidStoredZip(entries: Array<[string, Uint8Array]>): Uint8Array {
  const localParts: Uint8Array[] = []
  const cdParts: Uint8Array[] = []
  let localOffset = 0
  let cdSize = 0
  for (const [rawName, data] of entries) {
    const name = new TextEncoder().encode(rawName)
    const lfh = new Uint8Array(30 + name.length)
    const lv = new DataView(lfh.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, 0, true)
    lv.setUint32(18, data.byteLength, true)
    lv.setUint32(22, data.byteLength, true)
    lv.setUint16(26, name.length, true)
    lfh.set(name, 30)
    localParts.push(lfh, data)

    const cdh = new Uint8Array(46 + name.length)
    const cv = new DataView(cdh.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, 0, true)
    cv.setUint32(20, data.byteLength, true)
    cv.setUint32(24, data.byteLength, true)
    cv.setUint16(28, name.length, true)
    cv.setUint32(42, localOffset, true)
    cdh.set(name, 46)
    cdParts.push(cdh)
    cdSize += cdh.length
    localOffset += lfh.length + data.byteLength
  }
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, localOffset, true)

  const out = new Uint8Array(localOffset + cdSize + eocd.length)
  let pos = 0
  for (const part of localParts) {
    out.set(part, pos)
    pos += part.length
  }
  for (const part of cdParts) {
    out.set(part, pos)
    pos += part.length
  }
  out.set(eocd, pos)
  return out
}

/** Build a synthetic STORED overlapping ZIP bomb where N Central Directory entries
 * all point to the same 1 MiB local payload while spoofing originalSize = 0. */
function makeOverlappingStoredZip(
  entryCount: number,
  payloadBytes: number,
  spoofOriginalSize = 0,
): Uint8Array {
  const payload = new Uint8Array(payloadBytes)
  payload.fill(0x41)
  const firstName = new TextEncoder().encode('ppt/slides/slide1.xml')

  // Single Local File Header + payload
  const lfh = new Uint8Array(30 + firstName.length)
  const lfhView = new DataView(lfh.buffer)
  lfhView.setUint32(0, 0x04034b50, true)
  lfhView.setUint16(4, 20, true)
  lfhView.setUint16(8, 0, true) // STORED
  lfhView.setUint32(18, payloadBytes, true) // compressedSize
  lfhView.setUint32(22, spoofOriginalSize, true) // spoofed uncompressedSize
  lfhView.setUint16(26, firstName.length, true)
  lfh.set(firstName, 30)

  const cdOffset = lfh.length + payload.length
  const cdChunks: Uint8Array[] = []
  let cdSize = 0
  for (let i = 0; i < entryCount; i++) {
    const name = new TextEncoder().encode(`ppt/slides/slide${i + 1}.xml`)
    const cdh = new Uint8Array(46 + name.length)
    const view = new DataView(cdh.buffer)
    view.setUint32(0, 0x02014b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, 20, true)
    view.setUint16(10, 0, true) // STORED
    view.setUint32(20, payloadBytes, true) // compressedSize
    view.setUint32(24, spoofOriginalSize, true) // spoofed uncompressedSize
    view.setUint16(28, name.length, true)
    view.setUint32(42, 0, true) // ALL point to local header offset 0!
    cdh.set(name, 46)
    cdChunks.push(cdh)
    cdSize += cdh.length
  }

  const eocd = new Uint8Array(22)
  const eocdView = new DataView(eocd.buffer)
  eocdView.setUint32(0, 0x06054b50, true)
  eocdView.setUint16(8, entryCount, true)
  eocdView.setUint16(10, entryCount, true)
  eocdView.setUint32(12, cdSize, true)
  eocdView.setUint32(16, cdOffset, true)

  const out = new Uint8Array(cdOffset + cdSize + eocd.length)
  out.set(lfh, 0)
  out.set(payload, lfh.length)
  let pos = cdOffset
  for (const chunk of cdChunks) {
    out.set(chunk, pos)
    pos += chunk.length
  }
  out.set(eocd, pos)
  return out
}

test('assertSafeZip accepts valid non-overlapping STORED archives', () => {
  const stored = makeValidStoredZip([
    ['a.txt', new TextEncoder().encode('hello')],
    ['b.txt', new TextEncoder().encode('world')],
  ])
  assert.doesNotThrow(() => assertSafeZip(stored, { maxTotalBytes: 1024 * 1024 }))
})

test('assertSafeZip rejects overlapping STORED ZIP bomb with spoofed originalSize in milliseconds', () => {
  const bomb = makeOverlappingStoredZip(30, 512 * 1024, 0)
  const start = performance.now()
  assert.throws(
    () => assertSafeZip(bomb, { maxTotalBytes: 20 * 1024 * 1024, maxEntryBytes: 10 * 1024 * 1024 }),
    (err: unknown) => err instanceof ZipValidationError && err.reason === 'invalid',
  )
  assert.ok(performance.now() - start < 100)
})

test('assertSafeZip rejects overlapping STORED entries even when size === originalSize', () => {
  const bomb = makeOverlappingStoredZip(10, 64 * 1024, 64 * 1024)
  assert.throws(
    () => assertSafeZip(bomb, { maxTotalBytes: 20 * 1024 * 1024, maxEntryBytes: 10 * 1024 * 1024 }),
    /겹치는 압축 항목/,
  )
})

test('assertSafeZip rejects excessive Central Directory scan counts', () => {
  const files: Array<[string, Uint8Array]> = []
  for (let i = 0; i < 20; i++) files.push([`f${i}.txt`, new Uint8Array([i])])
  const archive = makeValidStoredZip(files)
  assert.throws(
    () => assertSafeZip(archive, { maxScanEntries: 10 }),
    (err: unknown) => err instanceof ZipValidationError && err.reason === 'oversized',
  )
})

test('redactSensitive masks DB URLs, PEM keys, AWS/Vercel/Brave keys, JWTs, and auth headers', () => {
  const sample = [
    'connect failed: postgresql://idk_user:superSecret99@db.internal:5432/idk',
    'postgres://admin:p4ss@127.0.0.1/app redis://default:rpass@cache:6379 s3://key:sec@bucket',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA12345\n-----END RSA PRIVATE KEY-----',
    'aws=AKIAIOSFODNN7EXAMPLE temp=ASIAIOSFODNN7EXAMPLE',
    'vercel=vcp_1234567890abcdef brave=BSA1234567890abcdef12345',
    'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    'runner=idkr_' + 'a'.repeat(64),
    'authorization: Bearer secret-token-123',
  ].join('\n')

  const redacted = redactSensitive(sample)
  for (const leak of [
    'superSecret99',
    'p4ss',
    'rpass',
    'MIIEowIBAAKCAQEA12345',
    'AKIAIOSFODNN7EXAMPLE',
    'ASIAIOSFODNN7EXAMPLE',
    'vcp_1234567890abcdef',
    'BSA1234567890abcdef12345',
    'eyJhbGciOiJIUzI1NiJ9',
    'a'.repeat(64),
    'secret-token-123',
  ]) {
    assert.equal(redacted.includes(leak), false, `secret leaked: ${leak}`)
  }
  assert.ok(redacted.includes('postgresql://[redacted]@db.internal:5432/idk'))
  assert.ok(redacted.includes('redis://[redacted]@cache:6379'))
})
