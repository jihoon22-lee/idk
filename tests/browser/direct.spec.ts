import { test, expect, type Page, type Locator } from '@playwright/test'
import { join } from 'node:path'
const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const modal = (p: Page) => p.getByRole('dialog')
const shot = async (p: Page, id: string) => {
  if (process.env.IDK_SCREENSHOT_DIR)
    await p.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, id + '.png') })
}
const sample = 'LOCAL_DRAFT_DO_NOT_SEND'
async function direct(p: Page) {
  await p.goto('/')
  await button(p, '직접 비교').click()
  await expect(modal(p)).toBeVisible()
}
async function write(p: Page) {
  await modal(p).getByLabel('비교할 주제').fill('첫 방문 환영 문구')
  await modal(p).getByLabel('A 이름').fill('가볍고 편안하게')
  await modal(p)
    .getByLabel('A 내용')
    .fill('## ' + sample + '\n\n아직 흐릿한 생각도 좋아요. 어디부터 같이 살펴볼까요?')
  const file = modal(p).getByLabel('시안 파일 선택')
  await file.setInputFiles({
    name: '핵심부터.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('## 첫 번째 비교\n\n보고 싶은 시안을 골라 주세요.'),
  })
  await expect(modal(p).getByLabel('B 이름')).toHaveValue('핵심부터')
}
test('direct text drafts stay inside this tab until an explicit account save', async ({ page: p }) => {
  const sent: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET' || r.url().includes(sample)) sent.push(r.url())
  })
  await direct(p)
  await expect(button(modal(p), '비교 시작')).toBeDisabled()
  await write(p)
  await button(modal(p), '후보 추가').click()
  await modal(p).getByLabel('C 내용').fill('세 번째 초안')
  await button(modal(p), 'C 삭제').click()
  await button(modal(p), '비교 시작').click()
  await expect(p.locator('.candidate')).toHaveCount(2)
  await expect(p.locator('.paper').first()).toContainText(sample)
  await button(p, '둘씩 고르기').click()
  await p.getByLabel('이번 비교 메모').fill('첫째 날에 이 말이 필요하다')
  await button(p, '2번 선택').click()
  await button(p, '선택 적용').click()
  await expect(button(p, '선택됨')).toHaveCount(1)
  await p.keyboard.press('Control+k')
  await expect(p.locator('main.home')).toBeVisible()
  await p.locator('.recent-link').filter({ hasText: '첫 방문 환영 문구' }).click()
  await expect(button(p, '선택됨')).toHaveCount(1)
  expect(sent).toEqual([])
  expect(
    await p.evaluate(
      (v) =>
        Object.values(localStorage).join('').includes(v) ||
        Object.values(sessionStorage).join('').includes(v),
      sample,
    ),
  ).toBe(false)
  await button(p, '로그인하고 저장').click()
  await modal(p).getByLabel('이메일').fill('acceptance@example.test')
  await modal(p).getByLabel('비밀번호').fill('test-only-local-passphrase')
  await modal(p).locator('form.auth .primary').click()
  await expect(p).toHaveURL(/#p\/[a-f\d-]+$/)
  await p.reload()
  await expect(button(p, '선택됨')).toHaveCount(1)
  await button(p, '둘씩 고르기').click()
  await p.locator('.pair-records summary').click()
  await expect(p.locator('.pair-records')).toContainText('첫째 날에 이 말이 필요하다')
  expect(sent.filter((v) => v.endsWith('/runs'))).toEqual([])
})
test('HTML comparison allows local interaction and keeps resources inside the preview', async ({
  page: p,
}) => {
  const requests: string[] = []
  const blocked: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET') requests.push(r.url())
  })
  p.on('response', (r) => {
    if (r.url().includes(sample)) requests.push(r.url())
  })
  p.on('requestfailed', (r) => {
    if (r.url().includes(sample)) blocked.push(r.failure()?.errorText ?? '')
  })
  await direct(p)
  await button(modal(p), 'HTML').click()
  for (const letter of ['A', 'B']) {
    await modal(p)
      .getByLabel(letter + ' 내용')
      .fill(`<button onclick="this.textContent='확인됨'">${letter}</button><img src="/art/${sample}.png">`)
  }
  await button(modal(p), '비교 시작').click()
  const f = p.locator('.candidate').first().frameLocator('iframe').frameLocator('iframe')
  await f.getByRole('button', { name: 'A' }).click()
  await expect(f.getByRole('button', { name: '확인됨' })).toBeVisible()
  await expect.poll(() => blocked).toEqual(['csp', 'csp'])
  expect(requests).toEqual([])
  await p.locator('.crumb-title').click()
  p.once('dialog', (d) => d.accept())
  await p.getByRole('menuitem', { name: '임시 비교 닫기' }).click()
  await expect(button(p, '직접 비교')).toBeVisible()
  await expect(p.locator('.recent-link .local-indicator')).toHaveCount(0)
})
test('mobile image choices accept multiple files and reject unsupported input without replacing work', async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await direct(p)
  await button(modal(p), '이미지').click()
  const input = modal(p).getByLabel('시안 파일 선택')
  const buffer = await p.locator('.direct-toolbar').first().screenshot()
  const chosen = p.waitForEvent('filechooser')
  await button(modal(p), '파일 선택').click()
  await (
    await chosen
  ).setFiles(['그림 1', '그림 2'].map((name) => ({ name: name + '.png', mimeType: 'image/png', buffer })))
  await expect(modal(p).locator('img')).toHaveCount(2)
  await input.setInputFiles({ name: 'skip.txt', mimeType: 'text/plain', buffer: Buffer.from('bad file') })
  await expect(modal(p).getByRole('alert')).toBeVisible()
  await expect(modal(p).locator('img')).toHaveCount(2)
  expect(await modal(p).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await button(modal(p), '비교 시작').click()
  await button(p, '둘씩 고르기').click()
  const frame = p.locator('.pair-card:visible').frameLocator('iframe').frameLocator('iframe')
  await frame.getByRole('button').click()
  await expect(frame.getByRole('button')).toHaveAttribute('aria-pressed', 'true')
  await button(p, '2번 보기').click()
  await expect(frame.getByRole('button')).toHaveAttribute('aria-pressed', 'false')
})
test('a draft for each mode is retained while switching tabs', async ({ page: p }) => {
  await direct(p)
  await modal(p).getByLabel('비교할 주제').fill('첫 방문 환영 문구')
  await modal(p).getByLabel('A 이름').fill('가볍고 편안하게')
  await modal(p).getByLabel('A 내용').fill('아직 흐릿한 생각도 좋아요. 어디부터 같이 살펴볼까요?')
  await modal(p).getByLabel('B 이름').fill('핵심부터')
  await modal(p)
    .getByLabel('B 내용')
    .fill('만들고 싶은 게 있다면 한 문장으로 알려 주세요. 마음에 드는 방향을 같이 찾아봐요.')
  await button(modal(p), 'HTML').click()
  await expect(modal(p).getByLabel('A 내용')).toHaveValue('')
  await button(modal(p), '글·기획').click()
  await expect(modal(p).getByLabel('B 내용')).toHaveValue(/한 문장/)
  await shot(p, 'direct')
  await p.setViewportSize({ width: 360, height: 740 })
  await shot(p, 'direct-mobile')
  const add = button(modal(p), '후보 추가')
  await add.scrollIntoViewIfNeeded()
  const footer = (await p.locator('.direct-footer').boundingBox())!,
    control = (await add.boundingBox())!
  expect(control.y + control.height).toBeLessThanOrEqual(footer.y + 1)
})

test('a missing view chunk leaves the original work accessible without a reload or a new request', async ({
  page: p,
}) => {
  let posts = 0
  p.on('request', (r) => {
    if (r.method() === 'POST') posts++
  })
  await p.route('**/assets/Graph-*.js', (r) => r.abort('failed'))
  await p.goto('/#guest/essay')
  const first = p.locator('.candidate').first()
  await button(first, '선택').click()
  await button(p, '탐색 지도').click()
  await expect(p.getByRole('alert')).toContainText('화면을 불러오지 못했습니다')
  await button(p, '화면 다시 열기').click()
  await expect(button(first, '선택됨')).toBeVisible()
  expect(posts).toBe(0)
})
test('discard can be cancelled in a document editor and the preserved version can be saved without login', async ({
  page: p,
}) => {
  await direct(p)
  await write(p)
  await button(modal(p), '비교 시작').click()
  await button(p.locator('.candidate').first(), '문서 편집').click()
  const body = modal(p).getByLabel('본문 · Markdown')
  await body.fill('수정한 글을 지킵니다.')
  p.once('dialog', async (dialog) => dialog.dismiss())
  await p.keyboard.press('Escape')
  await expect(body).toHaveValue('수정한 글을 지킵니다.')
  await button(modal(p), '새 버전으로 저장').click()
  await expect(p.locator('.paper')).toContainText('수정한 글을 지킵니다.')
  await expect(p).toHaveURL(/#guest\/local-/)
  await button(p, '탐색 지도').click()
  await expect(p.locator('.react-flow__node')).toHaveCount(3)
  await button(p, '연결만').click()
  await expect(p.locator('.react-flow__node')).toHaveCount(2)
})

test('file drops and pasted screenshots fill matching drafts without uploads or overwriting input', async ({
  page: p,
}) => {
  const sent: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET' || r.url().includes(sample)) sent.push(r.url())
  })
  await direct(p)
  const content = modal(p).getByLabel('A 내용')
  await content.fill(sample)
  async function drop(names: string[]) {
    await content.evaluate((el, names) => {
      const data = new DataTransfer()
      names.forEach((name) =>
        data.items.add(
          new File([name + ' 원고'], name, { type: name.endsWith('.html') ? 'text/html' : 'text/plain' }),
        ),
      )
      for (const type of ['dragover', 'drop']) {
        const handled = !el.dispatchEvent(
          new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
        )
        if (!handled) throw new Error('Drop was not handled')
      }
    }, names)
  }
  await drop(['다른 문안.txt', '마지막 문안.md'])
  await expect(content).toHaveValue(sample)
  await expect(modal(p).getByLabel('B 내용')).toHaveValue('다른 문안.txt 원고')
  await expect(modal(p).getByLabel('C 이름')).toHaveValue('마지막 문안')
  await drop(['조각.txt', '화면.html'])
  await expect(modal(p).getByRole('alert')).toContainText('같은 종류')
  await expect(modal(p).getByLabel('D 이름')).toHaveCount(0)
  await expect(modal(p).getByLabel('C 이름')).toHaveValue('마지막 문안')
  const image = await p.locator('.direct-toolbar').first().screenshot()
  for (let n = 1; n <= 2; n++) {
    const prevented = await modal(p).evaluate((el, bytes) => {
      const data = new DataTransfer()
      data.items.add(
        new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], 'image.png', { type: 'image/png' }),
      )
      return !el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    }, image.toString('base64'))
    expect(prevented).toBe(true)
    await expect(modal(p).locator('img')).toHaveCount(n)
  }
  await expect(modal(p).getByLabel('B 이름')).toHaveValue('시안 B')
  await button(modal(p), '글·기획').click()
  await expect(content).toHaveValue(sample)
  await drop(['프로토타입.html'])
  await expect(content).toHaveValue('프로토타입.html 원고')
  await button(modal(p), '글·기획').click()
  await expect(content).toHaveValue(sample)
  expect(sent).toEqual([])
})
