import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, link, lstat, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { digest, extract, fingerprint, type Tree } from './files.ts'
import { publishedFile, sealFor } from './destinations.ts'
import { loadBuild } from './storage.ts'
import type { ExecutionConfig, ExecutionOptions, PublishApproval, PublishRequest } from './types.ts'

async function checkDirectory(path: string) {
  if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
    throw new Error('게시 폴더의 경로나 유형이 변경됐습니다.')
}

// Keep the compiled document in the same kind of opaque frame used for verification.
// The wrapper contains no runtime, cookies, URLs of this server or access to its API.
function webPage(preview: string) {
  const html = preview
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;')
  return (
    '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>idk</title><style>html,body,iframe{width:100%;height:100%;display:block;margin:0;border:0}</style></head><body><iframe title="idk" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" srcdoc="' +
    html +
    '"></iframe></body></html>'
  )
}

async function writePage(root: string, id: string, page: string, signal: AbortSignal) {
  const to = join(root, publishedFile(id))
  const staged = join(root, '.idk-' + randomUUID() + '.tmp')
  const contents = Buffer.from(webPage(page))
  await checkDirectory(root)
  await writeFile(staged, contents, { mode: 0o600, flag: 'wx' })
  try {
    await chmod(staged, 0o644)
    signal.throwIfAborted()
    // Creating a hard link is atomic and can never overwrite a previous publication.
    await link(staged, to)
    if (!(await readFile(to)).equals(contents)) throw new Error('Site content verification failed')
  } finally {
    await unlink(staged)
  }
}

class ParentHeadMissingError extends Error {}

function streamOf(tree: Tree, ref: string, build: string, baseSha?: string) {
  const message = 'Publish idk build ' + build
  const header =
    'commit ' +
    ref +
    '\ncommitter idk <idk@localhost> ' +
    Math.floor(Date.now() / 1000) +
    ' +0000\ndata ' +
    Buffer.byteLength(message) +
    '\n' +
    message +
    '\n'
  const parentDirective = baseSha ? 'from ' + baseSha + '\ndeleteall\n' : ''
  if (baseSha && !/^[0-9a-f]{40}$/.test(baseSha)) throw new Error('Invalid base commit')
  const chunks: Buffer[] = [Buffer.from(header + parentDirective)]
  for (const [path, bytes] of tree) {
    // File bytes are never passed through a checkout, hooks, executable filters or a shell.
    chunks.push(
      Buffer.from('M 100644 inline ' + JSON.stringify(path) + '\ndata ' + bytes.length + '\n'),
      bytes,
      Buffer.from('\n'),
    )
  }
  chunks.push(Buffer.from('\ndone\n'))
  return Buffer.concat(chunks)
}

async function sendGit(
  remote: string,
  id: string,
  tree: Tree,
  signal: AbortSignal,
  mode: 'orphan' | 'parented' = 'orphan',
) {
  const cwd = await mkdtemp(join(tmpdir(), 'idk-publish-'))
  const ref = 'refs/heads/idk/' + id
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: process.env.HOME,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: isAbsolute(remote) ? 'file' : 'ssh',
    SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
    GIT_SSH_COMMAND:
      'ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes -o ForwardAgent=no',
  }
  function git(args: string[], input?: Buffer) {
    signal.throwIfAborted()
    return new Promise<string>((resolve, reject) => {
      const child = execFile(
        'git',
        ['-c', 'core.hooksPath=/dev/null', ...args],
        {
          cwd,
          env,
          signal,
          timeout: 60_000,
          maxBuffer: 256 * 1024,
          encoding: 'utf8',
        },
        (error, stdout) =>
          error ? reject(new Error('Git command did not complete')) : resolve(stdout.trim()),
      )
      // A failed import can close its input early. The process exit is authoritative.
      child.stdin?.on('error', () => {})
      child.stdin?.end(input)
    })
  }
  try {
    if (isAbsolute(remote)) {
      await checkDirectory(remote)
      if ((await git(['--git-dir=' + remote, 'rev-parse', '--is-bare-repository'])) !== 'true')
        throw new Error('Choose a bare Git target')
    }
    await git(['init', '--bare', '--template=', '--quiet', '.'])
    let baseSha: string | undefined
    if (mode === 'parented') {
      const symrefOut = await git(['ls-remote', '--symref', remote, 'HEAD'])
      const lines = symrefOut.split(/\r?\n/).map((line) => line.trim())
      const headLine = lines.find((line) => /^[0-9a-f]{40}\tHEAD$/.test(line))
      baseSha = headLine?.slice(0, 40)
      if (!baseSha || !/^[0-9a-f]{40}$/.test(baseSha)) {
        throw new ParentHeadMissingError(
          '원격 저장소에 기본 브랜치(HEAD) 커밋이 없습니다. 기본 브랜치에 첫 커밋을 푸시하거나 독립 브랜치(orphan) 모드로 게시하세요.',
        )
      }
      try {
        await git(['fetch', '--no-tags', '--depth=1', remote, baseSha])
      } catch {
        const symLine = lines.find((line) => /^ref: refs\/heads\/[^\s\0]+\tHEAD$/.test(line))
        const symTarget = symLine?.slice(5, symLine.indexOf('\t'))
        if (!symTarget) throw new Error('Failed to fetch base commit')
        await git(['fetch', '--no-tags', '--depth=1', remote, symTarget])
        if ((await git(['rev-parse', '--verify', 'FETCH_HEAD'])) !== baseSha)
          throw new Error('Base commit mismatch')
      }
      if ((await git(['cat-file', '-t', baseSha])) !== 'commit') throw new Error('Invalid base commit')
    }
    await git(['fast-import', '--quiet', '--done'], streamOf(tree, ref, id, baseSha))
    const revision = await git(['rev-parse', '--verify', ref])
    if (!/^[0-9a-f]{40}$/.test(revision) || (await git(['ls-remote', '--refs', remote, ref])))
      throw new Error('Ref exists')
    if (baseSha && (await git(['rev-parse', '--verify', ref + '^'])) !== baseSha)
      throw new Error('Parent verification failed')
    // An empty expected value requires the remote ref not to exist, including concurrent pushes.
    await git(['push', '--porcelain', '--force-with-lease=' + ref + ':', remote, ref + ':' + ref])
    if ((await git(['ls-remote', '--refs', remote, ref])) !== revision + '\t' + ref)
      throw new Error('Unexpected revision')
    return revision
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function publishBuild(
  config: ExecutionConfig,
  request: PublishRequest,
  approve: PublishApproval,
  opts: ExecutionOptions,
) {
  const { channel, buildId, seal } = request
  const { signal } = opts
  const { manifest, bytes } = await loadBuild(config, request, signal)
  const { git, site } = config.destinations ?? {}
  const invalid = () => new Error('게시 대상 또는 검증 내용이 바뀌었습니다. 다시 실행하고 검토하세요.')
  const receipt = { channel, buildId, seal }
  opts.onLog?.('개인 실행기 터미널에서 게시 확인 대기 중')
  if (channel === 'site') {
    if (
      !site ||
      !manifest.page ||
      manifest.siteSeal !== seal ||
      seal !== sealFor('site', JSON.stringify(site), buildId, digest(manifest.page))
    )
      throw invalid()
    await approve('정적 화면 공개 · ' + site.base + publishedFile(buildId) + ' · 위치 ' + site.root, buildId)
    signal.throwIfAborted()
    try {
      await writePage(site.root, buildId, manifest.page, signal)
    } catch {
      throw new Error('정적 화면 게시를 확인하지 못했습니다. 대상 폴더에서 기존 파일과 권한을 확인하세요.')
    }
    opts.onLog?.('정적 파일 기록과 내용 확인 완료 · 외부 접속 미확인')
    return receipt
  }
  if (
    !git ||
    channel !== 'git' ||
    manifest.gitSeal !== seal ||
    seal !== sealFor('git', git, buildId, manifest.archiveDigest)
  )
    throw invalid()
  const gitMode = request.gitMode ?? 'orphan'
  if (gitMode !== 'orphan' && gitMode !== 'parented') throw invalid()
  const tree = extract(bytes)
  if (!tree.size || fingerprint(tree) !== manifest.gitTree) throw invalid()
  const branchKind = gitMode === 'parented' ? 'PR용 부모 커밋 기반 브랜치' : '새 독립 브랜치'
  await approve(
    '소스 전체 ' +
      tree.size +
      '개 파일 전송 · ' +
      git +
      ' · ' +
      branchKind +
      ' idk/' +
      buildId +
      ' · 원격 자동 배포가 시작될 수 있습니다',
    buildId,
  )
  signal.throwIfAborted()
  try {
    const revision = await sendGit(git, buildId, tree, signal, gitMode)
    opts.onLog?.('원격 브랜치 idk/' + buildId + ' · 커밋 ' + revision)
    return { ...receipt, revision }
  } catch (err) {
    if (err instanceof ParentHeadMissingError) throw err
    throw new Error(
      '원격 게시 여부를 확인하지 못했습니다. Git 접근 권한과 idk/' + buildId + ' 브랜치를 확인하세요.',
    )
  }
}
