import { test, expect, type Page, type Locator } from '@playwright/test'
import { audit } from './audit.ts'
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
  await p.keyboard.press('Alt+n')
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
  await p.getByRole('menuitem', { name: '임시 비교 닫기' }).click()
  await button(p.getByRole('dialog', { name: '임시 비교 닫기' }), '임시 비교 지우기').click()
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
  await expect(p.locator('.candidate img')).toHaveCount(2)
  await expect(button(p, '와이프 비교')).toBeVisible()
  await button(p, '둘씩 고르기').click()
  const card = p.locator('.pair-card:visible')
  await expect(card.locator('img')).toHaveCount(1)
  await button(card, '확대').click()
  await expect(card).toContainText('125%')
  await button(p, '2번 보기').click()
  await expect(p.locator('.pair-card:visible img')).toHaveCount(1)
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
  await p.keyboard.press('Escape')
  await button(p.getByRole('dialog', { name: '문서 편집 닫기' }), '취소').click()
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
      names.forEach((name) => {
        data.items.add(
          new File([name + ' 원고'], name, { type: name.endsWith('.html') ? 'text/html' : 'text/plain' }),
        )
      })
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

test('a guest mixes paragraphs, keeps the pinned wording and sees both originals in the graph', async ({
  page: p,
}) => {
  const sent: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET') sent.push(r.url())
  })
  await direct(p)
  const dialog = modal(p)
  const phrase = '생각이 정리되지 않아도 괜찮아요.'
  await dialog.getByLabel('비교할 주제').fill('첫 방문 환영 메시지')
  await dialog.getByLabel('A 이름').fill('부드러운 초대')
  await dialog
    .getByLabel('A 내용')
    .fill(
      phrase + '\n\n떠오르는 것부터 한 줄 적어 보세요.\n\n오늘의 아이디어가 내일의 첫 작품이 될 수 있어요.',
    )
  await dialog.getByLabel('B 이름').fill('짧고 구체적으로')
  await dialog
    .getByLabel('B 내용')
    .fill(
      '보고 싶은 결과가 있나요?\n\n두 가지 시안을 나란히 놓고 마음에 드는 부분을 선택하세요.\n\n**첫 비교 시작하기 →**',
    )
  await button(dialog, '비교 시작').click()
  const a = p.locator('.candidate').first()
  const pinned = a.getByText(phrase, { exact: true })
  await pinned.selectText()
  await a.locator('.pin-quote').click()
  await button(a, '선택').click()
  await button(p.locator('.candidate').nth(1), '선택').click()
  await p.locator('.discovery-actions .primary').click()
  await expect(dialog.getByRole('heading', { name: '문단 조합' })).toBeVisible()
  await button(dialog, 'B 원문').click()
  await dialog.getByRole('button', { name: /^B 문단 2 추가/ }).click()
  const create = button(dialog, '새 문서 만들기')
  await expect(create).toBeDisabled()
  await button(dialog, 'A 원문').click()
  await dialog.getByRole('button', { name: /^A 문단 1 추가/ }).click()
  await button(dialog, '2번 문단 위로').click()
  await button(dialog, 'B 원문').click()
  await dialog.getByRole('button', { name: /^B 문단 3 추가/ }).click()
  await dialog.getByLabel('새 문서 제목').fill('환영합니다')
  await dialog.getByLabel('2번 문단 내용').fill('두 시안을 나란히 보고 마음에 드는 문장을 골라 보세요.')
  await expect(dialog.getByLabel('1번 문단 내용')).toHaveValue(phrase)
  expect((await dialog.locator('.mix-doc > .field').boundingBox())!.height).toBeLessThan(100)
  expect((await dialog.locator('.mix-result').boundingBox())!.height).toBeGreaterThan(350)
  await shot(p, 'mixer')
  await audit(p, 'mixer')
  await p.setViewportSize({ width: 360, height: 780 })
  await button(dialog, '미리보기').click()
  await expect(dialog.locator('.paper')).toContainText(phrase)
  await expect(dialog.locator('.paper strong')).toHaveText('첫 비교 시작하기 →')
  await shot(p, 'mixer-mobile')
  await audit(p, 'mixer-mobile')
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(dialog, '조합 3').click()
  await dialog.getByLabel('1번 문단 내용').fill('바뀐 문장')
  await create.click()
  await expect(dialog.getByRole('alert')).toContainText('고정한 문장')
  await dialog.getByLabel('1번 문단 내용').fill(phrase)
  await create.click()
  await expect(dialog).toHaveCount(0)
  await expect(p.locator('.candidate')).toHaveCount(1)
  await expect(p.locator('.paper')).toContainText('문장을 골라 보세요.')
  await expect(p.locator('.paper')).not.toContainText('내일의 첫 작품')
  await button(a, '문서 편집').click()
  await dialog.getByLabel('본문 · Markdown').fill('고정한 첫 문장을 지움')
  await button(dialog, '새 버전으로 저장').click()
  await expect(dialog.getByRole('alert')).toContainText(phrase)
  await button(dialog, '닫기').click()
  await button(p.getByRole('dialog', { name: '문서 편집 닫기' }), '저장하지 않고 닫기').click()
  await p.setViewportSize({ width: 1366, height: 900 })
  await button(p, '탐색 지도').click()
  await expect(p.locator('.react-flow__node')).toHaveCount(3)
  await expect(p.locator('.react-flow__edge')).toHaveCount(2)
  expect(sent).toEqual([])
})

test('edited guest examples survive navigation within one tab until explicitly closed', async ({
  page: p,
}) => {
  const calls: string[] = []
  p.on('request', (request) => {
    if (request.method() !== 'GET') calls.push(request.url())
  })
  await p.goto('/#guest/essay')
  const first = p.locator('.candidate').first()
  await button(first, '문서 편집').click()
  await modal(p).getByLabel('본문 · Markdown').fill(sample)
  await button(modal(p), '새 버전으로 저장').click()
  await expect(p.locator('.paper')).toContainText(sample)
  await expect(p.locator('.crumbs .local-indicator')).toHaveText('임시')
  await button(p, '로그인하고 저장').click()
  await expect(modal(p)).toBeVisible()
  await p.evaluate(() => {
    location.hash = 'home'
  })
  const item = p.locator('.recent-link').filter({ has: p.locator('.local-indicator') })
  await expect(item).toHaveCount(1)
  await item.click()
  await expect(p.locator('.paper')).toContainText(sample)
  await p.locator('.crumb-title').click()
  await p.getByRole('menuitem', { name: '임시 비교 닫기' }).click()
  await button(p.getByRole('dialog', { name: '임시 비교 닫기' }), '임시 비교 지우기').click()
  await expect(p.locator('main.home')).toBeVisible()
  await expect(item).toHaveCount(0)
  await p.evaluate(() => {
    location.hash = 'guest/essay'
  })
  await expect(p.locator('.candidate')).toHaveCount(3)
  await expect(first).not.toContainText(sample)
  expect(calls).toEqual([])
})

test('a delayed login cannot save a different example than the explicitly approved snapshot', async ({
  page: p,
}) => {
  const posts: string[] = []
  p.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/projects')) posts.push(r.url())
  })
  const delay = Promise.withResolvers<void>()
  const seen = Promise.withResolvers<void>()
  await p.route('**/api/options', async (r) => {
    seen.resolve()
    await delay.promise
    await r.continue()
  })
  await p.goto('/#guest/essay')
  await button(p, '로그인하고 저장').click()
  await modal(p).getByLabel('이메일').fill('acceptance@example.test')
  await modal(p).getByLabel('비밀번호').fill('test-only-local-passphrase')
  await modal(p).locator('form.auth .primary').click()
  const loaded = p.waitForResponse('**/api/options')
  try {
    await seen.promise
    await p.evaluate(() => {
      location.hash = 'guest/trip'
    })
    await expect(p.locator('.crumb-title')).toContainText('알프스')
  } finally {
    delay.resolve()
  }
  await (await loaded).finished()
  await button(p, '실행 설정').click()
  await expect(modal(p).locator('.provider').first()).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(button(p, '내 공간에 저장')).toBeVisible()
  await expect(p).toHaveURL(/#guest\/trip$/)
  expect(posts).toEqual([])
})
