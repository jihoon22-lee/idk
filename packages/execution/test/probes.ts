import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { configFromEnv, createExecutor } from '../src/index.ts'
import { extract } from '../src/files.ts'

const opts = () => ({
  signal: AbortSignal.timeout(330_000),
  onLog: (line: string) => console.log(line.slice(0, 170)),
})
const owner = 'synthetic-user'
async function workspace(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'idk-exec-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const local = join(dir, 'project')
  await mkdir(local)
  const config = configFromEnv({
    IDK_LOCAL_ROOTS: local,
    IDK_EXECUTION_TIMEOUT_MS: '300000',
    IDK_EXECUTION_DIR: join(dir, 'state'),
    IDK_DOCKER_IMAGE: process.env.IDK_DOCKER_IMAGE,
    IDK_CHROMIUM_PATH: process.env.IDK_CHROMIUM_PATH,
  })
  return { local, run: createExecutor(config), source: { kind: 'local' as const, ref: local } }
}

test('static candidate, mobile + desktop checks, explicit selected-file apply, stale guard and private ZIP', async (t) => {
  const { run, source, local } = await workspace(t)
  await writeFile(join(local, 'index.html'), '<p>before</p>')
  await writeFile(join(local, '.env'), 'TEST=fake')
  const snapshot = await run.inspectSource({ owner, source }, opts())
  assert.deepEqual(snapshot.paths, ['index.html'])
  const built = await run.build(
    {
      owner,
      source,
      sourceDigest: snapshot.digest,
      location: 'local',
      files: {
        'index.html': '<!DOCTYPE html><p>loading</p><script src="main.js"></script>',
        'main.js': 'document.querySelector("p").textContent="안녕하세요"',
        'notes.md': 'keep in zip',
      },
      checks: [{ selector: 'p', text: '안녕하세요' }],
    },
    opts(),
  )
  console.log(built.checks)
  assert.equal(built.checks.filter((c) => c.name.startsWith('browser') && c.status === 'passed').length, 2)
  assert.equal(built.canApply, true)
  assert.match(built.diff, /before/)
  assert.match(built.preview!, /data:text\/javascript/)
  const ref = { owner, buildId: built.buildId }
  assert.equal(await readFile(join(local, 'index.html'), 'utf8'), '<p>before</p>')
  await assert.rejects(run.archive({ ...ref, owner: 'not-owner' }, opts()))
  const data = await run.archive(ref, opts())
  assert.equal(extract(data).get('notes.md')?.toString(), 'keep in zip')
  assert.equal(extract(data).has('.env'), false)
  const applied = await run.apply({ ...ref, paths: ['index.html', 'main.js'] }, opts())
  assert.deepEqual(applied.applied, ['index.html', 'main.js'])
  assert.match(await readFile(join(local, 'index.html'), 'utf8'), /main\.js/)
  await assert.rejects(readFile(join(local, 'notes.md')))
  await assert.rejects(run.apply(ref, opts()), /changed/)
  assert.equal(await readFile(join(local, '.env'), 'utf8'), 'TEST=fake')
})

test('Node container isolates source and env, checks tests, starts development server and confirms cleanup', async (t) => {
  const { run, source, local } = await workspace(t)
  await writeFile(join(local, 'README.md'), 'original')
  const built = await run.build(
    {
      owner,
      source,
      location: 'local',
      files: {
        'probe.test.mjs':
          "import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';test('sandbox',()=>{assert.equal(process.getuid(),1000);assert.equal(process.cwd(),'/workspace');assert.ok(!process.env.IDK_LOCAL_ROOTS);assert.ok(!fs.existsSync('/var/run/docker.sock'));assert.equal(process.env.HOME,'/tmp');assert.deepEqual(Object.keys(process.getBuiltinModule('os').networkInterfaces()),['lo']);fs.writeFileSync('README.md','test-mutated')})",
        'server.mjs':
          "import http from 'node:http';http.createServer((req,res)=>res.end('<main>server '+process.env.PORT+'</main>')).listen(Number(process.env.PORT),'127.0.0.1')",
      },
      commands: { test: ['node', '--test'], dev: ['node', 'server.mjs'], port: 4499 },
      checks: [{ selector: 'main', text: 'server 4499' }],
    },
    opts(),
  )
  console.log(built.checks)
  assert.equal(built.error, undefined)
  for (const name of ['test', 'dev', 'browser 1440×900', 'browser 390×844', 'cleanup'])
    assert.ok(
      built.checks.some((c) => c.name === name && c.status === 'passed'),
      name,
    )
  assert.equal(await readFile(join(local, 'README.md'), 'utf8'), 'original')
  assert.equal(
    extract(await run.archive({ owner, buildId: built.buildId }, opts()))
      .get('README.md')
      ?.toString(),
    'original',
  )
})

test('npm relay installs Vite, build executes bundled script in both viewports', async (t) => {
  const { run } = await workspace(t)
  const built = await run.build(
    {
      owner,
      location: 'local',
      files: {
        'package.json': JSON.stringify({
          name: 'idk-vite-fixture',
          private: true,
          scripts: { build: 'vite build' },
          devDependencies: { vite: '7.3.0' },
        }),
        'index.html': '<!DOCTYPE html><p>...</p><script type="module" src="/main.js"></script>',
        'main.js': 'import "./style.css";document.querySelector("p").textContent="이것이 실제 Vite 입니다"',
        'style.css': 'body {font: 14px sans-serif; color: navy}',
      },
      checks: [{ selector: 'p', text: '실제 Vite' }],
    },
    opts(),
  )
  console.log(built.checks)
  assert.equal(built.error, undefined)
  for (const name of ['install', 'build', 'browser 1440×900', 'browser 390×844', 'cleanup'])
    assert.ok(
      built.checks.some((c) => c.name === name && c.status === 'passed'),
      name,
    )
  assert.match(built.preview!, /data:text\/css/)
})

test('a failed test remains failed even if static output can be rendered', async (t) => {
  const { run, source } = await workspace(t)
  const built = await run.build(
    {
      owner,
      source,
      location: 'local',
      files: { 'index.html': '<p>good preview</p>' },
      commands: { test: ['node', '-e', 'process.exitCode=7'] },
    },
    opts(),
  )
  console.log(built.checks)
  assert.equal(built.canApply, false)
  assert.match(built.error!, /exit 7/)
  assert.ok(built.checks.some((c) => c.name === 'cleanup' && c.status === 'passed'))
  assert.ok(built.preview)
})

test('public GitHub import through a bounded unauthenticated archive', async (t) => {
  const { run } = await workspace(t)
  const result = await run.inspectSource(
    { owner, source: { kind: 'github', ref: 'https://github.com/octocat/Hello-World' } },
    opts(),
  )
  assert.match(result.files.README!, /hello world/i)
})

test('standalone multi-module preview executes an import graph without network access', async (t) => {
  const { run } = await workspace(t)
  const build = await run.build(
    {
      owner,
      location: 'local',
      files: {
        'index.html': '<main>시작</main><script type="module" src="src/index.mjs"></script>',
        'src/index.mjs':
          'import {message} from "./shared.js";document.querySelector("main").textContent=message',
        'src/shared.js': 'export const message="여러 모듈"',
      },
      checks: [{ selector: 'main', text: '여러 모듈' }],
    },
    opts(),
  )
  assert.equal(build.error, undefined)
  assert.equal(build.checks.filter((c) => c.name.startsWith('browser ') && c.status === 'passed').length, 2)
})

test('aborting a running build preserves the original tree', async (t) => {
  const { run, source, local } = await workspace(t)
  const controller = new AbortController()
  await writeFile(join(local, 'index.html'), '<p>base</p>')
  const build = run.build(
    {
      owner,
      source,
      location: 'local',
      files: { 'index.html': '<p>edit</p>' },
      commands: { build: ['node', '-e', "console.log('test ready');setTimeout(()=>{},60000)"] },
    },
    {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]),
      onLog: (line) => {
        if (line.includes('test ready')) controller.abort(new Error('explicit stop'))
      },
    },
  )
  await assert.rejects(build, /explicit stop/)
  assert.equal(await readFile(join(local, 'index.html'), 'utf8'), '<p>base</p>')
})

test('pnpm workspace installs a registry package, links a local dependency and locates apps/web/dist', async (t) => {
  const { run } = await workspace(t)
  const build = await run.build(
    {
      owner,
      location: 'local',
      files: {
        'package.json': JSON.stringify({
          name: 'idk-pnpm-fixture',
          private: true,
          packageManager: 'pnpm@9.15.9',
          scripts: { build: 'pnpm --filter @fixture/web build', test: 'pnpm --filter @fixture/web test' },
        }),
        'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
        'packages/shared/package.json': JSON.stringify({
          name: '@fixture/shared',
          version: '0.0.0',
          main: 'index.js',
        }),
        'packages/shared/index.js': 'module.exports="작업 사본"',
        'apps/web/package.json': JSON.stringify({
          name: '@fixture/web',
          private: true,
          scripts: { build: 'node compile.cjs', test: 'node --test' },
          dependencies: { '@fixture/shared': 'workspace:*', 'is-number': '7.0.0' },
        }),
        'apps/web/compile.cjs':
          "const fs=require('node:fs');fs.mkdirSync('dist');fs.writeFileSync('dist/index.html','<p>'+require('@fixture/shared')+'</p>')",
        'apps/web/demo.test.cjs':
          "require('node:test')('linked',()=>{require('node:assert/strict').ok(require('is-number')(100))})",
      },
      checks: [{ selector: 'p', text: '작업 사본' }],
    },
    opts(),
  )
  console.log(build.checks)
  assert.equal(build.error, undefined)
  for (const name of ['install', 'build', 'test', 'browser 1440×900', 'browser 390×844', 'cleanup'])
    assert.ok(
      build.checks.some((c) => c.name === name && c.status === 'passed'),
      name,
    )
})
