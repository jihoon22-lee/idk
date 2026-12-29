import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configFromEnv, destinationsFromEnv, publishBuild, type BuildResult } from '../src/index.ts'
import { publicationFor, publishedFile } from '../src/destinations.ts'
import { digest } from '../src/files.ts'
import { saveBuild } from '../src/storage.ts'

const sample = new Map([
  ['index.html', Buffer.from('<h1>실행한 화면</h1>')],
  ['assets/공백 "포함".bin', Buffer.from([0, 1, 2, 3, 10, 255])],
  ['empty', Buffer.alloc(0)],
])
function result(): BuildResult {
  return {
    buildId: randomUUID(),
    checks: ['preview', 'browser 1440×900', 'browser 390×844'].map((name) => ({ name, status: 'passed' })),
    diff: '',
    changedPaths: [],
    canApply: false,
    location: 'local',
    preview: '<h1>실행한 화면</h1><p title="&amp;&gt;"></p><button>hello</button>',
  }
}
function git(...args: string[]) {
  return execFileSync('git', args, {
    env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  })
}
const opts = () => ({ signal: AbortSignal.timeout(30_000) })
const owner = 'test-owner'
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'idk-publication-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repo = join(root, 'target.git')
  const site = join(root, 'public')
  await mkdir(site)
  git('init', '--bare', '--template=', '--quiet', '--initial-branch=main', repo)
  const config = configFromEnv({
    IDK_EXECUTION_DIR: join(root, 'state'),
    IDK_LOCAL_ROOTS: join(root, 'project'),
  })
  config.destinations = destinationsFromEnv(
    {
      IDK_PUBLISH_GIT: repo,
      IDK_PUBLISH_SITE_DIR: site,
      IDK_PUBLISH_SITE_URL: 'https://pages.example.test/ideas',
    },
    config,
  )
  const build = result()
  await saveBuild(config, owner, build, undefined, sample)
  const req = (channel: 'site' | 'git') => ({
    owner,
    buildId: build.buildId,
    channel,
    seal: build.publication![channel]!.seal,
  })
  return { build, config, repo, site, req }
}

test('delivery is opt-in, separate from the app, with no inline credentials or source folder', () => {
  const c = configFromEnv({ IDK_LOCAL_ROOTS: '/tmp/project', IDK_EXECUTION_DIR: '/tmp/storage' })
  const env = { IDK_PUBLISH_SITE_URL: 'https://public.example.test', IDK_PUBLISH_SITE_DIR: '/tmp/pages' }
  assert.deepEqual(destinationsFromEnv({}, c), {})
  assert.throws(() => destinationsFromEnv({ ...env, IDK_SERVER: 'https://public.example.test' }, c))
  for (const path of ['/', '/tmp', '/tmp/site/../public', '/tmp/project/pages', '/tmp/storage', 'relative']) {
    assert.throws(() => destinationsFromEnv({ ...env, IDK_PUBLISH_SITE_DIR: path }, c))
  }
  for (const url of [
    'https://git.example/user/project.git',
    'file:///tmp/test.git',
    'ssh://git:pass@example.test/a.git',
    'ssh://git@example.test/a.git?x=1',
    'git@example:project.git',
  ]) {
    assert.throws(() => destinationsFromEnv({ IDK_PUBLISH_GIT: url }, c))
  }
  assert.equal(
    destinationsFromEnv({ IDK_PUBLISH_GIT: 'ssh://git@github.com/owner/repo.git' }, c).git,
    'ssh://git@github.com/owner/repo.git',
  )
  assert.equal(publicationFor(c, result(), 'hash', sample), undefined)
})
test('incomplete builds, partial pages and skipped checks cannot advertise unverified publication', async (t) => {
  const { config } = await fixture(t)
  const build = result()
  assert.equal(publicationFor(config, { ...build, previewTruncated: true }, 'hash', sample)?.site, undefined)
  build.checks.pop()
  assert.equal(publicationFor(config, build, 'hash', sample), undefined)
  build.checks.push({ name: 'test', status: 'skipped' })
  assert.equal(publicationFor(config, build, 'hash', sample), undefined)
  build.checks.push({ name: 'build', status: 'passed' })
  assert.ok(publicationFor(config, build, 'hash', sample)?.git)
  build.checks.push({ name: 'test', status: 'failed' })
  assert.equal(publicationFor(config, build, 'hash', sample), undefined)
})
test('no publication before interactive consent, after cancellation or for another actor or destination', async (t) => {
  const { build, config, repo, site, req } = await fixture(t)
  let asks = 0
  const deny = async () => {
    asks++
    throw new Error('declined')
  }
  await assert.rejects(
    publishBuild(config, { ...req('git'), owner: 'different' }, deny, opts()),
    /unavailable/,
  )
  await assert.rejects(publishBuild(config, { ...req('git'), seal: req('site').seal }, deny, opts()), /바뀌/)
  await assert.rejects(
    publishBuild({ ...config, destinations: { git: repo + 'other' } }, req('git'), deny, opts()),
    /바뀌/,
  )
  assert.equal(asks, 0)
  await assert.rejects(publishBuild(config, req('git'), deny, opts()), /declined/)
  const ctrl = new AbortController()
  await assert.rejects(
    publishBuild(config, req('site'), async () => ctrl.abort(), { signal: ctrl.signal }),
    /abort/i,
  )
  assert.equal(asks, 1)
  assert.equal(git('-C', repo, 'for-each-ref').length, 0)
  assert.deepEqual(await readdir(site), [])
  await writeFile(join(config.stateDir, 'builds', digest(owner), build.buildId, 'source.zip'), 'changed')
  await assert.rejects(publishBuild(config, req('site'), deny, opts()), /integrity/)
  assert.equal(asks, 1)
})
test('publication pushes exactly one new Git ref, preserving binary, Unicode and empty files', async (t) => {
  const { build, config, repo, req } = await fixture(t)
  const { revision } = (await publishBuild(
    config,
    req('git'),
    async (text, id) => {
      assert.equal(id, build.buildId)
      assert.ok(text.includes(repo))
      assert.ok(text.includes('3개'))
    },
    opts(),
  )) as { revision: string }
  assert.match(revision, /^[a-f0-9]{40}$/)
  assert.equal(
    git('-C', repo, 'for-each-ref', '--format=%(refname)').toString().trim(),
    'refs/heads/idk/' + build.buildId,
  )
  for (const [path, bytes] of sample) assert.deepEqual(git('-C', repo, 'show', revision + ':' + path), bytes)
  await assert.rejects(publishBuild(config, req('git'), async () => {}, opts()))
  assert.equal(
    git('-C', repo, 'rev-parse', 'refs/heads/idk/' + build.buildId)
      .toString()
      .trim(),
    revision,
  )
  assert.deepEqual(build.publication!.git!.paths, [...sample.keys()].sort())
  assert.equal(build.publication!.git!.parented, true)
})

test('parented Git publication creates a PR-ready commit parented on remote HEAD with clean diff', async (t) => {
  const { build, config, repo, req } = await fixture(t)
  // Seed initial commit on bare remote's default branch (main)
  const oldHtml = '<h1>old page</h1>'
  const removedTxt = 'goodbye'
  const initStream =
    'commit refs/heads/main\ncommitter seed <seed@localhost> 1700000000 +0000\ndata 12\ninitial seed\n' +
    `M 100644 inline "index.html"\ndata ${Buffer.byteLength(oldHtml)}\n${oldHtml}\n` +
    `M 100644 inline "removed.txt"\ndata ${Buffer.byteLength(removedTxt)}\n${removedTxt}\n\ndone\n`
  execFileSync('git', ['-C', repo, 'fast-import', '--quiet', '--done'], {
    input: initStream,
    env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  })
  const baseSha = git('-C', repo, 'rev-parse', 'refs/heads/main').toString().trim()
  assert.match(baseSha, /^[a-f0-9]{40}$/)

  const { revision } = (await publishBuild(
    config,
    { ...req('git'), gitMode: 'parented' },
    async (text, id) => {
      assert.equal(id, build.buildId)
      assert.ok(text.includes('PR용 부모 커밋 기반 브랜치'))
      assert.ok(!text.includes('독립 브랜치'))
    },
    opts(),
  )) as { revision: string }

  assert.match(revision, /^[a-f0-9]{40}$/)
  const ref = 'refs/heads/idk/' + build.buildId
  assert.equal(git('-C', repo, 'rev-parse', ref).toString().trim(), revision)
  assert.equal(
    git('-C', repo, 'rev-parse', ref + '^')
      .toString()
      .trim(),
    baseSha,
  )

  // Verify exact tree contents
  for (const [path, bytes] of sample) assert.deepEqual(git('-C', repo, 'show', revision + ':' + path), bytes)

  // Verify clean PR diff relative to baseSha: index.html modified, removed.txt deleted, new files added
  const nameStatus = git('-C', repo, 'diff', '--name-status', baseSha, revision).toString().trim()
  assert.ok(nameStatus.includes('M\tindex.html'))
  assert.ok(nameStatus.includes('D\tremoved.txt'))
  assert.ok(nameStatus.includes('A\tempty'))

  // Re-pushing to the same ref fails cleanly via --force-with-lease
  await assert.rejects(publishBuild(config, { ...req('git'), gitMode: 'parented' }, async () => {}, opts()))
})

test('parented Git publication fails with actionable message when remote has no HEAD commit', async (t) => {
  const { config, req } = await fixture(t)
  await assert.rejects(
    publishBuild(
      config,
      { ...req('git'), gitMode: 'parented' },
      async (text) => {
        assert.ok(text.includes('PR용 부모 커밋 기반 브랜치'))
      },
      opts(),
    ),
    /HEAD|독립 브랜치|orphan/,
  )
})

test('a static publication creates only a sandboxed view of the reviewed page and never overwrites it', async (t) => {
  const { build, config, site, req } = await fixture(t)
  const name = publishedFile(build.buildId)
  assert.equal(build.publication?.site?.name, 'https://pages.example.test/ideas/' + name)
  const confirmation = async () => {}
  const trials = await Promise.allSettled(
    [1, 2].map(() => publishBuild(config, req('site'), confirmation, opts())),
  )
  assert.equal(trials.filter((t) => t.status === 'fulfilled').length, 1)
  assert.deepEqual(await readdir(site), [name])
  const html = await readFile(join(site, name), 'utf8')
  assert.match(html, /sandbox="allow-scripts allow-forms"/)
  assert.ok(!html.includes('allow-same-origin') && !html.includes('<button>'))
  assert.match(html, /&lt;button&gt;hello/)
  await writeFile(join(site, name), 'someone else')
  await assert.rejects(publishBuild(config, req('site'), confirmation, opts()))
  assert.equal(await readFile(join(site, name), 'utf8'), 'someone else')
})
