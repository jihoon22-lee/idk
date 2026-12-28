import { createReadStream } from 'node:fs'
import { readFile, readdir, writeFile, mkdir, mkdtemp, rm, rename, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { RELEASE, VERSION } from '../packages/contracts/src/index.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const run = (name: string, args: string[], cwd = root) =>
  execFileSync(name, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 ** 2 }).trim()
const read = (name: string) => readFile(join(root, name), 'utf8')
const manifest = async (dir: string) => JSON.parse(await read(join(dir, 'package.json')))
const pkg = await manifest('.')
assert.match(RELEASE, /^\d+\.\d+\.\d+$/)
assert.equal(pkg.version, RELEASE)
assert.equal(pkg.name, 'idk')
assert.equal(pkg.license, 'MIT')
assert.equal(VERSION, 1)
assert.ok(Number(process.versions.node.split('.')[0]) >= 24, 'Use Node 24 or later.')
const packages = new Map<string, string>([[pkg.name, RELEASE]])
for (const base of ['packages', 'apps']) {
  for (const entry of await readdir(join(root, base), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const meta = await manifest(join(base, entry.name))
    assert.equal(meta.version, RELEASE, meta.name + ' must match the application release')
    assert.equal(meta.name, '@idk/' + entry.name)
    assert.equal(meta.private, true)
    packages.set(meta.name, meta.version)
  }
}
for (const name of ['web', 'server', 'runner', 'contracts', 'engine', 'execution', 'providers'])
  assert.ok(packages.has('@idk/' + name))
assert.ok((await read('CHANGELOG.md')).includes('## ' + RELEASE))
for (const filename of [
  'LICENSE',
  'README.md',
  'docs/runner.md',
  'docs/self-host.md',
  'pnpm-lock.yaml',
  'compose.yaml',
  'compose.public.yaml',
]) {
  assert.ok((await stat(join(root, filename))).size > 0)
}
console.log('idk v' + RELEASE + ' · protocol ' + VERSION + ' · ' + packages.size + ' matching manifests')
if (process.argv.includes('--pack')) {
  const dist = resolve(process.env.IDK_PACKAGE_DIR ?? join(root, 'dist'))
  const commit = run('git', ['rev-parse', 'HEAD'])
  assert.equal(
    run('git', ['status', '--porcelain', '--untracked-files=normal']),
    '',
    'Commit the files to include in the release first.',
  )
  const files = run('git', ['ls-tree', '--name-only', '-r', commit]).split('\n')
  assert.ok(
    files.every(
      (path) =>
        !/(^|\/)(\.env(?!\.example$)|\.idk\/|\.data\/|\.pi\/|node_modules\/|test-results\/)/.test(path),
    ),
    'Found a local-only file in the tracked sources',
  )
  await mkdir(dist, { recursive: true })
  const stage = await mkdtemp(join(dist, '.package-'))
  try {
    const source = `idk-${RELEASE}-source.tar.gz`
    const runner = `idk-runner-${RELEASE}-${process.platform}-${process.arch}.tar.gz`
    const name = `idk-${RELEASE}-manifest.json`
    run('git', [
      'archive',
      '--format=tar.gz',
      '--prefix=idk-' + RELEASE + '/',
      '-o',
      join(stage, source),
      commit,
    ])
    const included = run('tar', ['-tzf', join(stage, source)]).split('\n')
    for (const item of ['LICENSE', 'apps/web/src/main.tsx', 'pnpm-lock.yaml', 'CHANGELOG.md'])
      assert.ok(included.includes('idk-' + RELEASE + '/' + item))
    execFileSync(process.execPath, ['scripts/pack-runner.mjs'], {
      cwd: root,
      env: { ...process.env, IDK_PACKAGE_DIR: stage },
      stdio: 'inherit',
    })
    const artifacts = []
    for (const path of [source, runner]) {
      const hash = createHash('sha256')
      for await (const bytes of createReadStream(join(stage, path))) hash.update(bytes)
      artifacts.push({ path, bytes: (await stat(join(stage, path))).size, sha256: hash.digest('hex') })
    }
    const release = {
      version: RELEASE,
      protocol: VERSION,
      commit,
      license: pkg.license,
      packageManager: pkg.packageManager,
      artifacts,
    }
    await writeFile(join(stage, name), JSON.stringify(release, null, 2) + '\n')
    const checksum = `idk-${RELEASE}-SHA256SUMS`
    const manifestHash = createHash('sha256')
      .update(await readFile(join(stage, name)))
      .digest('hex')
    await writeFile(
      join(stage, checksum),
      [...artifacts, { path: name, sha256: manifestHash }]
        .map((v) => v.sha256 + '  ' + v.path + '\n')
        .join(''),
    )
    run('sha256sum', ['--check', checksum], stage)
    assert.equal(run('git', ['rev-parse', 'HEAD']), commit, 'Commit changed while packaging')
    assert.equal(
      run('git', ['diff', '--name-only', 'HEAD', '--']),
      '',
      'Tracked files changed while packaging',
    )
    for (const item of [source, runner, name, checksum]) await rename(join(stage, item), join(dist, item))
    console.log(run('sha256sum', ['--check', checksum], dist))
    console.log('Prepared ' + commit + ' in ' + dist)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
