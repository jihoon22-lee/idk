import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
import type { Sandbox } from '@vercel/sandbox'
import { configFromEnv, createExecutor, type BuildRequest } from '../src/index.ts'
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
import { registryFetch } from '../src/docker.ts'
import { validateExecution } from '../src/run.ts'
import { executionFailure } from '../src/executor.ts'
import { prepareDependencies, installCommands } from '../src/dependencies.ts'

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
  assert.match(doc.preview!, /data:text\/css/)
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
  const save = async (who: string) => {
    const buildId = randomUUID()
    await saveBuild(
      config,
      who,
      { buildId, location: 'local', checks: [], changedPaths: ['image.png'], diff: '', canApply: false },
      undefined,
      payload,
    )
    return run.archive({ owner: who, buildId }, opts())
  }
  const results = await Promise.allSettled([save(owner), save(owner)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const issue = results.find((r) => r.status === 'rejected')
  assert.match(String(issue?.reason), /archive limit/)
  assert.ok((await save('other-project')).length >= 650_000)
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
