import { mkdir, mkdtemp, copyFile, readFile, rm, realpath, readdir, rename, unlink } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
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
const go = async (file, args, cwd = root) => {
  const r = await execute(file, args, { cwd, timeout: 180000, maxBuffer: 1024 * 1024 * 8 })
  if (r.stderr) process.stderr.write(r.stderr)
}
try {
  await mkdir(output, { recursive: true })
  await go('pnpm', ['--filter', '@idk/runner', 'deploy', '--prod', '--ignore-scripts', '--offline', runner])
  await copyFile(join(root, 'LICENSE'), join(runner, 'LICENSE'))
  await copyFile(join(root, 'docs', 'runner.md'), join(runner, 'README.md'))
  // Runtime resolution uses relative links. Never ship pnpm's machine-local store configuration.
  for (const file of await readdir(runner, { recursive: true, withFileTypes: true })) {
    if (/^\.env(?:\.|$)/.test(file.name)) throw Error('Unexpected configuration file in package')
    if (!file.isSymbolicLink()) continue
    const origin = join(file.parentPath, file.name)
    const dest = await realpath(origin)
    // pnpm 9 creates a hoisted alias back to the source package itself. The root is already deployed.
    if (
      origin === join(runner, 'node_modules/.pnpm/node_modules/@idk/runner') &&
      dest === join(root, 'apps/runner')
    ) {
      await unlink(origin)
      continue
    }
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
