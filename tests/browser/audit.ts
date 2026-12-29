import { expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function audit(p: Page, view: string) {
  await p.evaluate(() => document.fonts.ready)
  const report = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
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

export async function auditTargets(p: Page, view: string) {
  const undersized = await p.evaluate(() => {
    const issues: Array<{ label: string; width: number; height: number }> = []
    const buttons = document.querySelectorAll<HTMLElement>(
      '.topbar button, .modal-head button, .actions button, .nav button',
    )
    for (const el of buttons) {
      if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') continue
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      if (rect.width < 23.5 || rect.height < 23.5) {
        issues.push({
          label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        })
      }
    }
    return issues
  })
  expect.soft(undersized, `${view} primary targets >= 24x24px`).toEqual([])
}

export async function auditFocusTrap(p: Page) {
  await expect(p.getByRole('dialog')).toBeVisible()
  for (let i = 0; i < 4; i++) {
    await p.keyboard.press('Tab')
    const inside = await p.evaluate(() => {
      const active = document.activeElement
      return Boolean(active && active.closest('[role="dialog"]'))
    })
    expect(inside, 'Tab focus must stay inside open modal dialog').toBe(true)
  }
}
