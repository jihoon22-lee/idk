import { login } from './identity.ts'
import { test, expect, type Page, type Locator } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { readFile, stat, mkdtemp, readdir, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Job, Project } from '../../packages/contracts/src/index.ts'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const item = (p: Page, name: string) => p.getByRole('menuitem', { name, exact: true })
const dialog = (p: Page) => p.getByRole('dialog')
const candidate = (p: Page, n = 0) => p.locator('.candidate').nth(n)
const preview = (p: Page, n = 0) => candidate(p, n).frameLocator('iframe').frameLocator('iframe')
const evidence = process.env.IDK_SCREENSHOT_DIR
const idFrom = (p: Page) => new URL(p.url()).hash.slice(3)
const apiHeaders = { 'x-idk-request': '1' }
const waitProject = async (p: Page) => {
  await expect(p).toHaveURL(/#p\/[a-f\d-]+$/)
  await expect(p.getByText('저장됨', { exact: true })).toBeVisible()
}
async function getProject(p: Page): Promise<Project> {
  const res = await p.request.get('/api/projects/' + idFrom(p), { headers: apiHeaders })
  expect(res.ok()).toBeTruthy()
  return await res.json()
}
async function jobs(p: Page): Promise<Job[]> {
  const res = await p.request.get('/api/projects/' + idFrom(p) + '/runs', { headers: apiHeaders })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).runs
}
async function shot(p: Page, name: string) {
  if (!evidence) return
  await p.evaluate(() => document.fonts.ready)
  await p.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
}
// A workspace also owns a hidden file input while the hash change is being handled.
// Wait for the destination composer and check the actual upload, not just the local chip.
async function uploadHome(p: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  const home = p.locator('main.home .prompt-max')
  await expect(home.getByLabel('새 탐색 요청')).toBeVisible()
  const accepted = p.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/uploads',
  )
  await home.getByLabel('파일 선택', { exact: true }).setInputFiles(file)
  expect((await accepted).status()).toBe(201)
  await expect(home.locator('.attachment-strip')).toContainText(file.name)
}
async function prompt(p: Page, goal: string) {
  await p.getByLabel('새 탐색 요청').fill(goal)
  await button(p, '탐색 계획 열기').click()
  await expect(dialog(p)).toBeVisible()
}
async function start(p: Page, n = 3) {
  const plan = dialog(p)
  if (n !== 3) await plan.getByRole('combobox', { name: '후보 수', exact: true }).selectOption(String(n))
  await button(plan, n + '개 후보 생성').click()
  await expect(plan).toBeHidden()
  await waitProject(p)
}
async function noOverflow(p: Page) {
  expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
}
const errors = new WeakMap<Page, string[]>()
test.beforeEach(async ({ page }) => {
  const list: string[] = []
  errors.set(page, list)
  page.on('pageerror', (e) => list.push(e.message))
})
test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([])
})

test('guest can explore real examples without a paid account or model request', async ({ page: p }) => {
  let dispatched = 0
  p.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/runs')) dispatched++
  })
  await p.goto('/')
  await expect(p.locator('.example-card')).toHaveCount(3)
  await noOverflow(p)
  await shot(p, 'home-desktop')
  await prompt(p, '나만의 여행을 위한 화면')
  await expect(dialog(p).getByRole('combobox', { name: '결과물', exact: true })).toHaveValue('prototype')
  await expect(dialog(p).locator('.direction')).toHaveCount(3)
  await expect(button(p, '로그인하고 계속')).toBeVisible()
  await p.keyboard.press('Escape')
  await p.locator('.example-card').first().click()
  await expect(p.locator('.candidate')).toHaveCount(3)
  const sample = preview(p)
  await expect(sample.locator('h1')).toHaveText('Grindelwald')
  await expect(preview(p, 1).locator('h1')).toHaveText('Grindelwald')
  await expect(preview(p, 2).locator('h1')).toHaveText('Grindelwald')
  await shot(p, 'candidates-desktop')
  await sample.locator('#next').click()
  await expect(sample.locator('#name')).toHaveText('Interlaken')
  await expect(preview(p, 1).locator('#name')).toHaveText('Grindelwald')
  await sample.locator('[data-add]').first().click()
  await expect(sample.locator('#saveCount')).toHaveText('1곳 저장')
  await button(candidate(p), '화면 요소 고정').click()
  await sample.locator('h1').click()
  await expect(p.locator('.studio-tools button[aria-label="의견과 고정"] b')).toHaveText('1')
  await button(candidate(p), '선택').click()
  await button(candidate(p, 1), '선택').click()
  await button(candidate(p, 2), '이 방향 제외').click()
  await expect(button(p, '제외 취소')).toBeVisible()
  await p.locator('.discovery-actions button.primary').click()
  await expect(dialog(p).getByRole('heading', { name: '조합' })).toBeVisible()
  await p.keyboard.press('Escape')
  await button(p, '탐색 지도').click()
  await expect(p.locator('.react-flow__node')).toHaveCount(3)
  await expect(p.locator('.react-flow__node.dropped')).toHaveCount(1)
  await button(p, '비교').click()
  await button(candidate(p), '내보내기').click()
  const downloading = p.waitForEvent('download')
  await item(p, '소스·명세 ZIP').click()
  const download = await downloading
  expect(download.suggestedFilename()).toMatch(/\.zip$/)
  expect((await stat(await download.path())).size).toBeGreaterThan(1000)
  expect(dispatched).toBe(0)
})

test('mobile candidates snap one by one, preserve selection and expose notes and preview states', async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto('/')
  await expect(p.locator('.example-card').first()).toBeVisible()
  await noOverflow(p)
  await shot(p, 'home-mobile')
  await p.locator('.example-card').first().click()
  await expect(preview(p).locator('#name')).toHaveText('Grindelwald')
  await noOverflow(p)
  await shot(p, 'candidates-mobile')
  await button(candidate(p), '선택').click()
  await button(p, 'B 후보로 이동').click()
  await expect(candidate(p, 1)).toBeInViewport({ ratio: 0.85 })
  await button(candidate(p, 1), '선택').click()
  await expect(p.locator('.discovery-actions .primary')).toContainText('조합')
  await button(p, '의견과 고정').click()
  await expect(p.locator('.note-group').first()).toContainText('나의 하루 일정')
  await button(p, '패널 접기').click()
  await candidate(p, 1).getByLabel('미리보기 상태').selectOption('error')
  await expect(preview(p, 1).locator('#alt')).toHaveText(/오류|다시|실패|못했/)
  await noOverflow(p)
})

test('screenshot to parallel proposals, pin a real element, mix, confirm, reload, branch, reset', async ({
  page: p,
}) => {
  await login(p)
  const image = await p.screenshot()
  await uploadHome(p, { name: 'idk-home.png', mimeType: 'image/png', buffer: image })
  await prompt(p, 'CHECK_SCREENSHOT idk 첫 화면을 더 명확하게 바꿔 줘.')
  await start(p)
  await expect(p.locator('.candidate iframe')).toHaveCount(3)
  await preview(p).getByRole('button', { name: '눌러보기' }).click()
  await expect(preview(p).getByRole('button')).toHaveText('123')
  const original = await preview(p).locator('h1').innerText()
  await button(candidate(p), '화면 요소 고정').click()
  await preview(p).locator('h1').click()
  await expect(p.locator('.studio-tools button[aria-label="의견과 고정"] b')).toHaveText('1')
  await button(candidate(p), '선택').click()
  await button(candidate(p, 1), '선택').click()
  await button(candidate(p, 2), '이 방향 제외').click()
  await p.locator('.discovery-actions button.primary').click()
  await expect(dialog(p).getByRole('heading', { name: '화면 섹션 조합' })).toBeVisible()
  await button(dialog(p), 'AI 조합 검토').click()
  await dialog(p).getByLabel('탐색할 내용').fill('첫 화면의 장점을 하나로 조합')
  await start(p, 1)
  await expect(p.locator('.candidate')).toHaveCount(1)
  await expect(preview(p).locator('h1')).toHaveText(original)
  await button(candidate(p), '후보 작업').click()
  await item(p, '이 결과로 확정').click()
  await dialog(p)
    .getByLabel(/선택한 이유/)
    .fill('핵심을 빠르게 파악할 수 있어요.')
  await button(p, '확정하기').click()
  await expect(p.getByLabel('확정함')).toHaveCount(1)
  await waitProject(p)
  await p.reload()
  await expect(preview(p).locator('h1')).toHaveText(original)
  const { state } = await getProject(p)
  expect(state.pins).toHaveLength(1)
  expect(state.rounds).toHaveLength(2)
  expect(state.excluded).toHaveLength(1)
  expect(state.decisions[0]).toContain('핵심을 빠르게')
  expect(state.rounds[1].parents).toHaveLength(2)
  const runs = await jobs(p)
  expect(runs).toHaveLength(4)
  expect(runs.filter((r) => r.status === 'succeeded')).toHaveLength(4)
  expect(
    runs.filter((r) => r.payload.action === 'new').every((r) => (r.payload.uploads as string[]).length === 1),
  ).toBeTruthy()
  await button(candidate(p), '후보 작업').click()
  await item(p, '여기에서 분기').click()
  await dialog(p).getByLabel('탐색할 내용').fill('간결한 목록으로 바꾸기')
  await start(p, 1)
  await expect(preview(p).locator('h1')).toHaveText(original)
  await button(p, '다시 탐색하는 방법').click()
  await p.getByRole('menuitem', { name: /처음부터 다시/ }).click()
  await dialog(p).getByLabel('탐색할 내용').fill('NEW_IDEA')
  await start(p, 1)
  await expect(p.locator('.paper')).toHaveCount(1)
  const next = await getProject(p)
  expect(next.state.rounds).toHaveLength(4)
  expect(next.state.pins).toHaveLength(0)
  const fresh = (await jobs(p)).find((r) => r.payload.action === 'reset')!
  expect(fresh.payload.parents).toEqual([])
  expect(fresh.payload.decisions).toEqual([])
  expect(fresh.payload.excluded).toEqual([])
  expect(JSON.stringify(fresh.payload)).not.toContain('CHECK_SCREENSHOT')
  await button(p, '탐색 지도').click()
  await expect(p.locator('.react-flow__node')).toHaveCount(6)
  await expect(p.locator('.react-flow__edge')).toHaveCount(3)
  await shot(p, 'lineage')
  await p.getByLabel('지도 필터').selectOption('picked')
  await button(p, '연결만').click()
  await expect(p.locator('.react-flow__node')).toHaveCount(4)
  await expect(p.locator('.react-flow__edge')).toHaveCount(3)
  await expect(p.locator('.graph-status')).toContainText('2차 A')
  await shot(p, 'lineage-focus')
  await p.getByLabel('지도 필터').selectOption('all')
  const query = p.getByLabel('지도에서 결과 찾기')
  await query.fill('NEW_IDEA')
  await expect(p.locator('.react-flow__node')).toHaveCount(1)
  await expect(p.locator('.react-flow__edge')).toHaveCount(0)
  await query.fill('일치 결과 없음')
  await expect(button(p, '후보 열기')).toBeDisabled()
  await p.setViewportSize({ width: 360, height: 740 })
  expect(await p.locator('.graph-bar').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await query.fill('간결한 목록')
  await query.press('Enter')
  await expect(p.locator('.candidate')).toHaveCount(1)
  await expect(p.locator('.round-number')).toContainText('3차')
})

test('one rejected request does not discard siblings, only the failed candidate is retried', async ({
  page: p,
}) => {
  await login(p)
  await prompt(p, 'FAIL_ONCE 새 화면을 설계해 줘')
  await start(p)
  await expect(p.locator('.candidate iframe')).toHaveCount(2)
  await button(p, '이 후보만 다시').click()
  await button(p, '다시 생성').click()
  await expect(p.locator('.candidate iframe')).toHaveCount(3)
  const all = await jobs(p)
  expect(all).toHaveLength(4)
  expect(all.filter((r) => r.status === 'failed')).toHaveLength(1)
  expect(all.filter((r) => r.status === 'succeeded')).toHaveLength(3)
  await p
    .locator('.run-head')
    .getByRole('button', { name: /실행 기록/ })
    .click()
  const panel = p.locator('.run-list')
  await button(panel, '확인 필요').click()
  await expect(panel.locator('details')).toHaveCount(1)
  await panel.getByLabel('실행 기록 검색').fill('없는 결과')
  await expect(panel.locator('details')).toHaveCount(0)
  await panel.getByLabel('실행 기록 검색').clear()
  await button(panel, '이번 탐색').click()
  await expect(panel.locator('details')).toHaveCount(4)
  await panel.locator('details').first().locator('summary').click()
  await shot(p, 'activity')
  await button(panel, '연결된 후보 열기').click()
  await expect(panel).toHaveCount(0)
  await expect(p.locator('.candidate')).toHaveCount(1)
})

test('a refresh watches the same in-flight request and cancellation does not synthesize a result', async ({
  page: p,
}) => {
  await login(p)
  await prompt(p, 'WAIT_ME 검토할 글을 작성하고 싶어요')
  await start(p, 1)
  await expect(button(p, '이 후보 중단')).toBeVisible()
  const [before] = await jobs(p)
  await p.reload()
  await button(p, '이 후보 중단').click()
  await expect(p.locator('.candidate .pill')).toHaveText('취소됨')
  const after = await jobs(p)
  expect(after.map((r) => r.id)).toEqual([before.id])
  expect(after[0].result?.artifact).toBeUndefined()
  await expect(p.locator('.document')).toHaveCount(0)
})

test('personal writing, research and weighted decisions work independently of code', async ({ page: p }) => {
  await login(p)
  await prompt(p, '산책을 처음 하는 사람을 위한 글')
  await start(p, 1)
  await expect(p.locator('.paper h1')).toBeVisible()
  await button(candidate(p), '문서 편집').click()
  await dialog(p).getByLabel('본문 · Markdown').fill('## 오늘의 기록\n\n다시 찾아오고 싶은 산책길입니다.')
  await button(dialog(p), '새 버전으로 저장').click()
  await expect(p.locator('.paper')).toContainText('산책길입니다.')
  await waitProject(p)
  await p.reload()
  await expect(p.locator('.paper')).toContainText('산책길입니다.')
  expect((await getProject(p)).state.rounds).toHaveLength(2)
  await button(p, '작업 공간').click()
  await uploadHome(p, {
    name: 'research.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('원자료 · 2026년 기준 2회 실험.'),
  })
  await prompt(p, '첨부된 원자료를 조사해 줘.')
  await start(p, 1)
  await expect(p.locator('.paper')).toContainText('반복 테스트')
  await button(p, '확인이 필요한 내용').click()
  await expect(p.locator('.toast')).toContainText('웹 근거 없음')
  await button(p, '작업 공간').click()
  await prompt(p, '두 작업실의 장단점을 비교하고 싶어')
  await start(p, 1)
  const chart = p.locator('.bar-list')
  await expect(chart).toBeVisible()
  const before = await chart.innerText()
  await p.locator('input[type=range]').first().fill('5')
  await expect(chart).not.toHaveText(before)
  await button(p, '현재 가중치로 저장').click()
  await waitProject(p)
  await p.reload()
  await expect(p.locator('input[type=range]').first()).toHaveValue('5')
  await button(p, '표 편집').click()
  await p.getByLabel('기준 1', { exact: true }).fill('가까운 곳')
  await button(p, '새 버전으로 저장').click()
  await expect(p.locator('.paper')).toContainText('가까운 곳')
  await waitProject(p)
  await noOverflow(p)
})

test('a local source is read only with consent, sandboxed changes are checked and applied selectively', async ({
  page: p,
}) => {
  test.setTimeout(160000)
  await login(p)
  const { root } = (await (await p.request.get('/api/test/scope', { headers: apiHeaders })).json()) as {
    root: string
  }
  await button(p, '프로젝트 가져오기').click()
  await dialog(p).getByLabel('프로젝트 이름').fill('테스트용 사본')
  await button(dialog(p), '프로젝트 만들기').click()
  await waitProject(p)
  await p.locator('.run-head').getByRole('button', { name: '소스 연결' }).click()
  await button(dialog(p), '로컬 폴더').click()
  await dialog(p).getByLabel('등록된 프로젝트 경로').fill(root)
  await button(dialog(p), '파일 확인').click()
  await dialog(p).getByLabel('index.html').check()
  await button(dialog(p), '1개 선택하고 연결').click()
  await p.getByLabel('의견과 다음 요청').fill('idk 웹 화면을 새로 바꿔 줘.')
  await button(p, '탐색 계획 열기').click()
  const toggle = dialog(p).getByRole('switch', { name: /선택한 소스 1개/ })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await start(p, 1)
  await expect(preview(p).locator('h1')).toHaveText(/^탐색/)
  const generated = (await jobs(p)).find((r) => r.payload.kind === 'generate')!
  expect(generated.payload.sourceConsent).toBe(true)
  expect(generated.result?.sourceDigest).toBeTruthy()
  await button(p, '개발').click()
  await expect(p.getByRole('region', { name: '후보 개발' })).toBeVisible()
  await expect(p.locator('.monaco-editor').first()).toBeVisible({ timeout: 45000 })
  const accepted: string[] = []
  await p.route('**/api/projects/*/runs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const body = route.request().postDataJSON().payload
    if (!['build', 'apply'].includes(body.kind)) return route.continue()
    expect(body.binding.candidateId).toBeTruthy()
    const received = await route.fetch()
    expect(received.ok()).toBe(true)
    accepted.push(body.kind)
    const confirmed = (await getProject(p)).state.rounds.at(-1)!.candidates[0]
    expect(body.kind === 'build' ? confirmed.buildTicket : confirmed.appliedTicket).toBe(body.ticket)
    await route.abort('failed')
  })
  await button(p, '빌드 · 테스트').click()
  await button(p, '실행하기').click()
  await expect(p.locator('.bld-passed').filter({ hasText: '1440×900' })).toHaveCount(1, { timeout: 80000 })
  await expect(p.locator('.bld-passed').filter({ hasText: '390×844' })).toHaveCount(1)
  await expect(p.locator('.bld-failed,.bld-unknown')).toHaveCount(0)
  const original = join(root, 'index.html')
  expect(await readFile(original, 'utf8')).toContain('준비')
  await button(p, '변경 사항').click()
  await expect(p.getByRole('region', { name: '코드 변경 내역' })).toContainText('준비')
  await shot(p, 'implementation-diff')
  await button(p, '원본에 반영').click()
  await dialog(p)
    .getByLabel(/index\.html/)
    .check()
  const apply = button(dialog(p), '1개 원본에 반영')
  await expect(apply).toBeDisabled()
  await dialog(p)
    .getByLabel(/직접 수정하거나 삭제/)
    .check()
  await apply.click()
  await expect(p.getByText('원본에 반영한 파일 1개')).toBeVisible()
  expect(await readFile(original, 'utf8')).toContain('눌러보기')
  expect(accepted).toEqual(['build', 'apply'])
  await p.reload()
  await waitProject(p)
  expect((await jobs(p)).map((r) => r.payload.kind)).toEqual(['apply', 'build', 'generate', 'inspect'])
})

test('one unregistered request can be resumed after reload without repeating acknowledged work', async ({
  page: p,
}) => {
  await login(p)
  const sent: string[] = []
  await p.route('**/api/projects/*/runs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const body = route.request().postDataJSON()
    sent.push(body.payload.ticket)
    if (sent.length === 1) await route.abort()
    else if (sent.length === 2) {
      // Simulate a dropped response, after the server accepted the work.
      const answer = await route.fetch()
      expect(answer.ok()).toBeTruthy()
      await route.abort()
    } else await route.continue()
  })
  await prompt(p, '두 가지 이상의 추천 문구를 작성해 줘')
  await start(p)
  await expect(p.locator('.paper')).toHaveCount(2)
  await expect(button(p, '확인하고 이어서 실행')).toHaveCount(1)
  await waitProject(p)
  expect(await jobs(p)).toHaveLength(2)
  await p.reload()
  await button(p, '확인하고 이어서 실행').click()
  await expect(p.locator('.paper')).toHaveCount(3)
  await waitProject(p)
  expect(sent).toHaveLength(4)
  expect(sent[0]).toBe(sent[3])
  expect(new Set(sent).size).toBe(3)
  expect(await jobs(p)).toHaveLength(3)
  expect((await getProject(p)).state.unconfirmed).toEqual([])
})
test('screen editing creates a separate version and honors pinned subtrees', async ({ page: p }) => {
  await p.goto('/')
  await p.locator('.example-card').first().click()
  await expect(preview(p).locator('#name')).toHaveText('Grindelwald')
  await button(candidate(p), '화면 일부 수정').click()
  await preview(p).locator('#name').click()
  await dialog(p).getByLabel('표시할 문구').fill('가장 멋진 여행')
  await button(dialog(p), '새 버전으로 저장').click()
  await expect(preview(p).locator('#name')).toHaveText('가장 멋진 여행')
  await button(candidate(p), '화면 요소 고정').click()
  await preview(p).locator('#name').click()
  await expect(p.locator('.studio-tools button[aria-label="의견과 고정"] b')).toHaveText('1')
  await button(candidate(p), '화면 일부 수정').click()
  await preview(p).locator('#topic').click()
  await expect(dialog(p)).toContainText('먼저 고정을 해제하세요.')
  await p.keyboard.press('Escape')
  await button(p, '탐색 이력').click()
  await p.locator('.history button').filter({ hasText: '1 ·' }).click()
  await expect(preview(p).locator('#name')).toHaveText('Grindelwald')
})
test('account and project settings do not spill across contexts', async ({ page: p }) => {
  await login(p)
  await prompt(p, '독립적인 프로젝트 아이디어')
  await start(p, 1)
  await expect(p.locator('.paper')).toHaveCount(1)
  const projectId = idFrom(p)
  const current = await getProject(p)
  expect(current.state.settings.count).toBe(1)
  await button(p, '실행 설정').click()
  await button(dialog(p), '실행').click()
  await dialog(p).getByLabel('실행당 최대 시간(초)').fill('61')
  await button(p, '설정 저장').click()
  await waitProject(p)
  expect((await getProject(p)).state.settings.timeoutSec).toEqual(61)
  await button(p, '작업 공간').click()
  await prompt(p, '새로운 아이디어')
  await button(dialog(p), '모델 및 예산 설정').click()
  await expect(dialog(p).getByLabel('실행당 최대 시간(초)')).toHaveValue('240')
  const other = await p.request.get('/api/projects/' + projectId, {
    headers: { ...apiHeaders, 'x-idk-account': '00000000-0000-4000-8000-000000000000' },
  })
  expect(other.status()).toBe(401)
})

test('a discussion keeps the comparison intact and can become a separate document', async ({ page: p }) => {
  await login(p)
  await prompt(p, '어떤 제품을 기획할까요?')
  await start(p)
  await expect(p.locator('.candidate .paper h1')).toHaveCount(3)
  await button(candidate(p), '선택').click()
  await button(p, '의견과 고정').click()
  await button(p, '대화').click()
  await p.getByLabel('의견과 다음 요청').fill('두 번째 제안과 어떤 차이가 있나요?')
  await button(p, '탐색 계획 열기').click()
  await button(dialog(p), '질문 보내기').click()
  await expect(p.locator('.exchange .answer')).toContainText('반복 테스트')
  await expect(p.locator('.candidate')).toHaveCount(3)
  await p.getByLabel('의견과 다음 요청').fill('진행하기 전에 더 확인할 점은요?')
  await button(p, '탐색 계획 열기').click()
  await button(dialog(p), '질문 보내기').click()
  await expect(p.locator('.exchange .answer')).toHaveCount(2)
  await waitProject(p)
  expect((await getProject(p)).state.rounds).toHaveLength(1)
  expect((await jobs(p))[0].payload.conversation).toEqual([
    expect.objectContaining({ question: '두 번째 제안과 어떤 차이가 있나요?' }),
  ])
  await p.getByRole('button', { name: '문서로 열기' }).last().click()
  await expect(p.locator('.candidate')).toHaveCount(1)
  await expect(p.locator('.candidate .paper')).toContainText('반복 테스트')
  await waitProject(p)
  expect((await getProject(p)).state.rounds).toHaveLength(2)
  expect(await jobs(p)).toHaveLength(5)
})
test('two versions can be compared, rated and added to personal preferences explicitly', async ({
  page: p,
}) => {
  await login(p)
  await prompt(p, '두 가지 방식으로 소개 글을 작성해 줘.')
  await start(p, 2)
  await expect(p.locator('.candidate .paper h1')).toHaveCount(2)
  await button(candidate(p), '후보 작업').click()
  await item(p, '버전 비교').click()
  await expect(p.locator('.version-artifact')).toHaveCount(2)
  await button(dialog(p), '차이').click()
  await expect(dialog(p).getByRole('region', { name: '코드 변경 내역' })).toContainText('대안')
  await button(dialog(p), '비교 순서 바꾸기').click()
  await p.keyboard.press('Escape')
  await button(candidate(p), '후보 작업').click()
  await item(p, '이 결과로 확정').click()
  await button(dialog(p), '확정하기').click()
  await button(candidate(p), '후기 남기기').click()
  await dialog(p).getByRole('switch').first().click()
  await dialog(p).getByLabel('다시 열었을 때 기억할 점').fill('간결한 구성이 적합합니다.')
  await button(dialog(p), '평가 저장').click()
  await waitProject(p)
  expect((await getProject(p)).state.evaluations?.[0].useful).toBeTruthy()
  await button(p, '의견과 고정').click()
  await p.locator('.note').getByRole('button', { name: '개인 선호로 저장' }).first().click()
  await dialog(p).getByLabel('다음에도 적용할 내용').fill('읽기 쉬운 분량')
  await button(dialog(p), '내 선호에 저장').click()
  await expect(dialog(p)).toBeHidden()
  await button(p, '개인 선호 관리').click()
  await expect(dialog(p)).toContainText('읽기 쉬운 분량')
  await button(dialog(p), '선호 삭제').click()
  await expect(dialog(p)).not.toContainText('읽기 쉬운 분량')
})

test('AI can suggest a plan with a single call, then waits for review of each direction', async ({
  page: p,
}) => {
  await login(p)
  await prompt(p, '신청 안내를 어떻게 시작할지 모르겠어요.')
  await dialog(p)
    .getByRole('switch', { name: /AI에게 방향만/ })
    .click()
  await button(p, '탐색 방향 추천받기').click()
  await expect(button(p, '제안 검토하기')).toBeVisible()
  await waitProject(p)
  let list = await jobs(p)
  expect(list).toHaveLength(1)
  expect(list[0].payload.action).toBe('propose')
  await button(p, '제안 검토하기').click()
  await expect(dialog(p).getByRole('combobox', { name: '결과물' })).toHaveValue('document')
  await expect(dialog(p).getByLabel('A 탐색 방향')).toHaveValue('담백한 버전')
  await dialog(p).getByLabel('B 탐색 방향').fill('결론부터 이야기하는 글')
  await button(p, '2개 후보 생성').click()
  await expect(p.locator('.candidate .paper')).toHaveCount(2)
  list = await jobs(p)
  expect(list).toHaveLength(3)
  expect(list.map((v) => v.payload.angle)).toContain('결론부터 이야기하는 글')
})
test('the same guest example can be opened by link and saved on sign in', async ({ page: p }) => {
  await p.goto('/#guest/essay')
  await expect(p.locator('.candidate')).toHaveCount(3)
  await button(candidate(p), '선택').click()
  await button(p, '로그인하고 저장').click()
  await dialog(p).getByLabel('이메일').fill('acceptance@example.test')
  await dialog(p).getByLabel('비밀번호').fill('test-only-local-passphrase')
  await dialog(p).locator('.auth .primary').click()
  await waitProject(p)
  expect((await getProject(p)).state.selection).toHaveLength(1)
  expect(await jobs(p)).toHaveLength(0)
})

test('a live preview follows local edits without running a model or a build', async ({ page: p }) => {
  await p.goto('/#guest/trip')
  await expect(preview(p).locator('#name')).toHaveText('Grindelwald')
  await button(p, '개발').click()
  await button(p, '실시간 미리보기').click()
  const view = p.getByRole('region', { name: '편집 중인 화면' }).frameLocator('iframe').frameLocator('iframe')
  await expect(view.locator('#name')).toHaveText('Grindelwald')
  await button(p, '텍스트 보기').click()
  await p
    .getByLabel('index.html 텍스트 편집기')
    .fill('<!doctype html><html lang="ko"><body><h1>저장 전 내용</h1></body></html>')
  await expect(view.locator('h1')).toHaveText('저장 전 내용')
  await expect(button(p, '새 버전 저장')).toBeVisible()
  await expect(p.locator('.bld-steps')).toHaveCount(0)
  await p.setViewportSize({ width: 390, height: 844 })
  await expect(view.locator('h1')).toHaveText('저장 전 내용')
  await noOverflow(p)
  await button(p, '새 버전 저장').click()
  await expect(button(p, '빌드 · 테스트')).toBeVisible()
  await expect(dialog(p)).toHaveCount(0)
  await button(p, '비교').click()
  await expect(preview(p).locator('h1')).toHaveText('저장 전 내용')
  await expect(p.locator('.candidate')).toHaveCount(1)
  await button(p, '탐색 지도').click()
  await expect(p.locator('.react-flow__node')).toHaveCount(4)
})

test('publishing requires the matching runner terminal before Git or a standalone page is created', async ({
  page: p,
}) => {
  test.setTimeout(220_000)
  await login(p)
  const origin = new URL(p.url()).origin
  const headers = { ...apiHeaders, origin }
  const pair = await p.request.post('/api/runner/pair', { headers })
  expect(pair.ok()).toBeTruthy()
  const { token } = await pair.json()
  const dir = await mkdtemp(join(tmpdir(), 'idk-test-publication-'))
  const git = join(dir, 'disposable.git'),
    site = join(dir, 'site')
  const gitEnv = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  }
  await mkdir(site)
  execFileSync('git', ['init', '--quiet', '--bare', '--template=', '--initial-branch=main', git], {
    env: gitEnv,
  })
  const child = spawn('script', ['-qec', 'node --import tsx apps/runner/src/main.ts', '/dev/null'], {
    env: {
      ...gitEnv,
      IDK_CHROMIUM_PATH: process.env.IDK_CHROMIUM_PATH,
      IDK_SERVER: origin,
      IDK_RUNNER_TOKEN: token,
      IDK_EXECUTION_DIR: join(dir, 'storage'),
      IDK_RUNNER_ALLOW: 'build,publish',
      IDK_PUBLISH_GIT: git,
      IDK_PUBLISH_SITE_DIR: site,
      IDK_PUBLISH_SITE_URL: 'https://site.example.test/fixture',
    },
  })
  const exited = once(child, 'exit')
  let terminal = ''
  child.stdout.on('data', (buf) => {
    terminal += buf.toString()
  })
  child.stderr.resume()
  try {
    await expect
      .poll(async () => (await (await p.request.get('/api/options', { headers })).json()).runner.connected, {
        timeout: 55000,
      })
      .toBe(true)
    await p.reload()
    await prompt(p, '새로운 선택 화면을 만들어 줘.')
    await start(p, 1)
    await expect(preview(p).locator('h1')).toHaveText(/^탐색/)
    await button(p, '개발').click()
    await button(p, '빌드 · 테스트').click()
    await dialog(p).getByLabel('실행기 선택').selectOption('runner')
    await button(p, '실행하기').click()
    await expect(p.locator('.bld-passed').filter({ hasText: '390×844' })).toHaveCount(1, { timeout: 95000 })
    const run = (await jobs(p)).find((j) => j.payload.kind === 'build')!
    const output = run.result!.build!
    expect(output.publication?.git?.paths).toEqual(['index.html'])
    const phrase = 'publish ' + output.buildId.slice(0, 8)
    async function ask(title: string) {
      terminal = ''
      await button(p, title).click()
      const send = button(dialog(p), '개인 실행기에 게시 요청')
      await expect(send).toBeDisabled()
      await dialog(p).getByRole('checkbox').check()
      if (title === 'Git 브랜치 게시') await shot(p, 'publication')
      await send.click()
      await expect(dialog(p).getByRole('status')).toContainText('개인 실행기에서')
      await expect.poll(() => terminal.includes(phrase)).toBe(true)
    }
    await ask('Git 브랜치 게시')
    const list = () =>
      execFileSync('git', ['-C', git, 'for-each-ref', '--format=%(refname)'], { env: gitEnv })
        .toString()
        .trim()
    expect(list()).toBe('')
    child.stdin.write(phrase + '\n')
    await expect(dialog(p)).toContainText('원격 커밋 확인')
    expect(list()).toBe('refs/heads/idk/' + output.buildId)
    await p.keyboard.press('Escape')
    await p.setViewportSize({ width: 390, height: 844 })
    await ask('정적 화면 공개')
    await noOverflow(p)
    expect(await readdir(site)).toEqual([])
    child.stdin.write('yes\n')
    await expect(dialog(p).getByRole('status')).toContainText('거절')
    expect(await readdir(site)).toEqual([])
    await p.keyboard.press('Escape')
    await ask('정적 화면 공개')
    child.stdin.write(phrase + '\n')
    await expect(dialog(p)).toContainText('내용을 확인했습니다')
    const [file] = await readdir(site)
    const url = 'https://site.example.test/fixture/' + file
    const pageLink = dialog(p).getByRole('link', { name: '게시 화면 열기' })
    await expect(pageLink).toHaveAttribute('href', url)
    await p
      .context()
      .route(url, (route) =>
        route.fulfill({ contentType: 'text/html; charset=utf-8', path: join(site, file) }),
      )
    const opened = p.waitForEvent('popup')
    await pageLink.click()
    const published = await opened
    const frame = published.frameLocator('iframe')
    await expect(frame.locator('h1')).toHaveText(/^탐색/)
    await frame.locator('button').click()
    await expect(frame.locator('button')).toHaveText('123')
    await published.close()
    const publishedJobs = (await jobs(p)).filter((j) => j.payload.kind === 'publish')
    expect(publishedJobs.filter((j) => j.status === 'succeeded')).toHaveLength(2)
    expect(publishedJobs.filter((j) => j.status === 'failed')).toHaveLength(1)
    expect(JSON.stringify(publishedJobs)).not.toContain(dir)
  } finally {
    await p.request.delete('/api/runner/pair', { headers }).catch(() => {})
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await exited
    await rm(dir, { recursive: true, force: true })
  }
})

test('portable project files restore model results, comparison notes and edited versions with no calls', async ({
  page: p,
}) => {
  await login(p)
  await prompt(p, '산책을 처음 하는 사람을 위한 글')
  await start(p, 2)
  await expect(p.locator('.candidate .paper')).toHaveCount(2)
  await button(p, '둘씩 고르기').click()
  await p.getByLabel('이번 비교 메모').fill('이 순서로 기억하기')
  await button(p, '1번 선택').click()
  await button(p, '선택 적용').click()
  await button(candidate(p), '문서 편집').click()
  await dialog(p).getByLabel('본문 · Markdown').fill('## 골목길\n\n산책을 시작합니다.')
  await button(dialog(p), '새 버전으로 저장').click()
  await expect(p.locator('.paper')).toContainText('산책을 시작합니다.')
  await waitProject(p)
  await p.reload()
  await waitProject(p)
  const posted: string[] = [],
    bodies: string[] = []
  p.on('request', (r) => {
    const path = new URL(r.url()).pathname
    if (r.method() === 'POST' || r.method() === 'PATCH') posted.push(path)
    if (path.startsWith('/api/runs/')) bodies.push(path)
  })
  await p.locator('.crumb-title').click()
  await item(p, '프로젝트 내보내기').click()
  const save = p.waitForEvent('download')
  await button(dialog(p), 'idk 파일 저장').click()
  const file = await save
  expect(file.suggestedFilename()).toMatch(/\.idk\.json$/)
  const data = await readFile(await file.path())
  const body = JSON.parse(data.toString())
  expect(body.rounds).toHaveLength(2)
  expect(body.rounds[0].candidates[0].content.title).toMatch(/^대안/)
  expect(body.rounds[0].pairReview.answers[0].note).toBe('이 순서로 기억하기')
  expect(data.toString()).not.toMatch(
    /"(settings|payload|ticket|projectFiles|unconfirmed|uploads|logs|route)":/,
  )
  expect(bodies.every((url) => url.endsWith('/artifact'))).toBe(true)
  await button(p, '작업 공간').click()
  await button(p, 'idk 파일 열기').click()
  const picker = dialog(p).getByLabel('idk 프로젝트 파일')
  await picker.setInputFiles({
    name: 'no.idk.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"version":999}'),
  })
  await expect(dialog(p).getByRole('alert')).toBeVisible()
  await expect(button(dialog(p), '이 탭에서 열기')).toHaveCount(0)
  await picker.setInputFiles({ name: 'yes.idk.json', mimeType: 'application/json', buffer: data })
  await expect(dialog(p)).toContainText('탐색 2개 · 결과 3개')
  await shot(p, 'import')
  await button(dialog(p), '이 탭에서 열기').click()
  await expect(p).toHaveURL(/#guest\/local-/)
  await expect(p.locator('.paper')).toContainText('산책을 시작합니다.')
  await button(p, '탐색 이력').click()
  await p.locator('.history>button').last().click()
  await expect(p.locator('.candidate .paper')).toHaveCount(2)
  await button(p, '둘씩 고르기').click()
  await p.locator('.pair-records summary').click()
  await expect(p.locator('.pair-records')).toContainText('이 순서로 기억하기')
  expect(posted).toEqual([])
})

test('usage shows reported numbers and quotas, never guesses missing provider prices', async ({
  page: p,
}) => {
  await login(p)
  await prompt(p, '산책하는 사람의 하루를 담아 짧은 글을 작성해 줘')
  await start(p, 1)
  await expect(p.locator('.paper')).toBeVisible()
  await button(p, '실행 설정').click()
  const d = dialog(p)
  await button(d, '사용량').click()
  const usage = d.getByRole('region', { name: '내 계정 사용량' })
  await expect(usage.locator('.usage-cards')).toContainText('보고된 토큰')
  await expect(usage.locator('.usage-cards')).toContainText('비용 확인')
  const result = await (await p.request.get('/api/usage')).json()
  expect(result.today).toBeGreaterThan(0)
  const day = result.recent.at(-1)
  if (!day.reportedCost) await expect(usage.locator('.usage-cards>div').last()).toContainText('미확인')
  await expect(usage.getByRole('progressbar')).toHaveCount(4)
  await expect(usage.locator('.usage-chart').locator('button,i')).toHaveCount(7)
  await button(usage, '30일').click()
  await expect(usage.locator('.usage-chart').locator('button,i')).toHaveCount(30)
  await shot(p, 'usage')
  await p.setViewportSize({ width: 360, height: 740 })
  for (const element of [d, d.locator('.modal-body'), d.locator('.settings-views'), usage])
    expect(await element.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await button(usage, '사용량 새로고침').click()
  await expect(usage).toHaveAttribute('aria-busy', 'false')
})
