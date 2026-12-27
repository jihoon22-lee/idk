import { expect, test, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

async function audit(p: Page, view: string) {
  await p.evaluate(() => document.fonts.ready)
  const report = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  const results = report.violations.map((rule) => ({
    id: rule.id,
    reason: rule.help,
    targets: rule.nodes.map((node) => ({
      selector: node.target,
      html: node.html,
      details: node.failureSummary,
    })),
  }))
  if (process.env.IDK_SCREENSHOT_DIR)
    await writeFile(
      join(process.env.IDK_SCREENSHOT_DIR, 'a11y-' + view + '.json'),
      JSON.stringify(results, null, 2),
    )
  expect.soft(results, view).toEqual([])
}

test('the shell, examples, exploration controls and mobile notes pass automated accessibility checks', async ({
  page: p,
}) => {
  test.setTimeout(160000)
  await p.goto('/')
  await expect(p.locator('.example-card')).toHaveCount(3)
  await audit(p, 'home')
  await p.getByRole('button', { name: '직접 비교' }).click()
  await expect(p.locator('.direct-grid')).toBeVisible()
  await audit(p, 'direct')
  await p.keyboard.press('Escape')
  await p.getByLabel('새 탐색 요청').fill('기획')
  await p.keyboard.press('Enter')
  await expect(p.getByRole('dialog')).toBeVisible()
  await audit(p, 'plan')
  await p.keyboard.press('Escape')
  await p.getByRole('button', { name: '전체 보기' }).click()
  await expect(p.locator('.example-card')).toHaveCount(6)
  await audit(p, 'examples')
  await p.locator('.example-card').last().click()
  await expect(p.locator('.paper')).toHaveCount(3)
  await audit(p, 'workspace')
  await p.getByRole('button', { name: '작업 노트' }).click()
  await expect(p.locator('.notebook')).toBeVisible()
  await audit(p, 'notebook')
  await p.keyboard.press('Escape')
  await p.getByRole('button', { name: '둘씩 고르기', exact: true }).click()
  await expect(p.locator('.pair-card .paper')).toHaveCount(2)
  await audit(p, 'pairs')
  for (let i = 0; i < 3; i++) await p.getByRole('button', { name: '1번 선택', exact: true }).click()
  await expect(p.locator('.pair-rank')).toHaveCount(3)
  await audit(p, 'pair-score')
  await p.getByRole('button', { name: '둘씩 고르기 닫기' }).click()
  await p.setViewportSize({ width: 390, height: 844 })
  await p.getByRole('button', { name: '의견과 고정' }).click()
  await expect(p.locator('.notes.visible')).toBeVisible()
  await audit(p, 'mobile')
})
