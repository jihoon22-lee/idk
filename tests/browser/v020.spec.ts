import { test, expect, type Page, type Locator } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { readFile } from 'node:fs/promises'
import { audit } from './audit.ts'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const modal = (p: Page) => p.getByRole('dialog')

const errors = new WeakMap<Page, string[]>()
test.beforeEach(async ({ page }) => {
  const list: string[] = []
  errors.set(page, list)
  page.on('pageerror', (e) => list.push(e.message))
})
test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([])
})

async function openDirect(p: Page) {
  await p.goto('/')
  await button(p, '직접 비교').click()
  await expect(modal(p)).toBeVisible()
}

test('command palette (Ctrl+K) and undo/redo (Ctrl+Z / Ctrl+Shift+Z) work cleanly on guest examples', async ({
  page: p,
}) => {
  const posts: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET') posts.push(r.url())
  })

  await p.goto('/#guest/essay')
  await expect(p.locator('.candidate')).toHaveCount(3)

  const first = p.locator('.candidate').first()
  await button(first, '선택').click()
  await expect(button(first, '선택됨')).toBeVisible()

  // Undo reverts selection
  await p.keyboard.press('Control+z')
  await expect(button(first, '선택')).toBeVisible()
  await expect(p.getByRole('button', { name: '선택됨', exact: true })).toHaveCount(0)

  // Redo restores selection
  await p.keyboard.press('Control+Shift+z')
  await expect(button(first, '선택됨')).toBeVisible()

  // Open Command Palette with Ctrl+K and switch theme
  await p.keyboard.press('Control+k')
  const palette = modal(p)
  await expect(palette.getByRole('heading', { name: '명령 및 검색' })).toBeVisible()
  const searchBox = palette.getByRole('combobox', { name: '내 작업 검색' })
  await expect(searchBox).toBeFocused()
  await audit(p, 'v020-palette')

  await searchBox.fill('다크')
  await palette.getByRole('option', { name: /어둡게 \(다크\)/ }).click()
  await expect(palette).toHaveCount(0)
  await expect.poll(() => p.evaluate(() => document.documentElement.dataset.scheme)).toBe('dark')

  // Open Command Palette again and navigate to Direct Compare
  await p.keyboard.press('Control+k')
  await modal(p).getByRole('combobox', { name: '내 작업 검색' }).fill('직접 비교')
  await modal(p)
    .getByRole('option', { name: /직접 비교/ })
    .click()
  await expect(modal(p).getByRole('heading', { name: '직접 비교' })).toBeVisible()

  expect(posts).toEqual([])
})

test('diagram format renders sanitized Mermaid SVGs, blocks script execution, and saves code edits', async ({
  page: p,
}) => {
  const posts: string[] = []
  const dialogs: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET') posts.push(r.url())
  })
  p.on('dialog', async (d) => {
    dialogs.push(d.message())
    await d.dismiss()
  })

  await openDirect(p)
  await button(modal(p), '다이어그램').click()
  await modal(p).getByLabel('비교할 주제').fill('요청 처리 아키텍처')
  await modal(p).getByLabel('A 이름').fill('기본 흐름')
  await modal(p)
    .getByLabel('A 내용')
    .fill('flowchart TD\n  Start[요청 수신] --> Verify{검증}\n  Verify --> Done[응답 반환]')
  await modal(p).getByLabel('B 이름').fill('XSS 정화 점검')
  await modal(p)
    .getByLabel('B 내용')
    .fill('flowchart LR\n  Input["<script>alert(1)</script>입력 검증"] --> Safe[안전 출력]')
  await button(modal(p), '비교 시작').click()

  await expect(p.locator('.candidate')).toHaveCount(2)
  const firstFrame = p.locator('.candidate').nth(0).frameLocator('iframe[data-testid="diagram-frame"]')
  const secondFrame = p.locator('.candidate').nth(1).frameLocator('iframe[data-testid="diagram-frame"]')
  const firstSvg = firstFrame.locator('svg')
  const secondSvg = secondFrame.locator('svg')
  await expect(firstSvg).toBeVisible()
  await expect(secondSvg).toBeVisible()
  await expect(firstSvg).toHaveAttribute('aria-roledescription', /flowchart/)
  await expect(secondSvg).toHaveAttribute('aria-roledescription', /flowchart/)
  await expect(firstSvg).toContainText('요청 수신')
  await expect(secondSvg).toContainText('안전 출력')

  // Strict sanitization: zero script / foreignObject / inline event handlers and zero alerts
  await expect(firstFrame.locator('svg script, svg foreignObject')).toHaveCount(0)
  await expect(secondFrame.locator('svg script, svg foreignObject')).toHaveCount(0)
  await expect(firstFrame.locator('svg [onload], svg [onerror], svg [onclick]')).toHaveCount(0)
  await expect(secondFrame.locator('svg [onload], svg [onerror], svg [onclick]')).toHaveCount(0)
  expect(dialogs).toEqual([])

  // Edit Mermaid code and save a new revision
  await button(p.locator('.candidate').first(), '코드 편집').click()
  const editor = modal(p)
  await expect(editor.getByRole('heading', { name: '다이어그램 코드 편집' })).toBeVisible()
  await editor
    .getByLabel('다이어그램 코드')
    .fill(
      'flowchart TD\n  Start[요청 수신] --> Verify{검증}\n  Verify --> Done[응답 반환]\n  Done --> Audit[감사 기록]',
    )
  await expect(
    editor
      .frameLocator('iframe[data-testid="diagram-frame"]')
      .locator('svg')
      .filter({ hasText: '감사 기록' }),
  ).toBeVisible()
  await button(editor, '새 버전으로 저장').click()

  await expect(editor).toHaveCount(0)
  await expect(p.locator('.round-number')).toContainText('2차')
  await expect(p.locator('.candidate')).toHaveCount(1)
  await expect(
    p.locator('.candidate').first().frameLocator('iframe[data-testid="diagram-frame"]').locator('svg'),
  ).toContainText('감사 기록')
  expect(dialogs).toEqual([])
  expect(posts).toEqual([])
})

test('DiagramView isolates SVG style tags and Mermaid themeCSS inside an opaque sandboxed iframe', async ({
  page: p,
}) => {
  await openDirect(p)
  await button(modal(p), '다이어그램').click()
  await modal(p).getByLabel('비교할 주제').fill('CSS 격리 검증')
  await modal(p).getByLabel('A 이름').fill('원시 SVG 스타일 주입')
  await modal(p)
    .getByLabel('A 내용')
    .fill(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><style>body{display:none!important;background:rgb(255,0,0)!important}</style><rect width="100" height="40" fill="#2563eb"/></svg>',
    )
  await modal(p).getByLabel('B 이름').fill('Mermaid themeCSS 주입')
  await modal(p)
    .getByLabel('B 내용')
    .fill(
      '%%{init: {"themeCSS": "body{background:rgb(255,0,0)!important;display:none!important}"}}%%\nflowchart LR\n  SafeA[안전 노드] --> SafeB[격리 완료]',
    )
  await button(modal(p), '비교 시작').click()

  await expect(p.locator('.candidate')).toHaveCount(2)
  const frameA = p.locator('.candidate').nth(0).locator('iframe[data-testid="diagram-frame"]')
  const frameB = p.locator('.candidate').nth(1).locator('iframe[data-testid="diagram-frame"]')
  await expect(frameA).toBeVisible()
  await expect(frameB).toBeVisible()
  await expect(frameA).toHaveAttribute('sandbox', '')
  await expect(frameB).toHaveAttribute('sandbox', '')

  // Authenticated parent document must remain completely unaffected.
  const bodyStyles = await p.evaluate(() => {
    const cs = getComputedStyle(document.body)
    return { display: cs.display, bg: cs.backgroundColor }
  })
  expect(bodyStyles.display).not.toBe('none')
  expect(bodyStyles.bg).not.toBe('rgb(255, 0, 0)')

  // Raw SVG must have <style> stripped completely; Mermaid must render safely inside the frame.
  await expect(
    p.locator('.candidate').nth(0).frameLocator('iframe[data-testid="diagram-frame"]').locator('svg style'),
  ).toHaveCount(0)
  await expect(
    p.locator('.candidate').nth(1).frameLocator('iframe[data-testid="diagram-frame"]').locator('svg'),
  ).toContainText('격리 완료')
})

test('slide format synchronizes navigation across cards and composes decks in SlideMixer with zero calls', async ({
  page: p,
}) => {
  const posts: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET') posts.push(r.url())
  })

  await openDirect(p)
  await button(modal(p), '슬라이드').click()
  await modal(p).getByLabel('비교할 주제').fill('분기 제품 발표')
  await modal(p).getByLabel('A 이름').fill('핵심 요약 덱')
  await modal(p)
    .getByLabel('A 내용')
    .fill(
      '# 표지 시안 A\n핵심 가치를 요약합니다.\n\n---\n\n## 문제 정의 A\n- 비교 과정이 복잡합니다.\n\n---\n\n## 실행 계획 A\n- 1단계 출시',
    )
  await modal(p).getByLabel('B 이름').fill('스토리텔링 덱')
  await modal(p)
    .getByLabel('B 내용')
    .fill(
      '# 표지 시안 B\n사용자 여정으로 시작합니다.\n\n---\n\n## 해결 전략 B\n- 나란히 보고 바로 고릅니다.\n\n---\n\n## 기대 효과 B\n- 탐색 속도 향상',
    )
  await button(modal(p), '비교 시작').click()

  const cardA = p.locator('.candidate').nth(0)
  const cardB = p.locator('.candidate').nth(1)
  await expect(p.locator('.candidate')).toHaveCount(2)
  await expect(cardA).toContainText('표지 시안 A')
  await expect(cardB).toContainText('표지 시안 B')

  // Synchronized slide bar advances both cards in lockstep
  const syncBar = p.getByRole('group', { name: '슬라이드 동기화' })
  await expect(syncBar).toContainText('슬라이드 1 / 3')
  await button(syncBar, '동기화 다음 슬라이드').click()
  await expect(syncBar).toContainText('슬라이드 2 / 3')
  await expect(cardA).toContainText('문제 정의 A')
  await expect(cardB).toContainText('해결 전략 B')
  await audit(p, 'v020-slides')

  // Open SlideMixer via "직접 조합" and compose slides from A and B
  await button(p, '직접 조합').click()
  const mixer = modal(p)
  await expect(mixer.getByRole('heading', { name: '슬라이드 덱 조합' })).toBeVisible()
  await expect(mixer).toContainText('모델 호출 없음 · 즉시 조합')

  const createBtn = button(mixer, '새 슬라이드 만들기')
  await expect(createBtn).toBeDisabled()

  const sourcePanel = mixer.getByRole('region', { name: '원문 슬라이드 고르기' })
  await sourcePanel.getByRole('button', { name: /표지 시안 A/ }).click()
  await expect(createBtn).toBeDisabled()

  await button(sourcePanel, 'B').click()
  await sourcePanel.getByRole('button', { name: /해결 전략 B/ }).click()
  await expect(createBtn).toBeEnabled()

  const mixerAudit = await new AxeBuilder({ page: p })
    .include('[role="dialog"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(mixerAudit.violations).toEqual([])
  await createBtn.click()

  await expect(mixer).toHaveCount(0)
  await expect(p.locator('.candidate')).toHaveCount(1)
  const composed = p.locator('.candidate').first()
  await expect(composed).toContainText('1 / 2')
  await expect(composed).toContainText('표지 시안 A')
  await button(composed, '다음 슬라이드').click()
  await expect(composed).toContainText('2 / 2')
  await expect(composed).toContainText('해결 전략 B')

  expect(posts).toEqual([])
})

test('compressed .idk.zip (v2) bundle exports with PK header and round-trips losslessly on import', async ({
  page: p,
}) => {
  const posts: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET') posts.push(r.url())
  })

  await p.goto('/#guest/essay')
  await expect(p.locator('.candidate')).toHaveCount(3)

  // Create a second edited revision so export/import verifies multi-round + candidate restoration
  const first = p.locator('.candidate').first()
  await button(first, '선택').click()
  await button(first, '문서 편집').click()
  const marker = '압축 번들 왕복 검증 문장입니다.'
  await modal(p)
    .getByLabel('본문 · Markdown')
    .fill('## ZIP 왕복 테스트\n\n' + marker)
  await button(modal(p), '새 버전으로 저장').click()
  await expect(p.locator('.paper')).toContainText(marker)

  // Export as compressed .idk.zip (v2)
  await p.locator('.crumb-title').click()
  await p.getByRole('menuitem', { name: '프로젝트 내보내기', exact: true }).click()
  const exportDialog = modal(p)
  await expect(exportDialog.getByRole('heading', { name: '프로젝트 내보내기' })).toBeVisible()
  await exportDialog.getByRole('radio', { name: /\.idk\.zip/ }).click()
  await expect(exportDialog.getByRole('status')).toContainText('절감')

  const downloadWait = p.waitForEvent('download')
  await button(exportDialog, 'idk 파일 저장').click()
  const download = await downloadWait
  expect(download.suggestedFilename()).toMatch(/\.idk\.zip$/)

  const zipBytes = await readFile(await download.path())
  expect(zipBytes.subarray(0, 2).toString('ascii')).toBe('PK')
  expect(zipBytes[2]).toBe(0x03)
  expect(zipBytes[3]).toBe(0x04)

  // Navigate home and re-import the .idk.zip bundle
  await button(p, '작업 공간').click()
  await button(p, 'idk 파일 열기').click()
  const importDialog = modal(p)
  await importDialog.getByLabel('idk 프로젝트 파일').setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'application/zip',
    buffer: zipBytes,
  })
  await expect(importDialog).toContainText('탐색 2개 · 결과 4개')
  await button(importDialog, '이 탭에서 열기').click()

  await expect(p).toHaveURL(/#guest\/local-/)
  await expect(p.locator('.paper')).toContainText(marker)

  // Verify original round 1 with all 3 candidates is also restored losslessly
  await button(p, '탐색 이력').click()
  await p.locator('.history > button').last().click()
  await expect(p.locator('.candidate')).toHaveCount(3)

  expect(posts).toEqual([])
})

test('v0.3.0 DiagramMixer, multimodal samples, Graph multi-select bar, and format exports work cleanly', async ({
  page: p,
}) => {
  const posts: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'GET') posts.push(r.url())
  })

  // 1) Open new free diagram sample and compose via DiagramMixer with zero model calls
  await p.goto('/#guest/arch')
  await expect(p.locator('.candidate')).toHaveCount(3)
  await expect(
    p.locator('.candidate').first().frameLocator('iframe[data-testid="diagram-frame"]').locator('svg'),
  ).toBeVisible()

  await button(p, '직접 조합').click()
  const mixer = modal(p)
  await expect(mixer.getByRole('heading', { name: '다이어그램 조합' })).toBeVisible()
  const blocksRegion = mixer.getByRole('region', { name: '원문 다이어그램 블록' })
  await blocksRegion.getByRole('button', { name: /A 전체로 시작/ }).click()
  await button(blocksRegion, 'B').click()
  await blocksRegion.locator('button:not([aria-pressed])').nth(1).click()
  await button(mixer, '새 다이어그램 만들기').click()
  await expect(mixer).toHaveCount(0)
  await expect(p.locator('.round-number')).toContainText('2차')
  await expect(p.locator('.candidate')).toHaveCount(1)

  // 2) Graph multi-select toggle buttons & floating batch action bar
  await button(p, '탐색 지도').click()
  const graph = p.getByRole('region', { name: '탐색 지도' })
  await expect(graph).toBeVisible()
  const checks = graph.locator('button[aria-label*="다중 선택"]')
  await expect(checks).toHaveCount(4)
  await checks.nth(0).click()
  await checks.nth(1).click()
  const bar = graph.getByRole('toolbar', { name: '선택한 후보 일괄 작업' })
  await expect(bar).toContainText('2개 선택됨')
  await expect(button(bar, '둘씩 고르기')).toBeVisible()
  await expect(button(bar, '직접 조합')).toBeVisible()
  await expect(button(bar, '버전 비교')).toBeVisible()

  // 3) Free poster image sample supports wipe compare modal
  await p.goto('/#guest/poster')
  await expect(p.locator('.candidate')).toHaveCount(3)
  await button(p, '와이프 비교').click()
  const wipe = modal(p)
  await expect(wipe.getByRole('heading', { name: '이미지 와이프 비교' })).toBeVisible()
  await p.keyboard.press('Escape')

  // 4) Table CSV export menu item works on guest decision sample
  await p.goto('/#guest/select')
  await expect(p.locator('.candidate')).toHaveCount(3)
  await p
    .locator('.candidate')
    .first()
    .getByRole('button', { name: /내보내기/ })
    .click()
  await expect(p.getByRole('menuitem', { name: 'CSV 표 (.csv)' })).toBeVisible()
  await p.keyboard.press('Escape')

  expect(posts).toEqual([])
})
