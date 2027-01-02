import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const MERGIRAF_TIMEOUT_MS = 10_000

export type SidecarMergeResult = {
  content: string
  usedFallback: boolean
  hadConflicts: boolean
}

/**
 * Optional runner-side Mergiraf 3-way structural merge wrapper.
 * Runs only when IDK_MERGIRAF_BIN is explicitly configured on the user's PC.
 * Falls back cleanly with usedFallback=true when absent, timed out, or failing.
 */
export async function runMergirafMerge(
  filename: string,
  baseContent: string,
  oursContent: string,
  theirsContent: string,
  signal?: AbortSignal,
  mergirafBin = process.env.IDK_MERGIRAF_BIN,
): Promise<SidecarMergeResult> {
  if (!mergirafBin?.trim()) {
    return { content: oursContent, usedFallback: true, hadConflicts: false }
  }
  const dir = await mkdtemp(join(tmpdir(), 'idk-mergiraf-'))
  const ext = filename.includes('.')
    ? '.' +
      filename
        .split('.')
        .pop()!
        .replace(/[^a-zA-Z0-9]/g, '')
    : '.txt'
  const basePath = join(dir, `base${ext}`)
  const oursPath = join(dir, `ours${ext}`)
  const theirsPath = join(dir, `theirs${ext}`)
  const mergedSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(MERGIRAF_TIMEOUT_MS)])
    : AbortSignal.timeout(MERGIRAF_TIMEOUT_MS)
  try {
    await Promise.all([
      writeFile(basePath, baseContent, 'utf8'),
      writeFile(oursPath, oursContent, 'utf8'),
      writeFile(theirsPath, theirsContent, 'utf8'),
    ])
    try {
      await execute(mergirafBin.trim(), ['merge', basePath, oursPath, theirsPath], {
        signal: mergedSignal,
        timeout: MERGIRAF_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      })
      const content = await readFile(oursPath, 'utf8')
      return { content, usedFallback: false, hadConflicts: content.includes('<<<<<<<') }
    } catch {
      const content = await readFile(oursPath, 'utf8').catch(() => oursContent)
      const looksMerged = content !== oursContent && content.includes('<<<<<<<')
      return {
        content: looksMerged ? content : oursContent,
        usedFallback: !looksMerged,
        hadConflicts: looksMerged,
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
