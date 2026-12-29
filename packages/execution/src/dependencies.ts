import type { Tree } from './files.ts'

/** Only these files exist in the sandbox until registry access is closed. */
export function prepareDependencies(files: Tree) {
  const root = files.get('package.json')
  const pkg = root ? JSON.parse(root.toString('utf8')) : {}
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new SyntaxError('Invalid package.json')
  const pnpm = usesPnpm(files)
  const nested = pnpm || !!pkg.workspaces
  const deps = Object.assign(
    Object.create(null),
    pkg.dependencies,
    pkg.devDependencies,
    pkg.optionalDependencies,
    pkg.peerDependencies,
  )
  const manifests: Tree = new Map()
  if (root && (nested || Object.keys(deps).length)) {
    manifests.set('package.json', root)
    const allow = pnpm ? ['pnpm-lock.yaml', 'pnpm-workspace.yaml'] : ['package-lock.json']
    for (const [path, bytes] of files) {
      if (allow.includes(path) || (nested && path.endsWith('/package.json'))) manifests.set(path, bytes)
    }
  }
  return { manager: pnpm ? 'pnpm' : 'npm', manifests, scripts: pkg.scripts ?? {} }
}

export function usesPnpm(files: Tree) {
  if (files.has('pnpm-lock.yaml') || files.has('pnpm-workspace.yaml')) return true
  const root = files.get('package.json')
  return !!root && /^pnpm@/.test(JSON.parse(root.toString('utf8'))?.packageManager)
}

// The bootstrap tool version comes from the runner, never from project input.
// The .idk-* namespace is reserved and cannot contain imported files.
export function installCommands(files: Tree, registry: string) {
  const shared = [
    '--no-audit',
    '--no-fund',
    '--fetch-retries=0',
    '--maxsockets=8',
    '--ignore-scripts',
    '--no-update-notifier',
    '--registry=' + registry,
    '--replace-registry-host=always',
  ]
  if (!usesPnpm(files)) return [['npm', files.has('package-lock.json') ? 'ci' : 'install', ...shared]]
  return [
    ['npm', 'install', '--prefix=.idk-tools', 'pnpm@9.15.9', '--no-save', '--workspaces=false', ...shared],
    [
      'node',
      '.idk-tools/node_modules/pnpm/bin/pnpm.cjs',
      'install',
      '--ignore-scripts',
      '--ignore-pnpmfile',
      '--config.manage-package-manager-versions=false',
      '--store-dir=.idk-store',
      '--registry=' + registry,
      '--network-concurrency=8',
      '--fetch-retries=0',
      files.has('pnpm-lock.yaml') ? '--frozen-lockfile' : '--no-frozen-lockfile',
    ],
  ]
}
