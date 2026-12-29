// Pure Uint8Array ZIP Central Directory validator run before decompression.
// Blocks overlapping-entry ZIP bombs, STORED size/originalSize spoofing,
// excessive Central Directory scans, unsupported compression methods, and ZIP64 evasion.

const SIG_EOCD = 0x06054b50
const SIG_ZIP64_LOCATOR = 0x07064b50
const SIG_CDH = 0x02014b50
const SIG_LFH = 0x04034b50

export class ZipValidationError extends Error {
  readonly reason: 'invalid' | 'oversized'
  constructor(reason: 'invalid' | 'oversized', message: string) {
    super(message)
    this.name = 'ZipValidationError'
    this.reason = reason
  }
}

export type ZipBounds = {
  maxScanEntries?: number
  maxEntryBytes?: number
  maxTotalBytes?: number
  maxAcceptedEntries?: number
  accept?: (name: string) => boolean
}

const utf8 = new TextDecoder('utf-8', { fatal: false })

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>>
    0
  )
}

export function assertSafeZip(bytes: Uint8Array, bounds: ZipBounds = {}): void {
  const len = bytes.byteLength
  if (len < 22) throw new ZipValidationError('invalid', '유효한 압축 파일이 아닙니다.')

  const maxScanEntries = bounds.maxScanEntries ?? 10_000
  const maxEntryBytes = bounds.maxEntryBytes
  const maxTotalBytes = bounds.maxTotalBytes
  const maxAcceptedEntries = bounds.maxAcceptedEntries
  const accept = bounds.accept

  // Locate End of Central Directory scanning backward within max 64KiB comment window.
  const minPos = Math.max(0, len - 22 - 65_535)
  let eocd = -1
  for (let i = len - 22; i >= minPos; i--) {
    if (readU32(bytes, i) === SIG_EOCD) {
      const commentLen = readU16(bytes, i + 20)
      if (i + 22 + commentLen === len) {
        eocd = i
        break
      }
    }
  }
  if (eocd < 0) throw new ZipValidationError('invalid', '압축 파일의 중앙 디렉터리를 찾을 수 없습니다.')

  // Reject ZIP64 locator / sentinel values: all idk archives are strictly <= 36 MiB.
  if (eocd >= 20 && readU32(bytes, eocd - 20) === SIG_ZIP64_LOCATOR) {
    throw new ZipValidationError('oversized', 'ZIP64 압축 파일은 지원하지 않습니다.')
  }

  const diskEntries = readU16(bytes, eocd + 8)
  const totalEntries = readU16(bytes, eocd + 10)
  const cdSize = readU32(bytes, eocd + 12)
  const cdOffset = readU32(bytes, eocd + 16)

  if (
    diskEntries === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    diskEntries !== totalEntries
  ) {
    throw new ZipValidationError('oversized', '지원하지 않거나 손상된 압축 헤더입니다.')
  }

  if (totalEntries > maxScanEntries) {
    throw new ZipValidationError('oversized', '압축 파일의 항목 수가 허용 한도를 초과합니다.')
  }

  if (cdOffset + cdSize > eocd) {
    throw new ZipValidationError('invalid', '압축 파일의 중앙 디렉터리 범위가 올바르지 않습니다.')
  }

  const spans: Array<[number, number]> = []
  let offset = cdOffset
  let acceptedCount = 0
  let acceptedTotal = 0

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > cdOffset + cdSize) {
      throw new ZipValidationError('invalid', '압축 파일 항목 헤더가 손상되었습니다.')
    }
    if (readU32(bytes, offset) !== SIG_CDH) {
      throw new ZipValidationError('invalid', '압축 파일 중앙 디렉터리 서명이 올바르지 않습니다.')
    }

    const compression = readU16(bytes, offset + 10)
    const compressedSize = readU32(bytes, offset + 20)
    const uncompressedSize = readU32(bytes, offset + 24)
    const nameLen = readU16(bytes, offset + 28)
    const extraLen = readU16(bytes, offset + 30)
    const commentLen = readU16(bytes, offset + 32)
    const localHeaderOffset = readU32(bytes, offset + 42)

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new ZipValidationError('oversized', 'ZIP64 항목은 지원하지 않습니다.')
    }

    if (compression !== 0 && compression !== 8) {
      throw new ZipValidationError('invalid', '지원하지 않는 압축 방식이 포함되어 있습니다.')
    }

    if (compression === 0 && compressedSize !== uncompressedSize) {
      throw new ZipValidationError('invalid', '비압축 항목의 크기 메타데이터가 일치하지 않습니다.')
    }

    if (compression === 8 && compressedSize === 0 && uncompressedSize > 0) {
      throw new ZipValidationError('invalid', '압축 항목의 크기 메타데이터가 올바르지 않습니다.')
    }

    const nextOffset = offset + 46 + nameLen + extraLen + commentLen
    if (nextOffset > cdOffset + cdSize) {
      throw new ZipValidationError('invalid', '압축 파일 항목 길이가 중앙 디렉터리를 벗어납니다.')
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new ZipValidationError('invalid', '압축 항목의 로컬 헤더 위치가 올바르지 않습니다.')
    }
    if (readU32(bytes, localHeaderOffset) !== SIG_LFH) {
      throw new ZipValidationError('invalid', '압축 항목의 로컬 헤더 서명이 올바르지 않습니다.')
    }

    const lfhNameLen = readU16(bytes, localHeaderOffset + 26)
    const lfhExtraLen = readU16(bytes, localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > cdOffset) {
      throw new ZipValidationError('invalid', '압축 항목 데이터가 중앙 디렉터리와 겹칩니다.')
    }

    spans.push([localHeaderOffset, dataEnd])

    const name = utf8.decode(bytes.subarray(offset + 46, offset + 46 + nameLen))
    if (!accept || accept(name)) {
      const effectiveSize = Math.max(uncompressedSize, compressedSize)
      if (maxAcceptedEntries !== undefined && acceptedCount >= maxAcceptedEntries) {
        throw new ZipValidationError('oversized', '압축 파일의 허용 항목 수를 초과합니다.')
      }
      if (maxEntryBytes !== undefined && effectiveSize > maxEntryBytes) {
        throw new ZipValidationError('oversized', '압축 파일의 항목 크기가 허용 한도를 초과합니다.')
      }
      if (maxTotalBytes !== undefined && acceptedTotal + effectiveSize > maxTotalBytes) {
        throw new ZipValidationError('oversized', '압축 파일의 전체 크기가 허용 한도를 초과합니다.')
      }
      acceptedCount++
      acceptedTotal += effectiveSize
    }

    offset = nextOffset
  }

  // Reject any overlapping local file records (classic overlapping ZIP bomb defense).
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (let i = 1; i < spans.length; i++) {
    if (spans[i]![0] < spans[i - 1]![1]) {
      throw new ZipValidationError('invalid', '서로 겹치는 압축 항목이 감지되어 파일을 거부했습니다.')
    }
  }
}
