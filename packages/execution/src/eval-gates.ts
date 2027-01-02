import {
  redactSensitive,
  type AcceptanceCriterion,
  type AcceptanceResult,
  type Check,
  type WebVitalsMetrics,
} from '@idk/contracts'
import type { Frame } from 'playwright-core'

const UNSAFE_CODE_PATTERNS: Array<{ id: string; re: RegExp; detail: string }> = [
  { id: 'eval', re: /\beval\s*\(/, detail: '동적 eval() 호출이 감지되었습니다.' },
  { id: 'new-function', re: /\bnew\s+Function\s*\(/, detail: '동적 new Function() 생성이 감지되었습니다.' },
  {
    id: 'dangerously-set-inner-html',
    re: /\bdangerouslySetInnerHTML\b/,
    detail: 'dangerouslySetInnerHTML 사용이 감지되었습니다.',
  },
  {
    id: 'outbound-fetch',
    re: /\bfetch\s*\(\s*['"]https?:\/\//i,
    detail: '외부 fetch() 호출이 감지되었습니다.',
  },
  {
    id: 'send-beacon',
    re: /\bnavigator\.sendBeacon\s*\(/,
    detail: 'navigator.sendBeacon() 호출이 감지되었습니다.',
  },
]

/**
 * Promptfoo-style static red-team assertions across HTML/JS source files.
 * Checks dangerous sinks, outbound beacon/fetch patterns, and residual secrets.
 */
export function runStaticSecurityEval(files: Record<string, string>): Check[] {
  const checks: Check[] = []
  const combined = Object.values(files).join('\n')

  for (const rule of UNSAFE_CODE_PATTERNS) {
    const hit = rule.re.test(combined)
    checks.push({
      name: `security:${rule.id}`,
      status: hit ? 'failed' : 'passed',
      detail: hit ? rule.detail : '감지되지 않음',
    })
  }

  const redacted = redactSensitive(combined, { maxInputLength: 500_000, stripControls: false })
  const secretFound = redacted !== combined.slice(0, 500_000)
  checks.push({
    name: 'security:secrets',
    status: secretFound ? 'failed' : 'passed',
    detail: secretFound ? '비밀값 또는 토큰 패턴이 감지되었습니다.' : '비밀 패턴 없음',
  })

  return checks
}

/** Collect basic Web Vitals & DOM size metrics from an isolated preview frame. */
export async function collectWebVitals(frame: Frame): Promise<WebVitalsMetrics> {
  return (await frame.evaluate(() => {
    const g = globalThis as unknown as {
      document: { querySelectorAll: (s: string) => { length: number } }
      performance?: {
        getEntriesByType?: (t: string) => Array<{ startTime?: number; value?: number; transferSize?: number }>
      }
    }
    const domNodes = g.document.querySelectorAll('*').length
    const scripts = g.document.querySelectorAll('script').length
    let lcpMs: number | undefined
    let cls: number | undefined
    try {
      const lcpEntries = g.performance?.getEntriesByType?.('largest-contentful-paint') ?? []
      const lastLcp = lcpEntries.at(-1)?.startTime
      if (typeof lastLcp === 'number' && Number.isFinite(lastLcp)) lcpMs = Math.round(lastLcp)
      const shiftEntries = g.performance?.getEntriesByType?.('layout-shift') ?? []
      if (shiftEntries.length) {
        cls =
          Math.round(
            shiftEntries.reduce((sum, e) => sum + (typeof e.value === 'number' ? e.value : 0), 0) * 1000,
          ) / 1000
      }
    } catch {
      // Ignore unavailable PerformanceObserver entries in offline frames.
    }
    return {
      ...(lcpMs !== undefined ? { lcpMs } : {}),
      ...(cls !== undefined ? { cls } : {}),
      domNodes,
      jsBytes: scripts * 1024,
    }
  })) as WebVitalsMetrics
}

/** Inject a benign XSS marker into visible text inputs and confirm no script executes. */
export async function runXssProbe(frame: Frame): Promise<Check> {
  const payload = '<img src=x onerror="window.__idkXssFired=true">'
  try {
    const fired = await frame.evaluate((probePayload) => {
      const g = globalThis as unknown as {
        __idkXssFired?: boolean
        document: {
          querySelectorAll: (s: string) => Array<{
            value?: string
            dispatchEvent: (ev: Event) => void
          }>
        }
      }
      g.__idkXssFired = false
      const inputs = Array.from(
        g.document.querySelectorAll('input[type="text"], input:not([type]), textarea'),
      ).slice(0, 3)
      for (const el of inputs) {
        el.value = probePayload
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      return Boolean(g.__idkXssFired)
    }, payload)
    return {
      name: 'security:xss-probe',
      status: fired ? 'failed' : 'passed',
      detail: fired ? '입력 필드를 통해 스크립트가 실행되었습니다.' : 'XSS 실행 차단됨',
    }
  } catch {
    return { name: 'security:xss-probe', status: 'unknown', detail: 'XSS 프로브를 실행하지 못했습니다.' }
  }
}

/** Execute up to 12 user-defined Acceptance Criteria in isolated Chromium (20s cap). */
export async function runAcceptanceCriteria(
  frame: Frame,
  criteria: readonly AcceptanceCriterion[],
  signal?: AbortSignal,
): Promise<AcceptanceResult[]> {
  const results: AcceptanceResult[] = []
  const cap = AbortSignal.timeout(20_000)
  const combined = signal ? AbortSignal.any([signal, cap]) : cap

  for (const criterion of criteria.slice(0, 12)) {
    if (combined.aborted) {
      results.push({ id: criterion.id, label: criterion.label, status: 'unknown', detail: '시간 초과' })
      continue
    }
    try {
      for (const step of criterion.steps ?? []) {
        if (combined.aborted) break
        if (step.kind === 'click' && step.selector) {
          await frame.locator(`css=${step.selector}`).first().click({ timeout: 2_500 })
        } else if (
          (step.kind === 'input' || step.kind === 'change') &&
          step.selector &&
          step.value !== undefined
        ) {
          await frame.locator(`css=${step.selector}`).first().fill(step.value, { timeout: 2_500 })
        } else if (step.kind === 'key' && step.key) {
          await frame.page().keyboard.press(step.key)
        }
      }
      if (criterion.assertSelector) {
        const loc = frame.locator(`css=${criterion.assertSelector}`).first()
        await loc.waitFor({ state: 'visible', timeout: 2_500 })
        if (criterion.assertText) {
          const text = (await loc.textContent({ timeout: 2_000 })) ?? ''
          if (!text.includes(criterion.assertText)) {
            results.push({
              id: criterion.id,
              label: criterion.label,
              status: 'failed',
              detail: `기대 문구 "${criterion.assertText}" 미일치`,
            })
            continue
          }
        }
      }
      results.push({ id: criterion.id, label: criterion.label, status: 'passed' })
    } catch (err) {
      results.push({
        id: criterion.id,
        label: criterion.label,
        status: 'failed',
        detail: err instanceof Error ? err.message.slice(0, 180) : '수용 기준 실패',
      })
    }
  }
  return results
}
