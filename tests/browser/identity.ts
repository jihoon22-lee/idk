import { expect, type BrowserContext, type Page } from '@playwright/test'

// Authenticated workspace scenarios use one synthetic self-host account per worker.
// Keep the test state in memory only. Sign-in and guest tests still get fresh contexts.
let storage: Awaited<ReturnType<BrowserContext['storageState']>> | undefined
export async function login(p: Page) {
  if (storage) await p.context().addCookies(storage.cookies)
  await p.goto('/')
  if (!storage) {
    await p.getByRole('button', { name: '로그인', exact: true }).click()
    const modal = p.getByRole('dialog')
    await modal.getByLabel('이메일').fill('acceptance@example.test')
    await modal.getByLabel('비밀번호').fill('test-only-local-passphrase')
    await modal.locator('form.auth .primary').click()
    await expect(modal).toBeHidden()
  }
  await expect(p.getByRole('button', { name: '실행 설정', exact: true })).toBeVisible()
  storage = await p.context().storageState()
}
