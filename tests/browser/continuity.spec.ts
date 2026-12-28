import { login } from './identity.ts'
import { test, expect, type Page, type Locator } from '@playwright/test'
import { join } from 'node:path'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const card = (p: Page, i = 0) => p.locator('.candidate').nth(i)
const saved = (p: Page) => expect(p.locator('.save-info')).toHaveText('저장됨')
async function openExample(p: Page) {
  await login(p)
  await p.goto('/#guest/trip')
  await button(p, '내 공간에 저장').click()
  await expect(p).toHaveURL(/#p\/[a-f\d-]+$/)
  await saved(p)
}
async function openPoints(p: Page) {
  await p.locator('.crumb-title').click()
  await p.getByRole('menuitem', { name: '저장 지점', exact: true }).click()
  await expect(p.getByRole('dialog')).toBeVisible()
}
test('a lost save response keeps the same receipt and stores a tiny selection edit only once', async ({
  page: p,
}) => {
  await openExample(p)
  const receipts: string[] = []
  const sizes: number[] = []
  let duplicateRuns = 0
  await p.route('**/api/projects/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    receipts.push(route.request().postDataJSON().receipt)
    sizes.push(route.request().postDataBuffer()!.length)
    if (receipts.length !== 1) return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort('failed')
  })
  p.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/runs')) duplicateRuns++
  })
  await button(card(p), '선택').click()
  await button(p, '다시 저장').click()
  await saved(p)
  expect(receipts.length).toBe(2)
  expect(receipts[0]).toBe(receipts[1])
  expect(sizes[0]).toBeLessThan(1100)
  const read = await p.request.get('/api/projects/' + new URL(p.url()).hash.slice(3))
  expect((await read.json()).revision).toBe(2)
  await p.reload()
  await expect(button(card(p), '선택됨')).toBeVisible()
  expect(duplicateRuns).toBe(0)
})
test('parallel tabs keep their own selection, restore either checkpoint and never launch a run', async ({
  page: p,
}) => {
  await openExample(p)
  const other = await p.context().newPage()
  await other.goto(p.url())
  await saved(other)
  await button(card(p), '선택').click()
  await saved(p)
  await button(card(other, 1), '선택').click()
  await expect(other.locator('.conflict')).toContainText('다른 탭')
  await button(other, '내 변경 보관 후 최신본 열기').click()
  await expect(button(card(other), '선택됨')).toBeVisible()
  await expect(button(card(other, 1), '선택')).toBeVisible()
  await openPoints(other)
  const recovery = other.locator('.checkpoint-item').filter({ hasText: '충돌 사본' })
  await button(recovery, '복원').click()
  await button(other, '이 시점으로 복원').click()
  await expect(button(card(other, 1), '선택됨')).toBeVisible()
  await expect(button(card(other), '선택')).toBeVisible()
  await openPoints(other)
  const dialog = other.getByRole('dialog')
  await dialog.getByLabel('지금 상태 저장').fill('두 번째 방향')
  await button(dialog, '저장').click()
  await expect(dialog).toContainText('두 번째 방향')
  if (process.env.IDK_SCREENSHOT_DIR)
    await other.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, 'checkpoints.png') })
  const back = other.locator('.checkpoint-item').filter({ hasText: '복원 전' }).first()
  await button(back, '복원').click()
  await button(other, '이 시점으로 복원').click()
  await expect(button(card(other), '선택됨')).toBeVisible()
  const results = await other.request.get('/api/projects/' + new URL(p.url()).hash.slice(3) + '/runs')
  expect((await results.json()).runs).toEqual([])
  await other.close()
})

test('library finds a specific candidate, files projects and restores trash on mobile', async ({
  page: p,
}) => {
  await openExample(p)
  const id = new URL(p.url()).hash.slice(3)
  const url = '/api/projects/' + id
  const original = await (await p.request.get(url)).json()
  const markedTitle = '실험실 · 플래너'
  const headers = { 'x-idk-request': '1', origin: new URL(p.url()).origin }
  const update = await p.request.put(url, { headers, data: { ...original, title: markedTitle } })
  expect(update.ok()).toBeTruthy()
  await p.goto('/#projects')
  await p.reload()
  const entry = p.locator('.library-entry').filter({ hasText: markedTitle })
  await button(entry, '즐겨찾기에 추가').click()
  await expect(button(entry, '즐겨찾기에서 제거')).toBeVisible()
  await button(p, '즐겨찾기').click()
  await expect(entry).toBeVisible()
  await button(p, '진행 목록').click()
  await button(entry, markedTitle + ' 작업').click()
  await p.getByRole('menuitem', { name: '보관함으로 이동' }).click()
  await expect(entry).toHaveCount(0)
  await button(p, '보관함').click()
  await expect(entry).toBeVisible()
  await p.keyboard.press('Control+p')
  const box = p.getByRole('combobox', { name: '내 작업 검색' })
  await box.fill('나의 하루 일정')
  await p.getByRole('option').filter({ hasText: markedTitle }).first().click()
  await expect(p.locator('.candidate')).toHaveCount(1)
  await expect(p.locator('.candidate .candidate-name')).toContainText('나의 하루 일정')
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto('/#projects')
  await button(p, '보관함').click()
  await expect(entry).toBeVisible()
  expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  await button(entry, markedTitle + ' 작업').click()
  await p.getByRole('menuitem', { name: '휴지통으로 이동' }).click()
  await button(p, '휴지통').click()
  await button(entry, '복원').click()
  await button(p, '진행 목록').click()
  await expect(entry).toBeVisible()
  await expect(button(entry, '즐겨찾기에서 제거')).toBeVisible()
  if (process.env.IDK_SCREENSHOT_DIR) {
    await p.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, 'library-mobile.png') })
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, 'library.png') })
  }
})

test('blind pair comparison restores the next match on reload, without starting a generation', async ({
  page: p,
}) => {
  await openExample(p)
  const match = button(p, '둘씩 고르기')
  if (await p.getByRole('button', { name: '알림 닫기' }).isVisible()) await button(p, '알림 닫기').click()
  await match.click()
  const preview = p.locator('.pair-card').first().frameLocator('iframe').frameLocator('iframe')
  const name = preview.locator('#name')
  await expect(name).toHaveText('Grindelwald')
  const initial = await p.locator('.pair-card header').allTextContents()
  await preview.locator('#next').click()
  await expect(name).not.toHaveText('Grindelwald')
  await p.getByLabel('두 시안 크기').selectOption('390')
  await p.getByLabel('이번 비교 메모').fill('시작 버튼이 눈에 잘 띄어요.')
  if (process.env.IDK_SCREENSHOT_DIR)
    await p.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, 'pairs.png') })
  await button(p, '1번 선택').click()
  await expect(p.locator('.pair-progress')).toContainText('2 / 3')
  await saved(p)
  const next = await p.locator('.pair-card header').allTextContents()
  await p.reload()
  await match.click()
  await expect(p.locator('.pair-progress')).toContainText('2 / 3')
  expect(await p.locator('.pair-card header').allTextContents()).toEqual(next)
  await button(p, '직전 선택 취소').click()
  await expect(p.locator('.pair-progress')).toContainText('1 / 3')
  expect(await p.locator('.pair-card header').allTextContents()).toEqual(initial)
  await expect(p.getByLabel('이번 비교 메모')).toHaveValue('시작 버튼이 눈에 잘 띄어요.')
  await button(p, '1번 선택').click()
  await button(p, '중간 결과').click()
  await button(p, '이어서 비교').click()
  await button(p, '둘 다 좋아요').click()
  await button(p, '보류').click()
  await expect(p.locator('.pair-rank')).toHaveCount(3)
  await p.locator('.pair-records summary').click()
  await expect(p.locator('.pair-records')).toContainText('시작 버튼이 눈에 잘 띄어요.')
  if (process.env.IDK_SCREENSHOT_DIR)
    await p.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, 'pair-score.png') })
  const selected = await p.locator('.pair-rank[aria-pressed=true]').count()
  expect(selected).toBeGreaterThan(0)
  await button(p, '선택 적용').click()
  await expect(button(p, '선택됨')).toHaveCount(selected)
  await saved(p)
  const results = await p.request.get('/api/projects/' + new URL(p.url()).hash.slice(3) + '/runs')
  expect((await results.json()).runs).toEqual([])
})
test('mobile comparison switches drafts and allows no winners without rejecting the original', async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto('/#guest/essay')
  await button(p, '둘씩 고르기').click()
  const first = p.locator('.pair-card:visible')
  await expect(first).toHaveCount(1)
  const before = await first.innerText()
  await button(p, '2번 보기').click()
  expect(await first.innerText()).not.toBe(before)
  if (process.env.IDK_SCREENSHOT_DIR)
    await p.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, 'pair-mobile.png') })
  for (const width of [390, 361, 320]) {
    await p.setViewportSize({ width, height: 740 })
    expect(
      await p.locator('.pair-picker').evaluate((e) => e.scrollWidth - e.clientWidth),
    ).toBeLessThanOrEqual(1)
    expect(
      await p.locator('.studio-tools').evaluate((e) => e.scrollWidth - e.clientWidth),
    ).toBeLessThanOrEqual(1)
    await button(p, '둘 다 아님').click()
  }
  await expect(button(p, '선택 적용')).toBeDisabled()
  await expect(button(p, '다른 방향 탐색')).toBeVisible()
  await button(p, '다시 비교').click()
  await button(p.getByRole('dialog'), '다시 비교').click()
  await expect(p.locator('.pair-progress')).toContainText('1 / 3')
  await button(p, '둘씩 고르기 닫기').click()
  await expect(button(p, '선택')).toHaveCount(3)
})

test('the notebook brings back pending checks and prints only the selected record after reopening', async ({
  page: p,
}) => {
  await openExample(p)
  const id = p.url()
  const panel = p.getByRole('dialog')
  const memo = '일정에 코스를 담는 과정을 비교해 보았다.'
  await button(p, '작업 노트').click()
  await panel.getByLabel('다음에 이어서 할 일').fill(memo)
  const item = panel.getByLabel('확인 항목 추가')
  await item.fill('작은 화면에서 선택 버튼 눌러 보기')
  await item.press('Enter')
  await panel.getByRole('checkbox').check()
  await item.fill('여행 일정을 내보낼 방법 찾기')
  await button(panel, '노트 저장').click()
  await expect(button(panel, '노트 저장')).toBeDisabled()
  await saved(p)
  await p.reload()
  await button(p, '작업 노트').click()
  await expect(panel.getByLabel('다음에 이어서 할 일')).toHaveValue(memo)
  await expect(panel.getByRole('checkbox')).toHaveCount(2)
  await expect(panel.getByRole('checkbox').first()).toBeChecked()
  await expect(panel.getByRole('checkbox').last()).not.toBeChecked()
  if (process.env.IDK_SCREENSHOT_DIR)
    await p.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, 'notebook.png') })
  const file = p.waitForEvent('download')
  await button(panel, '노트 Markdown 저장').click()
  const { readFile } = await import('node:fs/promises')
  const content = await readFile(await (await file).path(), 'utf8')
  expect(content).toContain('[x] 작은 화면')
  expect(content).toContain('[ ] 여행 일정')
  expect(content).not.toContain('data:image')
  await button(panel, '요약 보기').click()
  await expect(panel.locator('.notebook-output')).toContainText(memo)
  await p.emulateMedia({ media: 'print' })
  await expect(p.locator('.shell')).toBeHidden()
  await expect(panel.locator('.notebook-output')).toBeVisible()
  await p.emulateMedia({ media: 'screen' })
  await p.keyboard.press('Escape')
  await p.goto('/#projects')
  await expect(p.locator('.lib-card-title').filter({ hasText: '여행 일정을 내보낼 방법 찾기' })).toHaveCount(
    1,
  )
  await p.goto(id)
  await p.setViewportSize({ width: 360, height: 740 })
  await button(p, '작업 노트').click()
  expect(
    await panel.locator('.modal-body').evaluate((e) => e.scrollWidth - e.clientWidth),
  ).toBeLessThanOrEqual(1)
  await p.locator('.notebook-results button').nth(1).click()
  await expect(p.locator('.candidate')).toHaveCount(1)
  await expect(p.locator('.candidate-name')).toContainText('나의 하루 일정')
})

test('pending text and an upload resolving after navigation remain in their original exploration', async ({
  page: p,
}) => {
  await openExample(p)
  await button(p, '의견과 고정').click()
  const draft = p.getByLabel('의견과 다음 요청')
  await draft.fill('이 글은 원래 탐색에만 남아요.')
  let latch!: () => void
  const release = new Promise<void>((r) => {
    latch = r
  })
  let received!: () => void
  const started = new Promise<void>((r) => {
    received = r
  })
  await p.route('**/api/uploads', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const result = await route.fetch()
    expect(result.ok()).toBeTruthy()
    received()
    await release
    await route.fulfill({ response: result })
  })
  await p
    .locator('.notes')
    .getByLabel('파일 선택', { exact: true })
    .setInputFiles({ name: 'first-only.md', mimeType: 'text/markdown', buffer: Buffer.from('LOCAL_ONLY') })
  await started
  const f = card(p).frameLocator('iframe').frameLocator('iframe')
  await button(card(p), '화면 일부 수정').click()
  await f.locator('#name').click()
  const panel = p.getByRole('dialog')
  await panel.getByLabel('표시할 문구').fill('저녁 산책')
  await button(panel, '새 버전으로 저장').click()
  await expect(p.locator('.round-number')).toContainText('2차')
  latch()
  await expect(draft).toHaveValue('')
  await expect(p.locator('.notes .attachment-strip')).toHaveCount(0)
  await draft.fill('두 번째 탐색의 메모')
  await button(p, '탐색 이력').click()
  await p.locator('.history>button').last().click()
  await expect(draft).toHaveValue('이 글은 원래 탐색에만 남아요.')
  await expect(p.locator('.notes .attachment-strip')).toContainText('first-only.md')
  await button(p, '탐색 이력').click()
  await p.locator('.history>button').filter({ hasText: '2 ·' }).click()
  await expect(draft).toHaveValue('두 번째 탐색의 메모')
  await expect(p.locator('.notes .attachment-strip')).toHaveCount(0)
  const result = await p.request.get('/api/projects/' + new URL(p.url()).hash.slice(3))
  expect(JSON.stringify((await result.json()).state)).not.toContain('이 글은 원래 탐색')
})

test('returning online reconciles the interrupted save once and never generates in the background', async ({
  page: p,
}) => {
  await openExample(p)
  const writes: string[] = []
  p.on('request', (r) => {
    if (r.method() === 'POST') writes.push(new URL(r.url()).pathname)
  })
  await p.context().setOffline(true)
  await button(card(p), '선택').click()
  await expect(p.locator('.conflict')).toBeVisible()
  await expect(button(card(p), '선택됨')).toBeVisible()
  await p.context().setOffline(false)
  await saved(p)
  await expect(p.locator('.conflict')).toHaveCount(0)
  await p.reload()
  await expect(button(card(p), '선택됨')).toBeVisible()
  const snapshot = await p.request.get('/api/projects/' + new URL(p.url()).hash.slice(3))
  expect((await snapshot.json()).revision).toBe(2)
  expect(writes).toEqual([])
})

test('pinning a preview stays in the pair while a private note becomes a condition only after review', async ({
  page: p,
}) => {
  await openExample(p)
  await button(p, '둘씩 고르기').click()
  const first = p.locator('.pair-card').first()
  const heading = first.frameLocator('iframe').frameLocator('iframe').locator('#name')
  await expect(heading).toBeVisible()
  await button(first, '1번 화면 요소 고정').click()
  await heading.click()
  await expect(button(first, '1번 화면 요소 고정')).toHaveAttribute('aria-pressed', 'false')
  await expect(p.locator('.pair-progress')).toContainText('1 / 3')
  await expect(button(p, '의견과 고정').locator('b')).toHaveText('1')
  await p.getByLabel('이번 비교 메모').fill('개인 메모 · 동선이 좋음')
  await button(p, '1번 선택').click()
  await button(p, '중간 결과').click()
  await p.locator('.pair-records summary').click()
  await button(p, '조건으로 검토').click()
  const d = p.getByRole('dialog')
  await expect(d.getByLabel('고정할 조건')).toHaveValue('개인 메모 · 동선이 좋음')
  await button(d, '취소').click()
  await expect(button(p, '의견과 고정').locator('b')).toHaveText('1')
  await button(p, '조건으로 검토').click()
  await d.getByLabel('고정할 조건').fill('첫 화면에서 동선을 한 번에 볼 수 있어야 한다')
  await button(d, '조건으로 고정').click()
  await expect(button(p, '의견과 고정').locator('b')).toHaveText('2')
  await saved(p)
  const state = (await (await p.request.get('/api/projects/' + new URL(p.url()).hash.slice(3))).json()).state
  expect(state.pins[0].element.html).toContain('Grindelwald')
  expect(state.pins[1].value).toContain('첫 화면에서 동선')
  expect(JSON.stringify(state.pins)).not.toContain('개인 메모')
  expect(state.rounds[0].pairReview.answers[0].note).toContain('개인 메모')
})

test('a lost project creation response is looked up once without resending the workspace or model request', async ({
  page: p,
}) => {
  await login(p)
  await p.goto('/#guest/trip')
  await expect(card(p)).toBeVisible()
  await button(card(p), '선택').click()
  const create: string[] = [],
    lookup: string[] = []
  const initial = (await (await p.request.get('/api/projects')).json()).projects.length
  p.on('request', (req) => {
    if (req.url().includes('/api/projects/created/')) lookup.push(req.url().split('/').at(-1)!)
  })
  await p.route('**/api/projects', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    create.push(route.request().postDataJSON().creationReceipt)
    const response = await route.fetch()
    expect(response.status()).toBe(201)
    expect((await response.body()).length).toBeLessThan(2000)
    await route.abort('failed')
  })
  await button(p, '내 공간에 저장').click()
  await saved(p)
  expect(create).toHaveLength(1)
  expect(lookup).toEqual(create)
  await p.reload()
  await expect(button(card(p), '선택됨')).toBeVisible()
  expect((await (await p.request.get('/api/projects')).json()).projects.length).toBe(initial + 1)
  expect(
    (await (await p.request.get('/api/projects/' + new URL(p.url()).hash.slice(3) + '/runs')).json()).runs,
  ).toHaveLength(0)
})
