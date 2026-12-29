import { homedir } from 'node:os'
import { basename, isAbsolute, resolve, sep } from 'node:path'
import { digest, type Tree } from './files.ts'
import type { BuildResult, Destinations, ExecutionConfig, Publication } from './types.ts'

function separate(path: string, others: string[]) {
  if (
    !isAbsolute(path) ||
    resolve(path) !== path ||
    path === sep ||
    path === homedir() ||
    path.length > 500 ||
    /[\x00-\x1f\x7f]/.test(path) ||
    others.some((p) => path === p || path.startsWith(p + sep) || p.startsWith(path + sep))
  )
    throw new Error('게시 경로는 작업 폴더 및 실행기 저장소와 분리된 절대 경로여야 합니다.')
}

// This configuration belongs only to an interactive, paired process. The web
// protocol never accepts a repository URL, a destination path or a shell command.
export function destinationsFromEnv(env: NodeJS.ProcessEnv, config: ExecutionConfig): Destinations {
  const roots = [config.stateDir, ...config.localRoots]
  const out: Destinations = {}
  const git = env.IDK_PUBLISH_GIT
  if (git) {
    if (isAbsolute(git)) {
      separate(git, roots)
      roots.push(git)
    } else {
      const url = URL.parse(git)
      if (
        !url ||
        !/^ssh:\/\/git@[a-zA-Z0-9][\w.-]*(?::\d+)?(?:\/[a-zA-Z0-9_.-]+)+\.git$/.test(git) ||
        git.length > 500 ||
        git.includes('..') ||
        git.includes('/./') ||
        git.includes('/-')
      )
        throw new Error(
          'IDK_PUBLISH_GIT에는 ssh://git@호스트/소유자/저장소.git 또는 로컬 bare 저장소를 지정하세요.',
        )
    }
    out.git = git
  }
  const root = env.IDK_PUBLISH_SITE_DIR
  const base = env.IDK_PUBLISH_SITE_URL
  if (root || base) {
    const url = base && URL.parse(base)
    const server = URL.parse(env.IDK_SERVER || 'http://127.0.0.1:4310')
    if (
      !root ||
      !url ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      url.origin === server?.origin ||
      url.href.length > 500 ||
      url.href.includes('?') ||
      url.href.includes('#')
    )
      throw new Error('정적 사이트는 전용 폴더와 idk와 출처가 다른 HTTPS 공개 주소를 함께 지정하세요.')
    separate(root, roots)
    out.site = { root, base: url.href.replace(/\/?$/, '/') }
  }
  return out
}

export function publishedFile(id: string) {
  return 'idk-' + id + '.html'
}

export function gitTargetName(target: string) {
  return isAbsolute(target) ? '로컬 Git · ' + basename(target) : target
}

export function sealFor(type: 'site' | 'git', target: string, id: string, contentHash: string) {
  return digest(JSON.stringify(['idk-publish-v1', type, target, id, contentHash]))
}

export function publicationFor(
  config: ExecutionConfig,
  build: BuildResult,
  zipHash: string,
  tree: Tree,
): Publication | undefined {
  if (
    !config.destinations ||
    build.error ||
    build.checks.some((c) => c.status === 'failed' || c.status === 'unknown')
  )
    return
  const { git, site } = config.destinations
  const passed = (name: string) => build.checks.some((c) => c.name === name && c.status === 'passed')
  const browsers = passed('browser 1440×900') && passed('browser 390×844')
  const out: Publication = {}
  if (git && tree.size && (passed('test') || passed('build') || browsers)) {
    out.git = {
      name: gitTargetName(git),
      seal: sealFor('git', git, build.buildId, zipHash),
      paths: [...tree.keys()].sort(),
      parented: true,
    }
  }
  if (site && build.preview && !build.previewTruncated && browsers && passed('preview')) {
    out.site = {
      name: site.base + publishedFile(build.buildId),
      seal: sealFor('site', JSON.stringify(site), build.buildId, digest(build.preview)),
    }
  }
  return out.git || out.site ? out : undefined
}
