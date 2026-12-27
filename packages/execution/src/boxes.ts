import type { Tree } from './files.ts'
import type { ExecutionConfig, ExecutionOptions } from './types.ts'

export interface Output {
  code: number
  stdout: string
  stderr: string
}
export interface RunOptions {
  /** Capture stdout, including the protocol result. It is never copied to logs. */
  capture?: boolean
}
export interface Box {
  start(): Promise<void>
  install(manifests: Tree): Promise<Output>
  write(files: Tree): Promise<void>
  run(argv: string[], options?: RunOptions): Promise<Output>
  close(): Promise<void>
}

export type BoxFactory = (config: ExecutionConfig, options: ExecutionOptions) => Box

export const maxResponse = 6 * 1024 * 1024

export function limitedLog(callback?: (line: string) => void) {
  let remaining = 48 * 1024
  return (line: string) => {
    if (!callback || !remaining) return
    const trimmed = line
      .replace(/\x1b\[[\d;]*[a-zA-Z]/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, Math.min(remaining, 1400))
    if (!trimmed) return
    callback(trimmed)
    remaining -= trimmed.length
    if (!remaining) callback('[output truncated]')
  }
}

export function beginTask(opts: ExecutionOptions, argv: string[], capture = false) {
  if (!capture) opts.onLog?.('$ ' + argv[0] + ' …')
  let stdout = ''
  let stderr = ''
  function add(data: Buffer, isError: boolean) {
    const line = data.toString('utf8')
    if (!capture || isError) opts.onLog?.(line)
    if (isError) stderr = (stderr + line).slice(-4096)
    else if (capture && stdout.length + line.length > maxResponse)
      throw new Error('Output exceeded the preview budget')
    else stdout = capture ? stdout + line : (stdout + line).slice(-4096)
  }
  return { add, finish: (code: number): Output => ({ code, stdout, stderr }) }
}
