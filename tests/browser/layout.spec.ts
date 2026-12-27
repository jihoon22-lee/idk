import { test, expect, type Page } from '@playwright/test'
import { join } from 'node:path'
const widths = [320, 360, 390, 520, 640, 780, 781, 850, 980, 1120, 1280, 1440]
async function check(page: Page, view: string, parts: string) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: width < 520 ? 720 : 865 })
    const failures = await page.evaluate(async (selectors) => {
      await document.fonts.ready
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
      return Array.from(document.querySelectorAll<HTMLElement>(selectors)).flatMap((node) => {
        if (!node.offsetWidth || node.clientWidth + 2 >= node.scrollWidth) return []
        return [{ element: node.className || node.tagName, extra: node.scrollWidth - node.clientWidth }]
      })
    }, 'html,.top,.top-actions,' + parts)
    expect.soft(failures, view + ' at ' + width).toEqual([])
    if (failures.length && process.env.IDK_SCREENSHOT_DIR)
      await page.screenshot({ path: join(process.env.IDK_SCREENSHOT_DIR, view + '-' + width + '.png') })
  }
}
test('primary controls stay reachable across compact, tablet and desktop breakpoints', async ({
  page: p,
}) => {
  test.setTimeout(230_000)
  await p.goto('/')
  await expect(p.locator('.home .composer')).toBeVisible()
  await check(p, 'start', '.main-shell,.composer,.compose-foot,.gallery-title,.starters')
  await p.goto('/#guest/trip')
  await expect(p.locator('.candidate')).toHaveCount(3)
  const first = p.locator('.candidate').first()
  const frame = first.frameLocator('iframe').frameLocator('iframe')
  await expect(frame.locator('#name')).toHaveText('Grindelwald')
  await first.getByRole('button', { name: '화면 요소 고정' }).click()
  await frame.locator('#name').click()
  for (let i = 0; i < 2; i++)
    await p.locator('.candidate').nth(i).getByRole('button', { name: '선택', exact: true }).click()
  await check(
    p,
    'work',
    '.studio-tools,.discovery-actions,.round-heading,.candidate-footer,.candidate-foot,.candidate-head,.preview-tools,.run-head',
  )
  await p.getByRole('button', { name: '둘씩 고르기', exact: true }).click()
  await expect(p.locator('.pair-card')).toHaveCount(2)
  await check(p, 'pairs', '.studio-tools,.pair-top,.pair-vote,.pair-picker,.pair-intro')
  await p.getByRole('button', { name: '탐색 지도', exact: true }).click()
  await expect(p.locator('.react-flow__node')).toHaveCount(3)
  await check(p, 'graph', '.studio-tools,.graph-bar,.graph-actions')
})
