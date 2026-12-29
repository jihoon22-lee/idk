import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { zipSync } from 'fflate'
import type { Sandbox } from '@vercel/sandbox'
import { configFromEnv, createExecutor, RegistryCache, type BuildRequest } from '../src/index.ts'
import { CloudBox } from '../src/cloud.ts'
import {
  archive,
  combine,
  digest,
  extract,
  fingerprint,
  githubURL,
  inspect,
  safeName,
  snapshot,
  type Tree,
} from '../src/files.ts'
import { makeDiff, saveBuild } from '../src/storage.ts'
import { decodeCapture, toPreview } from '../src/preview.ts'
import { reapOrphanContainers, registryFetch } from '../src/docker.ts'
import { validateExecution } from '../src/run.ts'
import { executionFailure } from '../src/executor.ts'
import { prepareDependencies, installCommands } from '../src/dependencies.ts'
import { browserAudit, browserChecks, browserCommand } from '../src/browser.ts'

test('cleanup, install and a skipped test cannot authorize source application', () => {
  const checks = [
    { name: 'install', status: 'passed' as const },
    { name: 'test', status: 'skipped' as const },
    { name: 'cleanup', status: 'passed' as const },
  ]
  assert.equal(executionFailure([...checks, { name: 'build', status: 'passed' }]), undefined)
  assert.equal(
    executionFailure([...checks, { name: 'build', status: 'passed' }, { name: 'test', status: 'failed' }])
      ?.status,
    'failed',
  )
  assert.equal(executionFailure(checks)?.status, 'unknown')
})

test('only manifests are staged for dependency installation and pnpm does not run workspace hooks', () => {
  const files = tree({
    'package.json': '{"packageManager":"pnpm@9.15.9"}',
    'pnpm-lock.yaml': '',
    'pnpm-workspace.yaml': '',
    'apps/web/package.json': '{}',
    'src/main.ts': '',
    'apps/web/src/index.js': '',
    '.pnpmfile.cjs': '',
  })
  const { manifests, manager } = prepareDependencies(files)
  assert.equal(manager, 'pnpm')
  assert.deepEqual(
    [...manifests.keys()],
    ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'apps/web/package.json'],
  )
  const [bootstrap, install] = installCommands(manifests, 'http://127.0.0.1:8080')
  assert.ok(bootstrap.includes('pnpm@9.15.9'))
  assert.ok(bootstrap.includes('--ignore-scripts'))
  for (const flag of ['--ignore-scripts', '--ignore-pnpmfile', '--frozen-lockfile'])
    assert.ok(install.includes(flag))
})

const owner = 'test-user'
const opts = () => ({ signal: AbortSignal.timeout(5000) })
function tree(files: Record<string, string>): Tree {
  return new Map(Object.entries(files).map(([name, body]) => [name, Buffer.from(body)]))
}
const baseRequest: BuildRequest = { owner, location: 'local', files: { 'index.html': '<p>Test</p>' } }
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'idk-unittest-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ref = join(dir, 'project')
  await mkdir(ref)
  const source = { kind: 'local' as const, ref }
  const config = configFromEnv({ IDK_EXECUTION_DIR: join(dir, 'state'), IDK_LOCAL_ROOTS: ref })
  const run = createExecutor(config)
  return { dir, source, config, run }
}

test('allowlists reject filesystem roots and keep application storage outside source', () => {
  assert.throws(() => configFromEnv({ IDK_LOCAL_ROOTS: '/' }))
  assert.throws(() => configFromEnv({ IDK_LOCAL_ROOTS: 'project' }))
  assert.throws(() => configFromEnv({ IDK_LOCAL_ROOTS: '/project', IDK_EXECUTION_DIR: '/project/local' }))
  assert.throws(() => configFromEnv({ IDK_EXECUTION_PARALLEL: '999' }))
  assert.throws(() => configFromEnv({ IDK_DOCKER_MEMORY_MIB: '256' }))
  assert.throws(() => configFromEnv({ IDK_EXECUTION_STORAGE_MIB: '0' }))
  assert.equal(configFromEnv({}).cloud, undefined)
})

test('source inspection only exposes regular project files; selected files can be loaded without revealing other text', async (t) => {
  const { dir, source, run } = await setup(t)
  const outside = join(dir, 'outside')
  await writeFile(outside, 'unrelated')
  await symlink(outside, join(source.ref, 'symlink'))
  for (const [name, text] of [
    ['README.md', 'first'],
    ['korean.ts', '한글'],
    ['dev.credentials', 'password="synthetic-fake-placeholder"'],
    ['.env', 'PRIVATE=example'],
    ['sample.bin', 'abc\0def'],
  ]) {
    await writeFile(join(source.ref, name), text)
  }
  const result = await run.inspectSource({ owner, source, paths: ['korean.ts'] }, opts())
  assert.equal(result.files['korean.ts'], '한글')
  assert.deepEqual(Object.keys(result.files), ['korean.ts'])
  assert.deepEqual(result.paths, ['README.md', 'korean.ts'])
  await assert.rejects(
    run.inspectSource({ owner, source: { kind: 'local', ref: dir } }, opts()),
    /IDK_LOCAL_ROOTS/,
  )
  await assert.rejects(run.build({ ...baseRequest, source, sourceDigest: 'old' }, opts()), /changed/)
  await assert.rejects(run.build({ ...baseRequest, source, location: 'cloud' }, opts()), /consent/)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(run.build(baseRequest, { signal: abort.signal }), /abort/i)
})

test('GitHub source parser handles public repository syntax and rejects other protocols, paths and nested credentials', () => {
  assert.equal(
    githubURL('https://github.com/org/name.git').href,
    'https://codeload.github.com/org/name/zip/HEAD',
  )
  assert.equal(githubURL('org/name#test/demo').pathname, '/org/name/zip/test/demo')
  assert.equal(githubURL('https://github.com/org/name/tree/topic').pathname, '/org/name/zip/topic')
  for (const ref of [
    'https://example.org/org/name',
    'https://me@github.com/org/name',
    '../test',
    'file:///bad',
    'org/name#../a',
    'org/name#bad#ref',
    'org/name/tree//other',
  ])
    assert.throws(() => githubURL(ref))
})

test('tree validation blocks hidden secrets, traversal, collisions, non-string edits and ambiguous deletion', () => {
  for (const path of [
    '',
    '.git/HEAD',
    'config/key.pem',
    'node_modules/demo.js',
    '../escape',
    'a//b',
    'a\\b',
    'a/.env.test',
    '__proto__/pollute',
    'test/.idk-stage-unique',
  ])
    assert.equal(safeName(path), false, path)
  const base = tree({ 'a.txt': 'a' })
  for (const files of [
    { a: 'text', 'a/b': 'collision' },
    { 'config.js': 'token="-----BEGIN EXAMPLE PRIVATE KEY-----"' },
    { 'test.txt': 1 },
    { '../outside.txt': 'no' },
  ]) {
    assert.throws(() => combine(base, { ...baseRequest, files: files as unknown as Record<string, string> }))
  }
  assert.throws(() => combine(base, { ...baseRequest, files: { 'a.txt': 'new' }, deletePaths: ['a.txt'] }))
  assert.throws(() => combine(base, { ...baseRequest, deletePaths: ['missing.txt'] }))
  const full = tree({ 'src/app.ts': 'A', 'two.js': 'B' })
  assert.equal(fingerprint(full), fingerprint(new Map([...full].reverse())))
  const combined = combine(full, { ...baseRequest, deletePaths: ['src/app.ts'] })
  assert.notEqual(fingerprint(combined), fingerprint(full))
  assert.equal(full.has('index.html'), false)
  assert.deepEqual([...extract(archive(combined)).keys()], [...combined.keys()])
  const large = tree({ 'huge.ts': 'x'.repeat(650 * 1024), 'small.ts': 'ok' })
  assert.deepEqual(inspect(large).paths, ['small.ts'])
  assert.equal(inspect(large).truncated, true)
})

test('ZIP archive strips repository prefix and private metadata without extracting host paths', () => {
  const bytes = zipSync({
    'project-main/app.ts': Buffer.from('hello'),
    'project-main/../leak': Buffer.from('no'),
    'project-main/.env': Buffer.from('TEST=value'),
  })
  const files = extract(bytes, true)
  assert.deepEqual([...files.keys()], ['app.ts'])
  assert.equal(files.get('app.ts')!.toString(), 'hello')
  assert.throws(() => extract(Buffer.from('missing')))
})

test('generated code cannot supply arbitrary package download destinations to the relay', async () => {
  for (const path of [
    '//server/file',
    'file:///path',
    '/scope%2ftest',
    '/../outside',
    'https://registry.npmjs.org/other',
    '/%2E%2E/host',
  ]) {
    await assert.rejects(registryFetch(path, opts().signal))
  }
})

test('structured worker requests reject oversized shell arguments and unknown source modes', () => {
  assert.throws(() => validateExecution({ ...baseRequest, location: 'cloud' }), /consent/)
  assert.throws(() => validateExecution({ ...baseRequest, commands: { port: 80 } }))
  assert.throws(() => validateExecution({ ...baseRequest, commands: { dev: [] } }))
  assert.throws(() =>
    validateExecution({ ...baseRequest, commands: { test: ['command', 'a'.repeat(3000)] } }),
  )
  assert.throws(() => validateExecution({ ...baseRequest, checks: [{ selector: '' }] }))
  assert.throws(() => validateExecution({ ...baseRequest, location: 'elsewhere' } as unknown as BuildRequest))
})

test('diff reports deletions and withholds source application if the review would be incomplete', () => {
  const a = tree({ 'a.txt': 'base', 'empty.txt': '' })
  const b = tree({ 'another.txt': 'after', 'new-empty.txt': '' })
  const diff = makeDiff(a, b)
  assert.deepEqual(diff.changedPaths, ['a.txt', 'another.txt', 'empty.txt', 'new-empty.txt'])
  assert.equal(diff.complete, true)
  assert.match(diff.diff, /-base/)
  assert.match(diff.diff, /\+after/)
  assert.equal(makeDiff(a, tree({ 'a.txt': 'A'.repeat(400 * 1024) })).complete, false)
  assert.equal(makeDiff(a, new Map([['binary', Buffer.from([0, 1])]])).complete, false)
})

test('local application validates owner, review paths, staleness, archive integrity and nested files', async (t) => {
  const { source, run, config } = await setup(t)
  const file = join(source.ref, 'note.md')
  await writeFile(file, 'old')
  await writeFile(join(source.ref, 'extra.ts'), 'delete')
  const base = await snapshot(config, source, opts().signal)
  const next = tree({ 'note.md': 'new', 'lib/a.ts': 'created' })
  const ref = { owner, buildId: randomUUID() }
  const result = {
    ...ref,
    ...makeDiff(base, next),
    location: 'local' as const,
    canApply: true,
    sourceDigest: fingerprint(base),
    checks: [],
  }
  await saveBuild(config, owner, result, source, next)
  await assert.rejects(run.apply({ ...ref, owner: 'other' }, opts()), /unavailable/)
  await assert.rejects(run.apply({ ...ref, paths: ['no-such-file'] }, opts()), /changed files/)
  await symlink(source.ref, join(source.ref, 'lib'))
  await assert.rejects(run.apply(ref, opts()), /symlink/)
  assert.equal(await readFile(file, 'utf8'), 'old')
  await rm(join(source.ref, 'lib'))
  const applied = await run.apply(ref, opts())
  assert.equal(applied.digest, fingerprint(next))
  assert.equal(await readFile(file, 'utf8'), 'new')
  assert.equal(await readFile(join(source.ref, 'lib', 'a.ts'), 'utf8'), 'created')
  await assert.rejects(lstat(join(source.ref, 'extra.ts')))
  await assert.rejects(run.apply(ref, opts()), /Source changed/)
  await writeFile(join(config.stateDir, 'builds', digest(owner), ref.buildId, 'source.zip'), 'broken')
  await assert.rejects(run.archive(ref, opts()), /integrity/)
})

test('preview keeps bundled assets, strips external resources and rejects malformed worker responses', () => {
  const doc = toPreview(
    tree({
      '/index.html':
        '<script src="./app.js"></script><img src="https://example.com/out.png"><meta http-equiv="refresh" content="0;url=https://example.com/"><base href="/"><link rel="stylesheet" href="./style.css"><iframe></iframe>',
      '/app.js': 'void 0',
      '/style.css': 'a{color:blue}',
    }),
  )
  assert.equal(doc.clipped, true)
  assert.match(doc.preview!, /Content-Security-Policy/)
  assert.match(doc.preview!, /data:text\/javascript/)
  assert.match(doc.preview!, /<style>a\{color:blue\}<\/style>/)
  assert.doesNotMatch(doc.preview!, /example\.com|<iframe|<base/)
  assert.throws(() => decodeCapture('{"output":{"//other":"test"},"clipped":false}'))
  assert.throws(() => decodeCapture('{}'))
})

test('unconfigured cloud cannot fall back to local or allow application', async (t) => {
  const { run, source } = await setup(t)
  const result = await run.build({ ...baseRequest, location: 'cloud', source, cloudConsent: true }, opts())
  assert.equal(result.canApply, false)
  assert.equal(result.preview, undefined)
  assert.equal(result.checks[0]?.status, 'unknown')
  await assert.rejects(run.apply({ owner, buildId: result.buildId }, opts()))
})

test('preview maps shared ES modules once and caps entry size and missing references', () => {
  const graph = tree({
    '/index.html': '<div id="app"></div><script type="module" src="src/index.mjs"></script>',
    '/src/index.mjs': 'import "./a.js";import "./b.js";',
    '/src/a.js': 'import {message} from "./lang.js";document.querySelector("#app").textContent=message',
    '/src/b.js': 'export {message} from "./lang.js"',
    '/src/lang.js': 'export const message="반갑습니다"',
  })
  const result = toPreview(graph)
  assert.equal(result.clipped, false)
  assert.match(result.preview!, /<script type="importmap">/)
  assert.equal(result.preview!.match(/data:text\/javascript;base64/g)?.length, 4)
  graph.delete('/src/lang.js')
  assert.equal(toPreview(graph).clipped, true)
  graph.set('/src/index.mjs', Buffer.alloc(1_600_001))
  assert.equal(toPreview(graph).clipped, true)
})

test('preview resolves Korean resource paths in images, inline styles and CSS', () => {
  const captured = decodeCapture(
    JSON.stringify({
      clipped: false,
      output: {
        '/index.html': Buffer.from(
          '<style>body{background:url("./그림.png")}</style><img src="그림.png"><div style="background:url(그림.png)"></div>',
        ).toString('base64'),
        [encodeURI('/그림.png')]: Buffer.from('sample').toString('base64'),
      },
    }),
  )
  const view = toPreview(captured.tree, captured.clipped)
  assert.equal(view.clipped, false)
  assert.equal(view.preview?.match(/data:image\/png;base64,/g)?.length, 3)
  assert.equal(safeName('apps/web/src/build/BuildView.tsx'), true)
  assert.equal(safeName('apps/web/build/output.js'), false)
})

test('parallel archive writes honor per-project capacity while different owners remain independent', async (t) => {
  const { config, run } = await setup(t)
  config.storageMiB = 1
  const payload: Tree = new Map([['image.png', randomBytes(650_000)]])
  const save = async (who: string): Promise<string> => {
    const buildId = randomUUID()
    await saveBuild(
      config,
      who,
      { buildId, location: 'local', checks: [], changedPaths: ['image.png'], diff: '', canApply: false },
      undefined,
      payload,
    )
    return buildId
  }
  const saved = await Promise.all([save(owner), save(owner)])
  const stored = (await readdir(join(config.stateDir, 'builds', digest(owner)))).filter(
    (name) => !name.startsWith('.'),
  )
  assert.equal(stored.length, 1)
  assert.ok(saved.includes(stored[0]))
  assert.ok((await run.archive({ owner, buildId: stored[0] }, opts())).length >= 650_000)

  const oversized: Tree = new Map([['huge.png', randomBytes(1_150_000)]])
  await assert.rejects(
    saveBuild(
      config,
      owner,
      {
        buildId: randomUUID(),
        location: 'local',
        checks: [],
        changedPaths: ['huge.png'],
        diff: '',
        canApply: false,
      },
      undefined,
      oversized,
    ),
    /archive limit/,
  )
  // Oversized rejection must not wipe existing valid builds.
  assert.ok((await run.archive({ owner, buildId: stored[0] }, opts())).length >= 650_000)

  const otherId = await save('other-project')
  assert.ok((await run.archive({ owner: 'other-project', buildId: otherId }, opts())).length >= 650_000)
})

function findDeadPid(): number {
  for (const candidate of [999_999_999, 2_000_000_000, 500_000_000]) {
    try {
      process.kill(candidate, 0)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') return candidate
    }
  }
  throw new Error('Could not find an unused PID for testing')
}

test('stale lock recovery reclaims dead-PID and expired locks for saving and apply while preserving live locks', async (t) => {
  const { config, source, run } = await setup(t)
  const deadPid = findDeadPid()
  const ownerDir = join(config.stateDir, 'builds', digest(owner))
  await mkdir(ownerDir, { recursive: true })

  // 1) Dead-PID .saving lock is recovered automatically
  const saveLock = join(ownerDir, '.saving')
  await mkdir(saveLock, { mode: 0o700 })
  await writeFile(join(saveLock, 'owner.json'), JSON.stringify({ pid: deadPid, startedAt: Date.now() }))
  const firstId = randomUUID()
  await saveBuild(
    config,
    owner,
    { buildId: firstId, location: 'local', checks: [], changedPaths: ['a.txt'], diff: '', canApply: false },
    undefined,
    tree({ 'a.txt': 'hello' }),
  )
  assert.ok((await run.archive({ owner, buildId: firstId }, opts())).length > 0)

  // 2) Expired .saving lock (>5m, even without owner.json) is recovered automatically
  await mkdir(saveLock, { mode: 0o700 })
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000)
  await utimes(saveLock, tenMinAgo, tenMinAgo)
  const secondId = randomUUID()
  await saveBuild(
    config,
    owner,
    { buildId: secondId, location: 'local', checks: [], changedPaths: ['b.txt'], diff: '', canApply: false },
    undefined,
    tree({ 'b.txt': 'world' }),
  )
  assert.ok((await run.archive({ owner, buildId: secondId }, opts())).length > 0)

  // 3) applying-<hash> stale lock recovery vs live lock protection
  const file = join(source.ref, 'note.md')
  await writeFile(file, 'old')
  const base = await snapshot(config, source, opts().signal)
  const next = tree({ 'note.md': 'updated' })
  const applyRef = { owner, buildId: randomUUID() }
  await saveBuild(
    config,
    owner,
    {
      ...applyRef,
      ...makeDiff(base, next),
      location: 'local',
      canApply: true,
      sourceDigest: fingerprint(base),
      checks: [],
    },
    source,
    next,
  )
  const applyLock = join(config.stateDir, 'applying-' + digest(source.ref))

  // Live lock (current PID + fresh startedAt) must NOT be stolen
  await mkdir(applyLock, { mode: 0o700 })
  await writeFile(join(applyLock, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: Date.now() }))
  await assert.rejects(run.apply(applyRef, opts()), /application lock/)

  // Expired lock (live PID but startedAt > 5m ago) MUST be recovered
  await writeFile(
    join(applyLock, 'owner.json'),
    JSON.stringify({ pid: process.pid, startedAt: Date.now() - 6 * 60 * 1000 }),
  )
  const applied = await run.apply(applyRef, opts())
  assert.deepEqual(applied.applied, ['note.md'])
  assert.equal(await readFile(file, 'utf8'), 'updated')

  // Dead-PID apply lock MUST also be recovered
  const base2 = await snapshot(config, source, opts().signal)
  const next2 = tree({ 'note.md': 'final' })
  const applyRef2 = { owner, buildId: randomUUID() }
  await saveBuild(
    config,
    owner,
    {
      ...applyRef2,
      ...makeDiff(base2, next2),
      location: 'local',
      canApply: true,
      sourceDigest: fingerprint(base2),
      checks: [],
    },
    source,
    next2,
  )
  await mkdir(applyLock, { mode: 0o700 })
  await writeFile(join(applyLock, 'owner.json'), JSON.stringify({ pid: deadPid, startedAt: Date.now() }))
  const applied2 = await run.apply(applyRef2, opts())
  assert.deepEqual(applied2.applied, ['note.md'])
  assert.equal(await readFile(file, 'utf8'), 'final')
})

test('build archive LRU GC prunes oldest unlocked builds for storage and count limits while protecting locked builds', async (t) => {
  const { config, run } = await setup(t)
  config.storageMiB = 1
  const ownerDir = join(config.stateDir, 'builds', digest(owner))
  const saveSized = async (bytes: number, ageOffsetSec: number) => {
    const buildId = randomUUID()
    await saveBuild(
      config,
      owner,
      { buildId, location: 'local', checks: [], changedPaths: ['blob.bin'], diff: '', canApply: false },
      undefined,
      new Map([['blob.bin', randomBytes(bytes)]]),
    )
    const ts = new Date(Date.now() - ageOffsetSec * 1000)
    await utimes(join(ownerDir, buildId), ts, ts)
    return buildId
  }

  // Storage-limit LRU pruning: three 350KB builds exceed 1 MiB, so the oldest is pruned to reach <= 0.9 MiB.
  const oldest = await saveSized(350_000, 120)
  const middle = await saveSized(350_000, 60)
  const newest = await saveSized(350_000, 10)
  await assert.rejects(run.archive({ owner, buildId: oldest }, opts()), /unavailable/)
  assert.ok((await run.archive({ owner, buildId: middle }, opts())).length >= 350_000)
  assert.ok((await run.archive({ owner, buildId: newest }, opts())).length >= 350_000)

  // Locked build cannot be pruned and causes quota rejection when locked entries fill storage.
  const applyLock = join(config.stateDir, 'applying-' + digest('locked-source'))
  await mkdir(applyLock, { mode: 0o700 })
  await writeFile(
    join(applyLock, 'owner.json'),
    JSON.stringify({ pid: process.pid, startedAt: Date.now(), buildId: middle }),
  )
  const lockedPayload: Tree = new Map([['big.bin', randomBytes(750_000)]])
  await assert.rejects(
    saveBuild(
      config,
      owner,
      {
        buildId: randomUUID(),
        location: 'local',
        checks: [],
        changedPaths: ['big.bin'],
        diff: '',
        canApply: false,
      },
      undefined,
      lockedPayload,
    ),
    /archive limit/,
  )
  // Protected locked build must survive while unlocked newest was pruned trying to free space.
  assert.ok((await run.archive({ owner, buildId: middle }, opts())).length >= 350_000)
  await rm(applyLock, { recursive: true, force: true })

  // Count-limit LRU pruning: keep count under maxBuilds by pruning oldest builds.
  const countOwner = 'count-owner'
  const countDir = join(config.stateDir, 'builds', digest(countOwner))
  config.storageMiB = 16
  config.maxBuilds = 4
  const ids: string[] = []
  for (let i = 0; i < 6; i++) {
    const buildId = randomUUID()
    await saveBuild(
      config,
      countOwner,
      { buildId, location: 'local', checks: [], changedPaths: ['f.txt'], diff: '', canApply: false },
      undefined,
      tree({ 'f.txt': 'build-' + i }),
    )
    const ts = new Date(Date.now() - (60 - i * 10) * 1000)
    await utimes(join(countDir, buildId), ts, ts)
    ids.push(buildId)
  }
  const remaining = (await readdir(countDir)).filter((name) => !name.startsWith('.'))
  assert.equal(remaining.length, 4)
  await assert.rejects(run.archive({ owner: countOwner, buildId: ids[0] }, opts()), /unavailable/)
  await assert.rejects(run.archive({ owner: countOwner, buildId: ids[1] }, opts()), /unavailable/)
  assert.ok((await run.archive({ owner: countOwner, buildId: ids[5] }, opts())).length > 0)
})

test('reapOrphanContainers removes dead-runner and expired containers and ignores unavailable Docker', async (t) => {
  const { dir } = await setup(t)
  assert.deepEqual(await reapOrphanContainers(join(dir, 'missing-docker')), [])

  const deadPid = findDeadPid()
  const idLive = 'a'.repeat(64)
  const idDead = 'b'.repeat(64)
  const idExpired = 'c'.repeat(64)
  const logFile = join(dir, 'removed.log')
  const nowIso = new Date().toISOString()
  const oldIso = new Date(Date.now() - 20 * 60 * 1000).toISOString()
  const mockDocker = join(dir, 'mock-docker')
  await writeFile(
    mockDocker,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs')",
      'const args = process.argv.slice(2)',
      "if (args[0] === 'ps') {",
      `  process.stdout.write(${JSON.stringify([idLive, idDead, idExpired].join('\n') + '\n')})`,
      '  process.exit(0)',
      '}',
      "if (args[0] === 'container' && args[1] === 'inspect') {",
      `  const lines = [`,
      `    [${JSON.stringify(idLive)}, ${JSON.stringify(nowIso)}, ${JSON.stringify(nowIso)}, 'running', 'job-1', ${JSON.stringify(String(process.pid))}, ''].join('\\t'),`,
      `    [${JSON.stringify(idDead)}, ${JSON.stringify(nowIso)}, ${JSON.stringify(nowIso)}, 'running', 'job-2', ${JSON.stringify(String(deadPid))}, ''].join('\\t'),`,
      `    [${JSON.stringify(idExpired)}, ${JSON.stringify(oldIso)}, ${JSON.stringify(oldIso)}, 'exited', 'job-3', '', ''].join('\\t'),`,
      '  ]',
      "  process.stdout.write(lines.join('\\n') + '\\n')",
      '  process.exit(0)',
      '}',
      "if (args[0] === 'rm' && args[1] === '--force') {",
      `  fs.appendFileSync(${JSON.stringify(logFile)}, args[2] + '\\n')`,
      "  process.stdout.write(args[2] + '\\n')",
      '  process.exit(0)',
      '}',
      'process.exit(1)',
    ].join('\n'),
  )
  await chmod(mockDocker, 0o755)
  const removed = await reapOrphanContainers(mockDocker, 60_000)
  assert.deepEqual(removed, [idDead, idExpired])
  assert.deepEqual((await readFile(logFile, 'utf8')).trim().split('\n'), [idDead, idExpired])
})

test('cloud adapter contract test: secrets stay outside commands, registry only for installs, no persistent VM', async () => {
  const calls: string[] = []
  const cfg = configFromEnv({
    IDK_VERCEL_TOKEN: 'example-sandbox-credential',
    IDK_VERCEL_PROJECT_ID: 'a',
    IDK_VERCEL_TEAM_ID: 'b',
  })
  const box = new CloudBox(cfg, opts(), async (args) => {
    assert.equal(args.persistent, false)
    assert.equal(args.networkPolicy, 'deny-all')
    return {
      async update({ networkPolicy }: { networkPolicy: unknown }) {
        calls.push(JSON.stringify(networkPolicy))
      },
      async writeFiles(items: { path: string }[]) {
        calls.push('write ' + items.map((i) => i.path).join(','))
      },
      async runCommand(cmd: { cmd: string; env?: Record<string, string> }) {
        assert.equal(cmd.env, undefined)
        calls.push(cmd.cmd)
        return { exitCode: 0 }
      },
      async stop() {
        calls.push('stop')
      },
      async delete() {
        calls.push('delete')
      },
    } as unknown as Sandbox
  })
  await box.start()
  await box.install(tree({ 'package.json': '{}' }))
  await box.write(tree({ 'app.js': 'void 0' }))
  await box.close()
  assert.deepEqual(calls, [
    'write package.json',
    '{"allow":["registry.npmjs.org"]}',
    'npm',
    '"deny-all"',
    'write app.js',
    'stop',
    'delete',
  ])
})

test('concurrent cloud candidates never share an instance, staged files or teardown', async () => {
  const cfg = configFromEnv({
    IDK_VERCEL_TOKEN: 'sandbox-fixture',
    IDK_VERCEL_PROJECT_ID: 'project',
    IDK_VERCEL_TEAM_ID: 'team',
  })
  const instances: { files: Map<string, string>; closed: boolean; deleted: boolean }[] = []
  const factory = async () => {
    const one = { files: new Map<string, string>(), closed: false, deleted: false }
    instances.push(one)
    return {
      async writeFiles(files: { path: string; content: Buffer }[]) {
        assert.equal(one.closed, false)
        for (const f of files) one.files.set(f.path, f.content.toString())
      },
      async stop() {
        one.closed = true
      },
      async delete() {
        assert.ok(one.closed)
        one.deleted = true
      },
    } as unknown as Sandbox
  }
  const first = new CloudBox(cfg, opts(), factory)
  const second = new CloudBox(cfg, opts(), factory)
  await Promise.all([first.start(), second.start()])
  try {
    await Promise.all([
      first.write(tree({ 'app.js': 'for alice' })),
      second.write(tree({ 'app.js': 'for bob' })),
    ])
    assert.equal(instances.length, 2)
    assert.equal(instances[0].files.get('app.js'), 'for alice')
    assert.equal(instances[1].files.get('app.js'), 'for bob')
    await first.close()
    assert.equal(instances[0].deleted, true)
    assert.equal(instances[1].closed, false)
    await second.write(tree({ 'next.js': 'only bob' }))
    assert.equal(instances[0].files.has('next.js'), false)
  } finally {
    await second.close()
  }
  assert.equal(instances[1].deleted, true)
})

test('RegistryCache caches verified tarballs and packuments, expires metadata TTL and prunes LRU', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'idk-regcache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const gzipHeader = Buffer.from([0x1f, 0x8b, 0x08, 0x00])
  const tgzA = Buffer.concat([gzipHeader, Buffer.alloc(600, 0x41)])
  const tgzB = Buffer.concat([gzipHeader, Buffer.alloc(600, 0x42)])
  const tgzC = Buffer.concat([gzipHeader, Buffer.alloc(600, 0x43)])
  const sha512A = 'sha512-' + createHash('sha512').update(tgzA).digest('base64')
  const cache = new RegistryCache(dir, 1400, 50)
  await cache.set('/pkg-a/-/pkg-a-1.0.0.tgz', { status: 200, type: 'application/octet-stream', body: tgzA })
  const hitA = await cache.get('/pkg-a/-/pkg-a-1.0.0.tgz', sha512A)
  assert.ok(hitA && hitA.body.equals(tgzA))
  // Wrong integrity invalidates and evicts corrupted cache entry
  const badIntegrity = await cache.get('/pkg-a/-/pkg-a-1.0.0.tgz', 'sha512-invalid==')
  assert.equal(badIntegrity, undefined)
  assert.equal(await cache.get('/pkg-a/-/pkg-a-1.0.0.tgz'), undefined)
  // Packument TTL expires cleanly
  const metaBody = Buffer.from(JSON.stringify({ name: 'pkg-a', versions: {} }))
  await cache.set('/pkg-a', { status: 200, type: 'application/json', body: metaBody })
  assert.ok((await cache.get('/pkg-a'))?.body.equals(metaBody))
  await new Promise((r) => setTimeout(r, 70))
  assert.equal(await cache.get('/pkg-a'), undefined)
  // LRU eviction when exceeding maxBytes (1400 B)
  await cache.set('/pkg-a/-/pkg-a-1.0.0.tgz', { status: 200, type: 'application/octet-stream', body: tgzA })
  await new Promise((r) => setTimeout(r, 15))
  await cache.set('/pkg-b/-/pkg-b-1.0.0.tgz', { status: 200, type: 'application/octet-stream', body: tgzB })
  await new Promise((r) => setTimeout(r, 15))
  await cache.set('/pkg-c/-/pkg-c-1.0.0.tgz', { status: 200, type: 'application/octet-stream', body: tgzC })
  assert.equal(await cache.get('/pkg-a/-/pkg-a-1.0.0.tgz'), undefined)
  assert.ok(await cache.get('/pkg-c/-/pkg-c-1.0.0.tgz'))
})

test('toPreview inlines CSS as <style> without double-base64, supports extended MIME types and static dynamic imports', () => {
  const bundle: Tree = new Map([
    [
      '/index.html',
      Buffer.from(
        '<!doctype html><html><head><link rel="stylesheet" href="/app.css" media="screen"></head>' +
          '<body><video src="/clip.mp4"></video><script type="module" src="/main.js"></script></body></html>',
      ),
    ],
    [
      '/app.css',
      Buffer.from(
        'body { color: #111; content: "</style><script>x</script>"; background: url("/font.otf"); }',
      ),
    ],
    ['/font.otf', Buffer.from('OTTO-font-bytes')],
    ['/clip.mp4', Buffer.from('mp4-bytes')],
    [
      '/main.js',
      Buffer.from('export async function go(){ const m = await import("./lazy.js"); return m.val }'),
    ],
    ['/lazy.js', Buffer.from('export const val = 42')],
  ])
  const out = toPreview(bundle)
  assert.equal(out.clipped, false)
  assert.ok(out.preview)
  assert.ok(!out.preview.includes('data:text/css;base64,'), 'CSS should inline into <style> without base64')
  assert.ok(out.preview.includes('<style media="screen">'))
  assert.ok(!out.preview.includes('</style><script>x</script>'), 'closing style tag must be escaped')
  assert.ok(out.preview.includes('data:font/otf;base64,'))
  assert.ok(out.preview.includes('data:video/mp4;base64,'))
  assert.ok(out.preview.includes('"@idk/preview-1"'), 'static-literal dynamic import should be mapped')
})

const hasChromium = !!browserCommand()
const VALID_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test(
  'browserAudit captures desktop & mobile JPEG screenshots on a clean accessible page and preserves browserChecks compatibility',
  { skip: !hasChromium },
  async (t) => {
    const doc =
      '<!doctype html><html lang="ko"><head><title>Clean Page</title></head>' +
      `<body><main><h1 data-idk="hero">안녕하세요</h1><img src="${VALID_PIXEL_PNG}" alt="pixel"></main></body></html>`
    const audit = await browserAudit(doc, [{ selector: '[data-idk="hero"]', text: '안녕하세요' }], {
      signal: AbortSignal.timeout(40_000),
    })
    if (audit.checks.some((c) => c.name === 'browser' && c.status === 'unknown')) {
      t.skip('Sandboxed Chromium unavailable in this environment')
      return
    }
    assert.equal(audit.checks.length, 2)
    assert.ok(audit.checks.every((c) => c.status === 'passed'))
    assert.match(audit.screenshots?.desktop ?? '', /^data:image\/jpeg;base64,/)
    assert.match(audit.screenshots?.mobile ?? '', /^data:image\/jpeg;base64,/)
    assert.equal(audit.consoleErrors, undefined)
    assert.equal(audit.brokenImages, undefined)
    assert.equal(audit.a11yViolations, undefined)

    const legacyChecks = await browserChecks(doc, [{ selector: '[data-idk="hero"]', text: '안녕하세요' }], {
      signal: AbortSignal.timeout(40_000),
    })
    assert.equal(legacyChecks.length, 2)
    assert.ok(legacyChecks.every((c) => c.status === 'passed'))
  },
)

test(
  'browserAudit captures console.error and fails on uncaught pageerror with actionable diagnostics',
  { skip: !hasChromium },
  async (t) => {
    const consoleOnlyDoc =
      '<!doctype html><html lang="en"><head><title>Console Only</title></head>' +
      '<body><h1>Loaded</h1><script>console.error("console-diag-123")</script></body></html>'
    const consoleAudit = await browserAudit(consoleOnlyDoc, [], { signal: AbortSignal.timeout(40_000) })
    if (consoleAudit.checks.some((c) => c.name === 'browser' && c.status === 'unknown')) {
      t.skip('Sandboxed Chromium unavailable in this environment')
      return
    }
    assert.ok(consoleAudit.checks.every((c) => c.status === 'passed'))
    assert.deepEqual(consoleAudit.consoleErrors, ['console-diag-123'])
    assert.match(consoleAudit.checks[0].detail ?? '', /console errors \(1\): console-diag-123/)

    const crashDoc =
      '<!doctype html><html lang="en"><head><title>Page Error</title></head>' +
      '<body><h1>Visible</h1><script>console.error("secondary-err")</script><script>throw new Error("boom-runtime-42")</script></body></html>'
    const crashAudit = await browserAudit(crashDoc, [], { signal: AbortSignal.timeout(40_000) })
    assert.ok(crashAudit.checks.every((c) => c.status === 'failed'))
    assert.match(crashAudit.checks[0].detail ?? '', /boom-runtime-42/)
    assert.ok(crashAudit.consoleErrors?.some((e) => e.includes('boom-runtime-42')))
    assert.ok(crashAudit.consoleErrors?.includes('secondary-err'))
    assert.match(crashAudit.screenshots?.desktop ?? '', /^data:image\/jpeg;base64,/)
  },
)

test(
  'browserAudit detects broken images (naturalWidth === 0) while allowing valid images',
  { skip: !hasChromium },
  async (t) => {
    const doc =
      '<!doctype html><html lang="en"><head><title>Images</title></head><body>' +
      `<img src="${VALID_PIXEL_PNG}" alt="good-img">` +
      '<img src="data:image/png;base64,bm90LWEtcG5n" alt="corrupt-img">' +
      '<img src="" alt="empty-img">' +
      '</body></html>'
    const audit = await browserAudit(doc, [], { signal: AbortSignal.timeout(40_000) })
    if (audit.checks.some((c) => c.name === 'browser' && c.status === 'unknown')) {
      t.skip('Sandboxed Chromium unavailable in this environment')
      return
    }
    assert.ok(audit.checks.every((c) => c.status === 'failed'))
    assert.match(audit.checks[0].detail ?? '', /Broken images \(2\)/)
    assert.equal(audit.brokenImages?.length, 2)
    assert.ok(audit.brokenImages?.some((item) => item.includes('corrupt-img')))
    assert.ok(audit.brokenImages?.some((item) => item.includes('empty-img')))
    assert.ok(!audit.brokenImages?.some((item) => item.includes('good-img')))
  },
)

test(
  'browserAudit runs built-in WCAG accessibility audit and aggregates unique violation counts',
  { skip: !hasChromium },
  async (t) => {
    const doc =
      '<!doctype html><html><head></head><body>' +
      `<img src="${VALID_PIXEL_PNG}">` +
      '<button></button>' +
      '<a href="#section"></a>' +
      '<input type="text">' +
      '<h1>Title</h1><h3>Skipped Heading</h3>' +
      '<div id="dup">One</div><div id="dup">Two</div>' +
      '</body></html>'
    const audit = await browserAudit(doc, [], { signal: AbortSignal.timeout(40_000) })
    if (audit.checks.some((c) => c.name === 'browser' && c.status === 'unknown')) {
      t.skip('Sandboxed Chromium unavailable in this environment')
      return
    }
    assert.ok(audit.checks.every((c) => c.status === 'passed'))
    const byId = new Map((audit.a11yViolations ?? []).map((v) => [v.id, v]))
    for (const expectedId of [
      'image-alt',
      'button-name',
      'link-name',
      'label',
      'document-title',
      'html-has-lang',
      'heading-order',
      'duplicate-id',
    ]) {
      const entry = byId.get(expectedId)
      assert.ok(entry, 'missing a11y violation: ' + expectedId)
      assert.equal(entry.count, 1, 'count should not double across desktop & mobile for ' + expectedId)
      assert.ok(entry.impact.length > 0)
      assert.ok(entry.help.length > 0)
    }
    assert.match(audit.checks[0].detail ?? '', /a11y issues/)
  },
)

test(
  'browserAudit reports exact failing selector and missing vs text mismatch in Check.detail',
  { skip: !hasChromium },
  async (t) => {
    const doc =
      '<!doctype html><html lang="en"><head><title>Selectors</title></head>' +
      '<body><h1 data-idk="hero">Actual Headline</h1></body></html>'
    const audit = await browserAudit(
      doc,
      [
        { selector: '[data-idk="missing-cta"]' },
        { selector: '[data-idk="hero"]', text: 'Expected Headline' },
      ],
      { signal: AbortSignal.timeout(40_000) },
    )
    if (audit.checks.some((c) => c.name === 'browser' && c.status === 'unknown')) {
      t.skip('Sandboxed Chromium unavailable in this environment')
      return
    }
    assert.ok(audit.checks.every((c) => c.status === 'failed'))
    for (const check of audit.checks) {
      assert.match(check.detail ?? '', /Missing element: \[data-idk="missing-cta"\]/)
      assert.match(
        check.detail ?? '',
        /Text mismatch at \[data-idk="hero"\]: expected "Expected Headline" \(got "Actual Headline"\)/,
      )
    }
    assert.match(audit.screenshots?.desktop ?? '', /^data:image\/jpeg;base64,/)
    assert.match(audit.screenshots?.mobile ?? '', /^data:image\/jpeg;base64,/)
  },
)

test(
  'executor.build attaches browser screenshots, consoleErrors and a11yViolations onto BuildResult',
  { skip: !hasChromium },
  async (t) => {
    const { run } = await setup(t)
    const built = await run.build(
      {
        owner,
        location: 'local',
        files: {
          'index.html':
            '<!doctype html><html lang="ko"><head><title>Build Audit</title></head>' +
            '<body><h1 id="title">빌드 확인</h1><button></button><script>console.error("build-diag")</script></body></html>',
        },
        checks: [{ selector: '#title', text: '빌드 확인' }],
      },
      { signal: AbortSignal.timeout(45_000) },
    )
    if (built.checks.some((c) => c.name === 'browser' && c.status === 'unknown')) {
      t.skip('Sandboxed Chromium unavailable in this environment')
      return
    }
    assert.equal(built.checks.filter((c) => c.name.startsWith('browser ') && c.status === 'passed').length, 2)
    assert.match(built.screenshots?.desktop ?? '', /^data:image\/jpeg;base64,/)
    assert.match(built.screenshots?.mobile ?? '', /^data:image\/jpeg;base64,/)
    assert.deepEqual(built.consoleErrors, ['build-diag'])
    assert.equal(built.brokenImages, undefined)
    assert.ok(built.a11yViolations?.some((v) => v.id === 'button-name'))
  },
)

test('extract rejects overlapping STORED ZIP bomb without memory expansion', () => {
  const payload = new Uint8Array(256 * 1024).fill(0x42)
  const name = new TextEncoder().encode('a.txt')
  const lfh = new Uint8Array(30 + name.length)
  const lv = new DataView(lfh.buffer)
  lv.setUint32(0, 0x04034b50, true)
  lv.setUint16(4, 20, true)
  lv.setUint16(8, 0, true)
  lv.setUint32(18, payload.length, true)
  lv.setUint32(22, 0, true)
  lv.setUint16(26, name.length, true)
  lfh.set(name, 30)
  const cdOffset = lfh.length + payload.length
  const cdParts: Uint8Array[] = []
  let cdSize = 0
  for (let i = 0; i < 20; i++) {
    const n = new TextEncoder().encode(`f${i}.txt`)
    const cd = new Uint8Array(46 + n.length)
    const cv = new DataView(cd.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, 0, true)
    cv.setUint32(20, payload.length, true)
    cv.setUint32(24, 0, true)
    cv.setUint16(28, n.length, true)
    cv.setUint32(42, 0, true)
    cd.set(n, 46)
    cdParts.push(cd)
    cdSize += cd.length
  }
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, 20, true)
  ev.setUint16(10, 20, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, cdOffset, true)
  const bomb = new Uint8Array(cdOffset + cdSize + eocd.length)
  bomb.set(lfh, 0)
  bomb.set(payload, lfh.length)
  let pos = cdOffset
  for (const part of cdParts) {
    bomb.set(part, pos)
    pos += part.length
  }
  bomb.set(eocd, pos)
  assert.throws(() => extract(bomb))
})

test(
  'browserAudit loads axe-core and detects axe-only rules such as color-contrast',
  { skip: !hasChromium },
  async (t) => {
    const doc =
      '<!doctype html><html lang="en"><head><title>Contrast Test</title></head>' +
      '<body style="background:#ffffff"><main><h1>Heading</h1>' +
      '<p style="color:#cccccc;background:#ffffff;font-size:14px">Low contrast helper text</p>' +
      '<div role="invalid-role">Invalid role</div>' +
      '</main></body></html>'
    const logs: string[] = []
    const audit = await browserAudit(doc, [], {
      signal: AbortSignal.timeout(40_000),
      onLog: (line) => logs.push(line),
    })
    if (audit.checks.some((c) => c.name === 'browser' && c.status === 'unknown')) {
      t.skip('Sandboxed Chromium unavailable in this environment')
      return
    }
    assert.deepEqual(logs, [], 'expected axe-core to run without warnings; got: ' + JSON.stringify(logs))
    assert.ok(
      audit.a11yViolations?.some((v) => v.id === 'color-contrast'),
      'expected axe-core to report color-contrast violation; got: ' +
        JSON.stringify({ a11yViolations: audit.a11yViolations, checks: audit.checks, logs }),
    )
    assert.ok(
      audit.a11yViolations?.some((v) => v.id === 'aria-roles'),
      'expected axe-core to report aria-roles violation; got: ' +
        JSON.stringify({ a11yViolations: audit.a11yViolations, checks: audit.checks, logs }),
    )
  },
)

test('RegistryCache Singleflight deduplicates concurrent loads and registryFetch verifies packument SRI & ETag 304', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'idk-reg-sri-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cache = new RegistryCache(dir, 2 * 1024 * 1024, 30)

  // Singleflight deduplication
  let loads = 0
  const [a, b] = await Promise.all([
    cache.fetchOnce('/same', async () => {
      loads++
      await new Promise((r) => setTimeout(r, 20))
      return { status: 200, type: 'application/json', body: Buffer.from('{}') }
    }),
    cache.fetchOnce('/same', async () => {
      loads++
      return { status: 200, type: 'application/json', body: Buffer.from('{}') }
    }),
  ])
  assert.equal(loads, 1)
  assert.deepEqual(a.body, b.body)

  // ETag 304 revalidation + packument dist.integrity SRI verification
  const gzipHeader = Buffer.from([0x1f, 0x8b, 0x08, 0x00])
  const goodTgz = Buffer.concat([gzipHeader, Buffer.from('good-tarball-payload')])
  const tamperedTgz = Buffer.concat([gzipHeader, Buffer.from('tampered-payload')])
  const goodSri = 'sha512-' + createHash('sha512').update(goodTgz).digest('base64')
  const packument = Buffer.from(
    JSON.stringify({
      name: 'sri-pkg',
      versions: {
        '1.0.0': {
          dist: {
            tarball: 'https://registry.npmjs.org/sri-pkg/-/sri-pkg-1.0.0.tgz',
            integrity: goodSri,
          },
        },
      },
    }),
  )

  let metaHits = 0
  let sawIfNoneMatch = false
  let serveTampered = false
  const origFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = origFetch
  })
  globalThis.fetch = (async (target: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof target === 'string' ? target : target instanceof URL ? target.href : target.url
    if (href === 'https://registry.npmjs.org/sri-pkg') {
      metaHits++
      const headers = new Headers(init?.headers)
      if (headers.get('if-none-match') === '"etag-v1"') {
        sawIfNoneMatch = true
        return new Response(null, { status: 304, headers: { etag: '"etag-v1"' } })
      }
      return new Response(packument, {
        status: 200,
        headers: { 'content-type': 'application/json', etag: '"etag-v1"' },
      })
    }
    if (href === 'https://registry.npmjs.org/sri-pkg/-/sri-pkg-1.0.0.tgz') {
      return new Response(serveTampered ? tamperedTgz : goodTgz, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      })
    }
    return origFetch(target, init)
  }) as typeof fetch

  const integrityMap = new Map<string, string>()
  const meta1 = await registryFetch('/sri-pkg', AbortSignal.timeout(5000), cache, integrityMap)
  assert.equal(meta1.status, 200)
  assert.equal(integrityMap.get('/sri-pkg/-/sri-pkg-1.0.0.tgz'), goodSri)
  // Wait past 30ms TTL -> triggers conditional If-None-Match -> 304 revalidation
  await new Promise((r) => setTimeout(r, 50))
  const meta2 = await registryFetch('/sri-pkg', AbortSignal.timeout(5000), cache, integrityMap)
  assert.equal(meta2.status, 200)
  assert.equal(sawIfNoneMatch, true)
  assert.equal(metaHits, 2)

  // Tampered tarball is NOT cached when expectedIntegrity fails
  serveTampered = true
  await registryFetch('/sri-pkg/-/sri-pkg-1.0.0.tgz', AbortSignal.timeout(5000), cache, integrityMap)
  assert.equal(await cache.get('/sri-pkg/-/sri-pkg-1.0.0.tgz', goodSri), undefined)

  // Valid tarball matches SRI and IS cached
  serveTampered = false
  await registryFetch('/sri-pkg/-/sri-pkg-1.0.0.tgz', AbortSignal.timeout(5000), cache, integrityMap)
  const cachedTgz = await cache.get('/sri-pkg/-/sri-pkg-1.0.0.tgz', goodSri)
  assert.ok(cachedTgz && cachedTgz.body.equals(goodTgz))
})
