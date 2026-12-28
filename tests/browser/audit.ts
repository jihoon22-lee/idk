import { expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function audit(p: Page, view: string) {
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
