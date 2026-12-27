import type { Artifact, BuildPayload, Job, Options, Source, Via } from '@idk/contracts'

export const messages: Record<Job['status'], string> = {
  queued: '대기 중',
  running: '실행 중',
  cancelled: '취소됨',
  unknown: '확인 불가',
  succeeded: '실행 종료',
  failed: '실패',
}

export function channel(via: Via, options: Options) {
  return via === 'server' ? options.server : options.runner.connected ? options.remote : undefined
}
export function sourceOf(job?: Job): Source | undefined {
  return job?.payload.source as Source | undefined
}
export function sameSource(a?: Source, b?: Source) {
  return a?.ref === b?.ref && a?.kind === b?.kind
}
export function checkedPath(path: string) {
  const parts = path.split('/')
  return (
    !!path &&
    path.length <= 500 &&
    !/[\\:\x00-\x1f\x7f]/.test(path) &&
    parts.every(
      (p) =>
        p && !['.', '..', '.git', '__proto__', 'prototype', 'constructor'].includes(p) && !/^\.env/i.test(p),
    )
  )
}

export function parseCommand(raw: string): string[] | undefined {
  const value = raw.trim()
  if (!value) return undefined
  let words: string[] = []
  if (value.startsWith('[')) {
    try {
      words = JSON.parse(value)
    } catch {
      throw new Error('명령 배열의 따옴표와 쉼표를 확인해 주세요.')
    }
  } else {
    let current = '',
      quote = '',
      escaped = false,
      active = false
    for (const char of value) {
      if (escaped) {
        current += char
        escaped = false
        active = true
        continue
      }
      if (char === '\\' && quote !== "'") {
        escaped = true
        continue
      }
      if (quote) {
        if (char === quote) quote = ''
        else current += char
        continue
      }
      if (char === "'" || char === '"') {
        quote = char
        active = true
        continue
      }
      if (/\s/.test(char)) {
        if (active) words.push(current)
        current = ''
        active = false
        continue
      }
      if (/[|;&<>]/.test(char))
        throw new Error('명령마다 실행 파일과 인수를 한 줄씩 입력해 주세요. 셸 연산자는 지원하지 않습니다.')
      current += char
      active = true
    }
    if (escaped || quote) throw new Error('명령의 닫는 따옴표를 확인해 주세요.')
    if (active) words.push(current)
  }
  if (
    !Array.isArray(words) ||
    !words[0] ||
    words.length > 48 ||
    words.some((w) => typeof w !== 'string' || w.includes('\0') || w.length > 1024)
  )
    throw new Error('명령 형식이나 길이를 확인해 주세요.')
  return words
}

export function commandText(words?: string[]) {
  if (!words) return ''
  return words.every((w) => w && /^[\p{L}\p{N}@/._:+%=-]+$/u.test(w))
    ? words.join(' ')
    : JSON.stringify(words)
}

export function runCommands(
  build: string,
  test: string,
  dev: string,
  port: string,
): BuildPayload['commands'] {
  const value = port.trim() ? Number(port) : undefined
  if (value !== undefined && (!Number.isInteger(value) || value < 1024 || value > 65535))
    throw new Error('개발 서버 포트는 1024~65535 사이의 정수입니다.')
  return { build: parseCommand(build), test: parseCommand(test), dev: parseCommand(dev), port: value }
}

export function language(file: string) {
  const types: Record<string, string> = {
    mjs: 'javascript',
    cjs: 'javascript',
    js: 'javascript',
    jsx: 'javascript',
    json: 'json',
    ts: 'typescript',
    tsx: 'typescript',
    htm: 'html',
    html: 'html',
    xml: 'xml',
    svg: 'xml',
    css: 'css',
    md: 'markdown',
    py: 'python',
    rs: 'rust',
    go: 'go',
    yml: 'yaml',
    yaml: 'yaml',
    sh: 'shell',
    sql: 'sql',
  }
  return types[file.split('.').at(-1)?.toLowerCase() || ''] || 'plaintext'
}
export function sizeOf(files: Artifact['files']) {
  return new TextEncoder().encode(Object.values(files).join('')).length
}
export function sizeLabel(bytes: number) {
  return bytes >= 1024 * 1024
    ? (bytes / (1024 * 1024)).toFixed(1) + ' MB'
    : bytes >= 1024
      ? (bytes / 1024).toFixed(1) + ' KB'
      : bytes + ' B'
}
export function sameFiles(a: Artifact['files'], b: Artifact['files']) {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((name) => Object.hasOwn(b, name) && a[name] === b[name])
  )
}
