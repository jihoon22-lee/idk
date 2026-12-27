import { expect, test, type Page } from '@playwright/test'

const pass = 'browser-test-passphrase'
const headers = { 'x-idk-request': '1' }
async function signUp(p: Page, name: string) {
  await p.goto('/', { waitUntil: 'domcontentloaded' })
  await p.getByRole('button', { name: '로그인', exact: true }).click()
  const auth = p.getByRole('dialog')
  await auth.getByRole('button', { name: /처음 오셨나요/ }).click()
  await auth.getByLabel('이메일').fill(name + '@example.test')
  await auth.getByLabel('비밀번호').fill(pass)
  await auth.getByRole('button', { name: '계정 만들기', exact: true }).click()
  await expect(p.getByRole('button', { name: '실행 설정' })).toBeVisible()
}
test('public HTTPS sessions isolate workspaces and only a user grant enables AI', async ({
  page: a,
  browser,
  baseURL,
}) => {
  test.setTimeout(360000)
  const context = await browser.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
  })
  const b = await context.newPage()
  try {
    await signUp(a, 'first')
    const session = await (await a.request.get('/api/session')).json()
    expect(session.mode).toBe('public')
    expect(session.openrouter).toBe(false)
    const cookie = (await a.context().cookies()).find((c) => c.name === 'idk_session')
    expect(cookie).toMatchObject({ secure: true, httpOnly: true })
    const available = async (p: Page) => {
      const response = await (await p.request.get('/api/options')).json()
      expect(response.server.local).toBe(false)
      expect(JSON.stringify(response)).not.toMatch(/fake-operator|synthetic-user-key/)
      return response.providers.filter((v: { available: boolean }) => v.available)
    }
    expect(await available(a)).toEqual([])
    await a.getByLabel('새 탐색 요청').fill('책 제목을 정해줘')
    await a.getByRole('button', { name: '탐색 계획 열기' }).click()
    await expect(a.getByRole('button', { name: '모델 연결하기' })).toBeVisible()
    await a.getByRole('button', { name: '모델 연결하기' }).click()
    // Intercept the navigation before it reaches the network. Only a synthetic code is exchanged.
    await a.context().route('https://openrouter.ai/**', async (route) => {
      const auth = new URL(route.request().url())
      expect(auth.pathname).toEqual('/auth')
      expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
      const callback = new URL(auth.searchParams.get('callback_url')!)
      expect(callback.origin).toEqual(baseURL)
      callback.searchParams.set('code', 'idk-test-grant')
      callback.searchParams.set('state', auth.searchParams.get('state')!)
      await route.fulfill({ status: 302, headers: { Location: callback.href }, body: '' })
    })
    const pop = a.context().waitForEvent('page')
    await a
      .locator('.setting-card')
      .filter({ hasText: 'OpenRouter' })
      .getByRole('button', { name: '연결', exact: true })
      .click()
    const approval = await pop
    await expect(a.getByRole('button', { name: '연결 해제' })).toBeVisible()
    await approval.close()
    await a.keyboard.press('Escape')
    await expect(a.getByLabel('탐색할 내용')).toHaveValue('책 제목을 정해줘')
    await expect(a.getByRole('button', { name: '3개 후보 생성' })).toBeVisible()
    await a.keyboard.press('Escape')
    expect(await available(a)).toEqual([expect.objectContaining({ id: 'openrouter', auth: 'oauth' })])
    await a.goto('/#guest/brief')
    await a.getByRole('button', { name: '내 공간에 저장' }).click()
    await expect(a).toHaveURL(/#p\//)
    await expect(a.locator('.paper')).toHaveCount(3)
    const id = new URL(a.url()).hash.slice(3)
    await signUp(b, 'second')
    expect(await available(b)).toEqual([])
    expect((await b.request.get('/api/projects/' + id)).status()).toBe(404)
    await b.goto('/#p/' + id)
    await expect(b).toHaveURL(/#home$/)
    await expect(b.locator('.candidate')).toHaveCount(0)
    expect((await (await b.request.get('/api/projects')).json()).projects).toHaveLength(0)
    // Session replacement in another tab must not let a previous user write to the new account.
    const replacement = await a.request.post('/api/auth/login', {
      headers,
      data: { email: 'second@example.test', password: pass },
    })
    expect(replacement.ok()).toBeTruthy()
    const old = await a.request.post('/api/projects', {
      headers: { ...headers, 'x-idk-account': session.user.id },
      data: { title: 'old tab', state: {} },
    })
    expect(old.status()).toBe(401)
    await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(a).toHaveURL(/#home$/)
    await expect(a.getByText('second@example.test')).toBeVisible()
    await expect(a.locator('.candidate')).toHaveCount(0)
    expect(await available(a)).toEqual([])
  } finally {
    await context.close()
  }
})
