import { test, expect, type Page, type Locator } from '@playwright/test'
import { join } from 'node:path'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const card = (p: Page, i = 0) => p.locator('.candidate').nth(i)
const saved = (p: Page) => expect(p.locator('.save-info')).toHaveText('저장됨')
async function openExample(p: Page) {
  await p.goto('/')
  await button(p, '로그인').click()
  const modal = p.getByRole('dialog')
  await modal.getByLabel('이메일').fill('acceptance@example.test')
  await modal.getByLabel('비밀번호').fill('test-only-local-passphrase')
  await modal.locator('form.auth .primary').click()
  await expect(button(p, '실행 설정')).toBeVisible()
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
