import {
  mkdir,
  mkdtemp,
  copyFile,
  readFile,
  rm,
  realpath,
  readdir,
  rename,
  symlink,
  unlink,
} from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execute = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const work = await mkdtemp(join(tmpdir(), 'idk-pack-'))
const output = resolve(process.env.IDK_PACKAGE_DIR ?? join(root, 'dist'))
const name = 'idk-runner'
const runner = join(work, name)
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version
const archive = name + '-' + version + '-' + process.platform + '-' + process.arch + '.tar.gz'
const staged = join(output, '.' + archive + '.' + process.pid + '.tmp')
/** @param {string} file @param {string[]} args @param {string} [cwd] */
const go = async (file, args, cwd = root) => {
  const r = await execute(file, args, { cwd, timeout: 180000, maxBuffer: 1024 * 1024 * 8 })
  if (r.stderr) process.stderr.write(r.stderr)
  return r.stdout.trim()
}

// pnpm 9 deploy resolves workspace dependencies anew, even after a frozen install.
// Stage the runner's workspace importers so packaging needs only the lock and the
// content-addressed store. A pristine CI worker has no cached registry metadata.
async function stageRunner() {
  const store = await go('pnpm', ['store', 'path', '--silent'])
  if (!store || !/[/\\]v\d+$/.test(store))
    throw Error('Expected the versioned pnpm 9 store. Run pnpm install --frozen-lockfile first.')
  await mkdir(runner)
  for (const name of ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'])
    await copyFile(join(root, name), join(runner, name))

  const folders = new Set(['apps/runner'])
  for (const folder of folders) {
    const from = join(root, folder)
    const to = join(runner, folder)
    await mkdir(to, { recursive: true })
    await copyFile(join(from, 'package.json'), join(to, 'package.json'))
    const pkg = JSON.parse(await readFile(join(from, 'package.json'), 'utf8'))
    for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
      if (!range.startsWith('workspace:')) continue
      if (!/^@idk\/[a-z0-9-]+$/.test(name)) throw Error('Unexpected workspace dependency ' + name)
      folders.add('packages/' + name.slice('@idk/'.length))
    }
    const source = join(from, 'src')
    const target = join(folder === 'apps/runner' ? runner : to, 'src')
    for (const item of await readdir(source, { recursive: true, withFileTypes: true })) {
      if (item.isDirectory()) continue
      const path = relative(source, join(item.parentPath, item.name))
      if (!item.isFile() || !/^[a-zA-Z0-9][a-zA-Z0-9_./-]*\.(ts|mjs)$/.test(path) || path.includes('/.'))
        throw Error('Unexpected file in runner sources: ' + path)
      await mkdir(dirname(join(target, path)), { recursive: true })
      await copyFile(join(source, path), join(target, path))
    }
  }
  await go(
    'pnpm',
    [
      '--filter',
      '@idk/runner...',
      'install',
      '--prod',
      '--ignore-scripts',
      '--frozen-lockfile',
      '--offline',
      '--store-dir',
      dirname(store),
      '--config.package-import-method=copy',
    ],
    runner,
  )

  // Expose the same top-level entry point as the downloaded runner. Re-link only
  // its declared runtime dependencies, leaving each package's nested graph intact.
  const app = join(runner, 'apps/runner')
  const meta = join(app, 'package.json')
  const dependencies = JSON.parse(await readFile(meta, 'utf8')).dependencies
  for (const name of Object.keys(dependencies)) {
    const installed = await realpath(join(app, 'node_modules', name))
    const dest = join(runner, 'node_modules', name)
    await mkdir(dirname(dest), { recursive: true })
    await symlink(relative(dirname(dest), installed), dest)
  }
  await rename(meta, join(runner, 'package.json'))
  await rm(join(runner, 'node_modules/.pnpm/node_modules/@idk/runner'), { force: true })
  await rm(join(runner, 'apps'), { recursive: true })
  await unlink(join(runner, 'pnpm-workspace.yaml'))
  await unlink(join(runner, 'pnpm-lock.yaml'))
}
try {
  await mkdir(output, { recursive: true })
  await stageRunner()
  await copyFile(join(root, 'LICENSE'), join(runner, 'LICENSE'))
  await copyFile(join(root, 'docs', 'runner.md'), join(runner, 'README.md'))
  // Runtime resolution uses relative links. Never ship pnpm's machine-local store configuration.
  for (const file of await readdir(runner, { recursive: true, withFileTypes: true })) {
    if (/^\.env(?:\.|$)/.test(file.name)) throw Error('Unexpected configuration file in package')
    if (!file.isSymbolicLink()) continue
    const origin = join(file.parentPath, file.name)
    const dest = await realpath(origin)
    if (!dest.startsWith(runner + sep)) throw Error('Non-portable dependency link in runner archive')
  }
  await go(
    'tar',
    [
      '--sort=name',
      '--owner=0',
      '--group=0',
      '--numeric-owner',
      '--mtime=@0',
      '--exclude=.modules.yaml',
      '--exclude=.bin',
      '--exclude=lock.yaml',
      '-czf',
      staged,
      name,
    ],
    work,
  )
  const unpack = join(work, 'unpacked')
  await mkdir(unpack)
  await go('tar', ['-xzf', staged], unpack)
  await go(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `
    import {createRuntime} from '@idk/engine/node'
    import {RELEASE, VERSION} from '@idk/contracts'
    import {existsSync} from 'node:fs'
    if(VERSION!==1||RELEASE!==${JSON.stringify(version)}||!existsSync('src/main.ts')||createRuntime({},'public').info().providers.some(p=>p.available))throw Error('Invalid runner bundle')
  `,
    ],
    join(unpack, name),
  )
  await rename(staged, join(output, archive))
  console.log(join(output, archive))
} finally {
  await rm(staged, { force: true })
  await rm(work, { recursive: true, force: true })
}
