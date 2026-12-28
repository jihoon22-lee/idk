import { test, expect, type Page, type Locator } from '@playwright/test'
import { stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homePath } from '../../scripts/study-fixture.ts'
import type { Job, Project } from '../../packages/contracts/src/index.ts'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const path = process.env.IDK_SCREENSHOT_DIR
const heading = '어떤 경험을 탐색해 볼까요?'
const screenshot = async (p: Page, name: string) => {
  if (!path) return
  await p.evaluate(() => document.fonts.ready)
  await p.screenshot({ path: join(path, 'study-' + name + '.png'), animations: 'disabled' })
}

test('design and implement a new idk landing experience in a private checkout', async ({ page: p }) => {
  test.setTimeout(900000)
  const errors: string[] = []
  p.on('pageerror', (e) => errors.push(e.message))
  const dialog = p.getByRole('dialog')
  const cards = p.locator('.candidate')
  const card = cards.first()
  const embedded = (i = 0) => cards.nth(i).frameLocator('iframe').frameLocator('iframe')
  const waitSaved = async () => expect(p.getByText('저장됨', { exact: true })).toBeVisible()
  const openAction = async (name: string) => {
    await button(card, '후보 작업').click()
    await p.getByRole('menuitem', { name, exact: true }).click()
  }
  const runs = async () =>
    (
      (await (await p.request.get('/api/projects/' + new URL(p.url()).hash.slice(3) + '/runs')).json()) as {
        runs: Job[]
      }
    ).runs
  const connected =
    await test.step('capture the current screen and submit it to the loopback fixture', async () => {
      await p.goto('/')
      await button(p, '로그인').click()
      await dialog.getByLabel('이메일').fill('study@example.test')
      await dialog.getByLabel('비밀번호').fill('test-only-acceptance')
      await dialog.locator('.auth .primary').click()
      await expect(dialog).toBeHidden()
      await expect(button(p, '실행 설정')).toBeVisible()
      await p.evaluate(() => document.fonts.ready)
      const image = await p.screenshot()
      await p.getByLabel('파일 선택').setInputFiles({ name: 'idk.png', mimeType: 'image/png', buffer: image })
      await expect(p.locator('.attachment-strip')).toContainText('idk.png')
      await p
        .getByLabel('새 탐색 요청')
        .fill('idk에서 무엇을 할 수 있는지 알기 쉽도록 첫 화면을 바꾸고 싶어.')
      await button(p, '탐색 계획 열기').click()
      await button(dialog, '모델 및 예산 설정').click()
      await dialog.getByLabel('실행당 최대 시간(초)').fill('750')
      await button(dialog, '3개 후보 생성').click()
      await expect(cards).toHaveCount(3)
      await expect(p.locator('.candidate iframe')).toHaveCount(3, { timeout: 60000 })
      await expect(embedded().locator('h1')).toHaveText(heading)
      const { root } = (await (await p.request.get('/api/test/scope')).json()) as { root: string }
      return root
    })
  const original = await readFile(join(connected, homePath), 'utf8')
  await test.step('try different flows, mix A and B, retain the first headline, reject C', async () => {
    await embedded(1).getByRole('button', { name: '제품 기획' }).click()
    await expect(embedded(1).getByLabel('생각')).toHaveValue('제품 기획')
    await embedded(1)
      .getByRole('button', { name: /시작하기/ })
      .click()
    await expect(embedded(1).locator('output')).toContainText('제품 기획')
    await screenshot(p, 'directions')
    await button(card, '화면 요소 고정').click()
    await embedded().locator('h1').click()
    await expect(p.locator('.studio-tools button[aria-label="의견과 고정"] b')).toHaveText('1')
    await button(card, '선택').click()
    await button(cards.nth(1), '선택').click()
    await button(cards.nth(2), '이 방향 제외').click()
    await p.locator('.discovery-actions button.primary').click()
    await dialog.getByLabel('탐색할 내용').fill('A 제목과 B에서 바로 선택할 수 있는 주제를 살려 줘.')
    await button(dialog, '1개 후보 생성').click()
    await expect(cards).toHaveCount(1)
    await expect(embedded().locator('h1')).toHaveText(heading)
    await expect(embedded().getByRole('button', { name: '제품 기획' })).toBeVisible()
    await openAction('이 결과로 확정')
    await button(dialog, '확정하기').click()
    await waitSaved()
  })
  await test.step('create a product specification, select only Home.tsx, explicitly consent and implement', async () => {
    await openAction('제품 명세 만들기')
    await button(dialog, '1개 후보 생성').click()
    await expect(card).toContainText('사용자 여정')
    await openAction('이 결과로 확정')
    await button(dialog, '확정하기').click()
    await waitSaved()
    await p.locator('.run-head').getByRole('button', { name: '소스 연결' }).click()
    await button(dialog, '로컬 폴더').click()
    await dialog.getByLabel('등록된 프로젝트 경로').fill(connected)
    await button(dialog, '파일 확인').click()
    await dialog.getByLabel('파일 검색').fill('Home.tsx')
    await dialog.getByLabel(homePath).check()
    await button(dialog, '1개 선택하고 연결').click()
    await openAction('AI로 구현')
    const scope = dialog.getByRole('switch', { name: /선택한 소스 1개/ })
    await expect(scope).toHaveAttribute('aria-checked', 'false')
    await scope.click()
    await button(dialog, '1개 후보 생성').click()
    await expect(card).toContainText('새 첫 화면 구현')
    expect((await runs()).filter((r) => r.payload.sourceConsent)).toHaveLength(1)
  })
  await test.step('build inside Docker, run the new test and validate two real Chromium viewports', async () => {
    await button(p, '개발').click()
    await button(p, '빌드 · 테스트').click()
    await dialog.locator('summary').filter({ hasText: '실행 명령과 포트' }).click()
    await dialog.getByPlaceholder('npm run build').fill('pnpm --filter @idk/web build')
    await dialog.getByPlaceholder('npm test').fill('node --test study.test.mjs')
    await button(dialog, '실행하기').click()
    await expect
      .poll(async () => (await runs()).find((j) => j.payload.kind === 'build')?.status, {
        timeout: 720000,
        intervals: [1000, 3000, 5000],
      })
      .toMatch(/^(succeeded|failed|unknown|cancelled)$/)
    const build = (await runs()).find((r) => r.payload.kind === 'build')!
    const checks = build.result?.build?.checks
    const evidence = JSON.stringify({ error: build.error, checks, logs: build.logs.slice(-6) })
    expect(build.status, evidence).toEqual('succeeded')
    for (const k of ['build', 'test', 'browser 1440×900', 'browser 390×844']) {
      expect(checks?.find((c) => c.name === k)?.status, evidence).toBe('passed')
    }
    expect(build.result?.build?.previewTruncated).not.toBe(true)
    await expect(p.locator('.bld-passed').filter({ hasText: '390×844' })).toHaveCount(1)
    await screenshot(p, 'checks')
    expect(await readFile(join(connected, homePath), 'utf8')).toBe(original)
    const zip = p.waitForEvent('download')
    await button(p, '실행한 소스 ZIP 다운로드').click()
    expect((await stat(await (await zip).path())).size).toBeGreaterThan(50000)
  })
  await test.step('review and selectively apply only the chosen change, reopen a day later', async () => {
    await button(p, '변경 사항').click()
    await expect(p.getByRole('region', { name: '코드 변경 내역' })).toContainText('경험')
    await button(p, '원본에 반영').click()
    await dialog.getByLabel(homePath).check()
    await dialog.getByLabel(/직접 수정하거나 삭제/).check()
    await button(dialog, '1개 원본에 반영').click()
    await expect(p.getByText('원본에 반영한 파일 1개')).toBeVisible()
    await waitSaved()
    expect(await readFile(join(connected, homePath), 'utf8')).toMatch(/<span>\s*경험/)
    expect(await readFile(homePath, 'utf8')).toBe(original)
    await expect(stat(join(connected, 'study.test.mjs'))).rejects.toThrow()
    const reopening = p.url()
    await p.clock.setFixedTime(Date.now() + 86400000)
    await p.goto('/')
    await p.goto(reopening)
    await waitSaved()
    const project = (await (
      await p.request.get('/api/projects/' + new URL(p.url()).hash.slice(3))
    ).json()) as Project
    expect(project.state.rounds).toHaveLength(4)
    expect(project.state.decisions.length).toBeGreaterThanOrEqual(2)
    expect(project.state.pins[0].element?.html).toContain(heading)
    expect(project.state.excluded).toHaveLength(1)
    await button(p, '탐색 지도').click()
    await expect(p.locator('.react-flow__node')).toHaveCount(6)
    await screenshot(p, 'map')
    await p.locator('.react-flow__node').filter({ hasText: '한 줄과 주제 선택' }).click()
    await expect(embedded().locator('h1')).toHaveText(heading)
    await button(card, '화면 일부 수정').click()
    await embedded().locator('p').click()
    await dialog.getByLabel('표시할 문구').fill('편하게 한 줄로 시작하세요.')
    await button(dialog, '새 버전으로 저장').click()
    await waitSaved()
    await expect(embedded().locator('h1')).toHaveText(heading)
    await expect(embedded().locator('p')).toHaveText('편하게 한 줄로 시작하세요.')
    expect(errors).toEqual([])
  })
  await test.step('reopen the completed study in a fresh guest context without transferring permissions', async () => {
    await p.locator('.crumb-title').click()
    await p.getByRole('menuitem', { name: '프로젝트 내보내기' }).click()
    const exporting = p.waitForEvent('download')
    await button(dialog, 'idk 파일 저장').click()
    const file = await exporting
    const bytes = await readFile(await file.path())
    const text = bytes.toString('utf8')
    const data = JSON.parse(text)
    expect(data.rounds).toHaveLength(5)
    expect(text).not.toContain(connected)
    expect(text).not.toContain('study@example.test')
    expect(text).not.toContain('test-only-acceptance')
    expect(text).not.toMatch(
      /"(ticket|unconfirmed|buildTicket|appliedTicket|logs|payload|projectFiles|uploads|settings|route|sourceConsent)":/,
    )
    expect(data.rounds[3].candidates[0].content.files[homePath]).toContain('경험')
    const guest = await p
      .context()
      .browser()!
      .newContext({
        baseURL: new URL(p.url()).origin,
        locale: 'ko-KR',
        viewport: { width: 1280, height: 840 },
      })
    try {
      const fresh = await guest.newPage()
      const writes: string[] = []
      fresh.on('request', (r) => {
        if (r.method() !== 'GET') writes.push(new URL(r.url()).pathname)
      })
      await fresh.goto('/')
      await expect(button(fresh, '로그인')).toBeVisible()
      await button(fresh, 'idk 파일 열기').click()
      await fresh
        .getByLabel('idk 프로젝트 파일')
        .setInputFiles({ name: 'idk-home.idk.json', mimeType: 'application/json', buffer: bytes })
      await expect(fresh.getByRole('dialog')).toContainText('탐색 5개 · 결과 7개')
      await button(fresh, '이 탭에서 열기').click()
      await expect(fresh).toHaveURL(/#guest\/local-/)
      const preview = fresh.locator('.candidate').first().frameLocator('iframe').frameLocator('iframe')
      await expect(preview.locator('h1')).toHaveText(heading)
      await expect(preview.locator('p')).toHaveText('편하게 한 줄로 시작하세요.')
      await button(fresh, '탐색 지도').click()
      await expect(fresh.locator('.react-flow__node')).toHaveCount(7)
      await screenshot(fresh, 'restored')
      expect(writes).toEqual([])
      if (path) await file.saveAs(join(path, 'idk-home.idk.json'))
    } finally {
      await guest.close()
    }
  })
})
