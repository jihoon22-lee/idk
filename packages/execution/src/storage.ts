import { publicationFor } from './destinations.ts'
import { randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createTwoFilesPatch } from 'diff'
import {
  archive,
  asText,
  assertOwner,
  digest,
  extract,
  fingerprint,
  localRoot,
  readDirectory,
  safeName,
  type Tree,
} from './files.ts'
import type {
  ApplyRequest,
  ApplyResult,
  BuildReference,
  BuildResult,
  ExecutionConfig,
  Source,
} from './types.ts'

export function makeDiff(base: Tree, next: Tree) {
  const changedPaths = [...new Set([...base.keys(), ...next.keys()])]
    .sort()
    .filter((name) => !base.get(name)?.equals(next.get(name) ?? Buffer.alloc(0)) || !next.has(name))
  const max = 384 * 1024
  const deadline = performance.now() + 1500
  let diff = '',
    complete = true
  for (const name of changedPaths) {
    if (diff.length > max || performance.now() > deadline) {
      complete = false
      break
    }
    const old = base.get(name),
      current = next.get(name)
    const before = old ? asText(old) : '',
      after = current ? asText(current) : ''
    const patch =
      before !== undefined && after !== undefined && before.length + after.length <= max
        ? createTwoFilesPatch(
            old ? 'a/' + name : '/dev/null',
            current ? 'b/' + name : '/dev/null',
            before,
            after,
            undefined,
            undefined,
            { context: 3, timeout: 150, maxEditLength: 4096 },
          )
        : undefined
    if (patch === undefined || diff.length + patch.length > max) {
      diff += '[binary or large change: ' + name + ']\n'
      complete = false
    } else {
      diff += patch
    }
  }
  if (!complete) diff += '\n[Incomplete diff — download the source archive for review]\n'
  return { diff, changedPaths, complete }
}

interface Manifest {
  gitSeal?: string
  gitTree?: string
  siteSeal?: string
  page?: string
  version: 1
  canApply: boolean
  source?: Source
  sourceDigest?: string
  changes: string[]
  archiveDigest: string
}

function storagePath(config: ExecutionConfig, ref: BuildReference) {
  assertOwner(ref.owner)
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(ref.buildId)) throw new Error('Invalid build ID')
  return join(config.stateDir, 'builds', digest(ref.owner), ref.buildId)
}

async function reserve(directory: string, bytes: number, max: number) {
  const lock = join(directory, '.saving')
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(lock, { mode: 0o700 })
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 100)
        throw new Error('Build storage is busy or its lock needs review')
      await delay(50)
    }
  }
  try {
    let count = 1
    for await (const entry of await opendir(directory)) {
      if (entry.name === '.saving' || !entry.isDirectory()) continue
      count++
      for (const file of ['source.zip', 'build.json']) {
        const stat = await metadata(join(directory, entry.name, file))
        bytes += stat?.size ?? 0
      }
      if (count > 2048 || bytes > max) break
    }
    if (count > 2048 || bytes > max)
      throw new Error('Project build archive limit reached. Review stored builds on the runner.')
    return () => rmdir(lock)
  } catch (error) {
    await rmdir(lock)
    throw error
  }
}

export async function saveBuild(
  config: ExecutionConfig,
  owner: string,
  result: BuildResult,
  source: Source | undefined,
  tree: Tree,
) {
  const root = storagePath(config, { owner, buildId: result.buildId })
  const zipped = archive(tree)
  const archiveDigest = digest(zipped)
  const publication = publicationFor(config, result, archiveDigest, tree)
  if (publication) result.publication = publication
  const manifest: Manifest = {
    gitSeal: publication?.git?.seal,
    gitTree: publication?.git ? fingerprint(tree) : undefined,
    siteSeal: publication?.site?.seal,
    page: publication?.site ? result.preview : undefined,
    version: 1,
    canApply: result.canApply,
    source,
    sourceDigest: result.sourceDigest,
    changes: result.changedPaths,
    archiveDigest,
  }
  const json = JSON.stringify(manifest)
  await mkdir(dirname(root), { recursive: true, mode: 0o700 })
  const release = await reserve(
    dirname(root),
    zipped.length + Buffer.byteLength(json),
    (config.storageMiB ?? 512) * 1024 * 1024,
  )
  try {
    await mkdir(root, { mode: 0o700 })
    try {
      // Publish the manifest last so a partial write cannot authorize an application.
      await writeFile(join(root, 'source.zip'), zipped, { flag: 'wx', mode: 0o600 })
      await writeFile(join(root, 'build.json'), json, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      await rm(root, { recursive: true, force: true })
      throw error
    }
  } finally {
    await release()
  }
}

export async function loadBuild(config: ExecutionConfig, ref: BuildReference, signal: AbortSignal) {
  const root = storagePath(config, ref)
  signal.throwIfAborted()
  try {
    const manifest: Manifest = JSON.parse(await readFile(join(root, 'build.json'), 'utf8'))
    const bytes = await readFile(join(root, 'source.zip'), { signal })
    if (manifest.version !== 1 || digest(bytes) !== manifest.archiveDigest) throw new Error('Corrupted build')
    return { manifest, bytes }
  } catch {
    signal.throwIfAborted()
    throw new Error('Build unavailable or integrity check failed')
  }
}

function isMissing(err: unknown) {
  return !!err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT'
}

async function metadata(path: string) {
  try {
    return await lstat(path)
  } catch (err) {
    if (!isMissing(err)) throw err
  }
}

interface Target {
  name: string
  path: string
  root: FileHandle
  old?: Buffer
  stat?: Stats
  next?: Buffer
  staged?: string
  sidecar?: string
  wrote?: boolean
}

async function prepareTarget(
  root: string,
  name: string,
  before: Tree,
  after: Tree,
  dirs: Set<string>,
): Promise<Target> {
  let parent = root
  const parts = name.split('/')
  const file = parts.pop()!
  for (const component of parts) {
    parent = join(parent, component)
    const existing = await metadata(parent)
    if (!existing) {
      if ((await realpath(dirname(parent))) !== dirname(parent)) throw new Error('Source directory changed')
      await mkdir(parent, { mode: 0o755 })
      dirs.add(parent)
    } else if (!existing.isDirectory()) throw new Error('Refusing to traverse a symlink or file')
  }
  const handle = await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    // Address the opened directory by descriptor. A concurrent symlink swap cannot
    // redirect subsequent writes through a new pathname.
    const anchor = '/proc/self/fd/' + handle.fd
    if ((await realpath(anchor)) !== parent) throw new Error('Original directory changed')
    const path = join(anchor, file)
    const stat = await metadata(path)
    const old = before.get(name),
      next = after.get(name)
    if ((stat && (!stat.isFile() || !old)) || (!stat && old))
      throw new Error('Original file cannot be safely replaced')
    const target: Target = { name, path, root: handle, old, stat, next }
    if (next) {
      const staged = join(anchor, '.idk-stage-' + randomUUID())
      try {
        await writeFile(staged, next, { flag: 'wx', mode: stat ? stat.mode & 0o777 : 0o644 })
        target.staged = staged
      } catch (err) {
        await unlink(staged).catch(() => {})
        throw err
      }
    }
    return target
  } catch (err) {
    await handle.close()
    throw err
  }
}

async function commitTarget(target: Target) {
  const { stat, path, old } = target
  if (stat && old) {
    const now = await lstat(path)
    if (!now.isFile() || now.ino !== stat.ino || now.dev !== stat.dev || now.mtimeMs !== stat.mtimeMs)
      throw new Error('Source changed while applying')
    const saved = join(dirname(path), '.idk-replaced-' + randomUUID())
    await rename(path, saved)
    target.sidecar = saved
    const moved = await lstat(saved)
    if (
      !moved.isFile() ||
      moved.ino !== stat.ino ||
      moved.dev !== stat.dev ||
      !(await readFile(saved)).equals(old)
    )
      throw new Error('Source changed while applying')
  }
  if (target.staged) {
    // link() exclusively creates a file; a competing writer cannot be overwritten.
    await link(target.staged, path)
    target.wrote = true
  }
}

async function rollbackTarget(target: Target) {
  if (target.wrote && target.next) {
    const current = await metadata(target.path)
    if (current && current.isFile() && (await readFile(target.path)).equals(target.next))
      await unlink(target.path)
    else if (current) throw new Error('Concurrent modification during rollback')
  }
  if (target.sidecar) {
    await link(target.sidecar, target.path)
    await unlink(target.sidecar)
  }
}

/** Writes only explicitly selected changes to the original exact project.
 * Linux directory handles are intentional. An unsafe fallback is not offered.
 */
export async function apply(
  config: ExecutionConfig,
  req: ApplyRequest,
  signal: AbortSignal,
): Promise<ApplyResult> {
  if (process.platform !== 'linux') throw new Error('Source application requires a Linux runner')
  const { manifest, bytes } = await loadBuild(config, req, signal)
  if (!manifest.canApply || manifest.source?.kind !== 'local') throw new Error('This build is not applicable')
  const selected = req.paths ?? manifest.changes
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    new Set(selected).size !== selected.length ||
    !selected.every((n) => safeName(n) && manifest.changes.includes(n))
  )
    throw new Error('Choose changed files from this build')
  const root = await localRoot(config, manifest.source.ref)
  const lock = join(config.stateDir, 'applying-' + digest(root))
  try {
    await mkdir(lock, { mode: 0o700 })
  } catch {
    throw new Error('Another application is in progress or the application lock needs review')
  }
  const targets: Target[] = []
  const dirs = new Set<string>()
  let committed = false
  try {
    const base = await readDirectory(root, signal)
    if (fingerprint(base) !== manifest.sourceDigest)
      throw new Error('Source changed since this build. Inspect and build again.')
    const tree = extract(bytes)
    for (const name of selected) {
      signal.throwIfAborted()
      targets.push(await prepareTarget(root, name, base, tree, dirs))
    }
    for (const target of targets) {
      signal.throwIfAborted()
      await commitTarget(target)
      if (target.next) base.set(target.name, target.next)
      else base.delete(target.name)
    }
    committed = true
    for (const t of targets) if (t.sidecar) await unlink(t.sidecar)
    return { applied: selected, digest: fingerprint(base) }
  } catch (err) {
    if (committed) throw new Error('Selected changes were applied, but temporary file cleanup needs review')
    const failed: string[] = []
    for (const target of targets.reverse()) {
      try {
        await rollbackTarget(target)
      } catch {
        failed.push(target.name)
      }
    }
    if (failed.length)
      throw new Error(
        'Concurrent edits detected. Review original files and .idk-replaced-* for: ' + failed.join(', '),
      )
    throw err
  } finally {
    for (const target of targets) {
      if (target.staged) await unlink(target.staged).catch(() => {})
      await target.root.close()
    }
    if (!committed) for (const dir of [...dirs].reverse()) await rmdir(dir).catch(() => {})
    await rmdir(lock)
  }
}
