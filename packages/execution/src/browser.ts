import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium, type Browser, type Frame } from 'playwright-core'
import type { AcceptanceCriterion, AcceptanceResult, EvalGateSummary, WebVitalsMetrics } from '@idk/contracts'
import { collectWebVitals, runAcceptanceCriteria, runXssProbe } from './eval-gates.ts'
import type {
  A11yViolationSummary,
  BrowserAuditResult,
  BrowserCheck,
  CaptureState,
  Check,
  ExecutionOptions,
} from './types.ts'

const VALID_CAPTURE_STATES = new Set<CaptureState>(['loading', 'empty', 'error', 'long'])

const MAX_CONSOLE_ERRORS = 200
const MAX_CONSOLE_ERROR_CHARS = 1800
const MAX_BROKEN_IMAGES = 200
const MAX_BROKEN_IMAGE_CHARS = 1000
const MAX_A11Y_VIOLATIONS = 200
const MAX_SCREENSHOT_BYTES = 400 * 1024
const VIEWPORTS = [
  { key: 'desktop', width: 1440, height: 900 },
  { key: 'mobile', width: 390, height: 844 },
] as const
const IMPACT_ORDER: Record<string, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 }

function cleanText(raw: string, max: number): string {
  const compact = raw.replace(/\0/g, '').replace(/\s+/g, ' ').trim()
  const clipped = compact.length > max ? compact.slice(0, max - 1) + '…' : compact
  return clipped.toWellFormed()
}

function addUnique(list: string[], value: string, limit: number) {
  if (!value || list.length >= limit || list.includes(value)) return
  list.push(value)
}

function mergeViolation(map: Map<string, A11yViolationSummary>, item: A11yViolationSummary) {
  const id = cleanText(item.id, 200)
  const impact = cleanText(item.impact || 'moderate', 60)
  const help = cleanText(item.help || id, 600)
  const count = Math.max(0, Math.trunc(item.count))
  if (!id || count <= 0) return
  const existing = map.get(id)
  if (!existing) {
    if (map.size < MAX_A11Y_VIOLATIONS) map.set(id, { id, impact, help, count })
    return
  }
  const existingRank = IMPACT_ORDER[existing.impact] ?? 9
  const nextRank = IMPACT_ORDER[impact] ?? 9
  existing.count = Math.max(existing.count, count)
  if (nextRank < existingRank) existing.impact = impact
  if (!existing.help && help) existing.help = help
}

let axeScriptPromise: Promise<{ source: string | null; error?: string }> | undefined
function loadLocalAxe(): Promise<{ source: string | null; error?: string }> {
  if (!axeScriptPromise) {
    axeScriptPromise = (async () => {
      const errors: string[] = []
      try {
        const req = createRequire(import.meta.url)
        for (const spec of ['axe-core/axe.min.js', 'axe-core']) {
          try {
            const path = req.resolve(spec)
            const source = await readFile(path, 'utf8')
            return { source }
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err))
          }
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
      }
      try {
        const entry = new URL(import.meta.resolve('axe-core'))
        const minPath = new URL('./axe.min.js', entry)
        const source = await readFile(minPath, 'utf8').catch(() => readFile(entry, 'utf8'))
        return { source }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
        return {
          source: null,
          error: errors.filter(Boolean).join(' | ') || 'axe-core module could not be resolved',
        }
      }
    })()
  }
  return axeScriptPromise
}

const BROKEN_IMAGES_SCRIPT = `(async () => {
  const imgs = Array.from(document.querySelectorAll('img'))
  const pendingImgs = imgs.filter((img) => !img.complete)
  if (pendingImgs.length) {
    await new Promise((resolve) => {
      let pending = pendingImgs.length
      const timer = setTimeout(resolve, 1200)
      const done = () => {
        if (--pending <= 0) {
          clearTimeout(timer)
          resolve()
        }
      }
      for (const img of pendingImgs) {
        img.addEventListener('load', done, { once: true })
        img.addEventListener('error', done, { once: true })
      }
    })
  }
  const broken = []
  for (const img of imgs) {
    if (!img.complete || img.naturalWidth === 0) {
      const rawSrc = (img.getAttribute('src') || '').trim()
      const src =
        rawSrc.startsWith('data:') && rawSrc.length > 120 ? rawSrc.slice(0, 96) + '…' : rawSrc.slice(0, 400)
      const alt = (img.getAttribute('alt') || '').trim().slice(0, 120)
      const label = src
        ? alt
          ? src + ' (alt="' + alt + '")'
          : src
        : alt
          ? '<missing src> (alt="' + alt + '")'
          : '<missing src>'
      broken.push(label)
    }
  }
  return broken
})()`

async function detectBrokenImages(frame: Frame): Promise<string[]> {
  return frame.evaluate(BROKEN_IMAGES_SCRIPT) as Promise<string[]>
}

const DOM_A11Y_AUDIT_SCRIPT = `(() => {
  const isHidden = (el) => {
    if (el.closest('[aria-hidden="true"], [hidden]')) return true
    const style = getComputedStyle(el)
    return style.display === 'none' || style.visibility === 'hidden'
  }
  const labelledByText = (el) => {
    const ids = (el.getAttribute('aria-labelledby') || '').trim().split(/\\s+/).filter(Boolean)
    return ids
      .map((id) => (document.getElementById(id)?.textContent || '').trim())
      .filter(Boolean)
      .join(' ')
  }
  const accessibleText = (el) => {
    const aria = (el.getAttribute('aria-label') || '').trim()
    if (aria) return aria
    const by = labelledByText(el)
    if (by) return by
    const title = (el.getAttribute('title') || '').trim()
    if (title) return title
    const visible = (el instanceof HTMLElement ? el.innerText : el.textContent || '').trim()
    if (visible) return visible
    for (const img of Array.from(el.querySelectorAll('img[alt]'))) {
      const alt = (img.getAttribute('alt') || '').trim()
      if (alt) return alt
    }
    for (const svgTitle of Array.from(el.querySelectorAll('svg title'))) {
      const t = (svgTitle.textContent || '').trim()
      if (t) return t
    }
    return ''
  }

  const counts = Object.create(null)
  const bump = (id, impact, help, amount = 1) => {
    if (amount <= 0) return
    const existing = counts[id]
    if (existing) existing.count += amount
    else counts[id] = { impact, help, count: amount }
  }

  for (const img of Array.from(document.querySelectorAll('img'))) {
    if (isHidden(img)) continue
    const role = (img.getAttribute('role') || '').trim().toLowerCase()
    if (role === 'presentation' || role === 'none') continue
    const hasAlt =
      img.hasAttribute('alt') ||
      !!(img.getAttribute('aria-label') || '').trim() ||
      !!labelledByText(img) ||
      !!(img.getAttribute('title') || '').trim()
    if (!hasAlt) bump('image-alt', 'critical', 'Images must have alternate text')
  }
  for (const inputImg of Array.from(document.querySelectorAll('input[type="image"]'))) {
    if (isHidden(inputImg)) continue
    const hasAlt =
      !!(inputImg.getAttribute('alt') || '').trim() ||
      !!(inputImg.getAttribute('aria-label') || '').trim() ||
      !!labelledByText(inputImg) ||
      !!(inputImg.getAttribute('title') || '').trim()
    if (!hasAlt) bump('image-alt', 'critical', 'Images must have alternate text')
  }

  for (const el of Array.from(
    document.querySelectorAll(
      'button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]',
    ),
  )) {
    if (isHidden(el)) continue
    let hasName = false
    if (el instanceof HTMLInputElement) {
      const explicitVal = el.hasAttribute('value')
        ? el.value.trim()
        : el.type === 'submit' || el.type === 'reset'
          ? el.type
          : ''
      hasName = !!explicitVal || !!accessibleText(el)
    } else {
      hasName = !!accessibleText(el)
    }
    if (!hasName) bump('button-name', 'critical', 'Buttons must have discernible text')
  }

  for (const el of Array.from(
    document.querySelectorAll('a[href], a:not([id]):not([name]), [role="link"]'),
  )) {
    if (isHidden(el)) continue
    if (!accessibleText(el)) bump('link-name', 'serious', 'Links must have discernible text')
  }

  for (const el of Array.from(
    document.querySelectorAll(
      'input:not([type="hidden"]):not([type="submit"]):not([type="reset"]):not([type="button"]):not([type="image"]), select, textarea',
    ),
  )) {
    if (isHidden(el)) continue
    const hasAriaOrTitle =
      !!(el.getAttribute('aria-label') || '').trim() ||
      !!labelledByText(el) ||
      !!(el.getAttribute('title') || '').trim()
    let hasLabel = hasAriaOrTitle
    if (!hasLabel && el.labels) {
      for (const lbl of Array.from(el.labels)) {
        const clone = lbl.cloneNode(true)
        clone.querySelectorAll('input,select,textarea').forEach((c) => c.remove())
        if ((clone.textContent || '').trim()) {
          hasLabel = true
          break
        }
      }
    }
    if (!hasLabel) bump('label', 'critical', 'Form elements must have labels')
  }

  if (!(document.title || '').trim()) {
    bump('document-title', 'serious', 'Documents must have a non-empty <title> element')
  }

  if (!(document.documentElement?.getAttribute('lang') || '').trim()) {
    bump('html-has-lang', 'serious', '<html> element must have a lang attribute')
  }

  let prevHeading = 0
  for (const el of Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'))) {
    if (isHidden(el)) continue
    const level = Number(el.tagName[1])
    if (prevHeading > 0 && level > prevHeading + 1) {
      bump('heading-order', 'moderate', 'Heading levels should only increase by one')
    }
    prevHeading = level
  }

  const seenIds = new Map()
  for (const el of Array.from(document.querySelectorAll('[id]'))) {
    const id = el.getAttribute('id')
    if (!id) continue
    seenIds.set(id, (seenIds.get(id) || 0) + 1)
  }
  for (const total of seenIds.values()) {
    if (total > 1) bump('duplicate-id', 'moderate', 'id attribute values must be unique', total - 1)
  }

  return Object.entries(counts).map(([id, v]) => ({
    id,
    impact: v.impact,
    help: v.help,
    count: v.count,
  }))
})()`

async function runDomA11yAudit(frame: Frame): Promise<A11yViolationSummary[]> {
  return frame.evaluate(DOM_A11Y_AUDIT_SCRIPT) as Promise<A11yViolationSummary[]>
}

async function runOptionalAxe(frame: Frame, log?: (line: string) => void): Promise<A11yViolationSummary[]> {
  const { source, error } = await loadLocalAxe()
  if (!source) {
    log?.('axe-core 접근성 엔진을 불러오지 못했습니다: ' + cleanText(error || 'unknown', 160))
    return []
  }
  try {
    await frame.addScriptTag({ content: source })
    return await frame.evaluate(async () => {
      const g = globalThis as unknown as {
        document: unknown
        axe?: {
          run: (
            context: unknown,
            options: { preload: boolean; iframes: boolean },
          ) => Promise<{
            violations: { id: string; impact?: string | null; help?: string; nodes: unknown[] }[]
          }>
        }
      }
      if (!g.axe) return []
      const res = await g.axe.run(g.document, { preload: false, iframes: false })
      return res.violations.map((v) => ({
        id: v.id,
        impact: v.impact || 'moderate',
        help: v.help || v.id,
        count: v.nodes.length,
      }))
    })
  } catch (err) {
    log?.(
      'axe-core 접근성 검사 실행 오류: ' + cleanText(err instanceof Error ? err.message : String(err), 160),
    )
    return []
  }
}

export function browserCommand(preferred?: string) {
  return (
    preferred ||
    [
      chromium.executablePath(),
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ].find((file) => existsSync(file))
  )
}

export async function browserAudit(
  doc: string,
  checks: BrowserCheck[],
  opts: ExecutionOptions,
  preferred?: string,
  captureStates?: CaptureState[],
  acceptance?: AcceptanceCriterion[],
): Promise<BrowserAuditResult> {
  opts.signal.throwIfAborted()
  const file = browserCommand(preferred)
  if (!file)
    return {
      checks: [
        {
          name: 'browser',
          status: checks.length ? 'unknown' : 'skipped',
          detail: 'Configure IDK_CHROMIUM_PATH for browser verification',
        },
      ],
    }
  const requestedStates = [
    ...new Set((captureStates ?? []).filter((st): st is CaptureState => VALID_CAPTURE_STATES.has(st))),
  ].slice(0, 4)
  const result: Check[] = []
  const screenshots: { desktop?: string; mobile?: string } = {}
  const stateScreenshots: Partial<Record<CaptureState, string>> = {}
  const consoleErrors: string[] = []
  const brokenImages: string[] = []
  const a11yMap = new Map<string, A11yViolationSummary>()
  let collectedVitals: WebVitalsMetrics | undefined
  const securityChecks: Check[] = []
  let acceptanceResults: AcceptanceResult[] | undefined
  const buildOutput = (finalChecks: Check[]): BrowserAuditResult => {
    const a11yViolations = [...a11yMap.values()].sort(
      (a, b) => (IMPACT_ORDER[a.impact] ?? 9) - (IMPACT_ORDER[b.impact] ?? 9) || a.id.localeCompare(b.id),
    )
    const out: BrowserAuditResult = { checks: finalChecks }
    if (screenshots.desktop || screenshots.mobile) out.screenshots = screenshots
    if (Object.keys(stateScreenshots).length) out.stateScreenshots = stateScreenshots
    if (consoleErrors.length) out.consoleErrors = consoleErrors
    if (brokenImages.length) out.brokenImages = brokenImages
    if (a11yViolations.length) out.a11yViolations = a11yViolations
    if (collectedVitals || securityChecks.length || acceptanceResults?.length) {
      const gate: EvalGateSummary = {}
      if (collectedVitals) gate.vitals = collectedVitals
      if (securityChecks.length) gate.securityChecks = securityChecks
      if (acceptanceResults?.length) gate.acceptanceResults = acceptanceResults
      out.evalGate = gate
    }
    return out
  }

  const temp = await mkdtemp(join(tmpdir(), 'idk-browser-'))
  let browser: Browser | undefined
  const close = () => {
    void browser?.close().catch(() => {})
  }
  const signal = AbortSignal.any([opts.signal, AbortSignal.timeout(55_000)])
  signal.addEventListener('abort', close, { once: true })
  try {
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      executablePath: file,
      timeout: 24_000,
      args: [
        '--disable-dev-shm-usage',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-quic',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--proxy-server=http://127.0.0.1:9',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
      env: { HOME: temp, PATH: '/usr/bin:/bin', TMPDIR: temp },
    })
    signal.throwIfAborted()
    const assertionTimeout = Math.max(400, Math.min(3500, Math.floor(10_000 / Math.max(1, checks.length))))
    type ViewportOutcome = {
      key: (typeof VIEWPORTS)[number]['key']
      check: Check
      extraChecks: Check[]
      screenshot?: string
      stateShots?: Partial<Record<CaptureState, string>>
      consoleErrors: string[]
      brokenImages: string[]
      a11y: A11yViolationSummary[]
      vitals?: WebVitalsMetrics
      securityChecks?: Check[]
      acceptanceResults?: AcceptanceResult[]
    }
    const activeBrowser = browser
    const outcomes: ViewportOutcome[] = await Promise.all(
      VIEWPORTS.map(async (vp): Promise<ViewportOutcome> => {
        const { width, height } = vp
        const name = 'browser ' + width + '×' + height
        const context = await activeBrowser.newContext({
          viewport: { width, height },
          serviceWorkers: 'block',
          acceptDownloads: false,
          permissions: [],
          offline: true,
        })
        const viewportPageErrors: string[] = []
        const viewportConsoleErrors: string[] = []
        const viewportAllErrors: string[] = []
        const viewportBroken: string[] = []
        const viewportA11yMap = new Map<string, A11yViolationSummary>()
        let screenshot: string | undefined
        const stateShots: Partial<Record<CaptureState, string>> = {}
        const extraChecks: Check[] = []
        let vpVitals: WebVitalsMetrics | undefined
        const vpSecurity: Check[] = []
        let vpAcceptance: AcceptanceResult[] | undefined
        try {
          await context.route('**/*', (route) => route.abort())
          await context.routeWebSocket('**/*', (socket) => socket.close())
          const page = await context.newPage()
          page.on('pageerror', (err) => {
            const msg = cleanText(err?.message || String(err || 'Uncaught error'), MAX_CONSOLE_ERROR_CHARS)
            if (!msg) return
            viewportPageErrors.push(msg)
            addUnique(viewportAllErrors, msg, MAX_CONSOLE_ERRORS)
          })
          page.on('console', (msg) => {
            if (msg.type() !== 'error') return
            const text = cleanText(msg.text() || 'Console error', MAX_CONSOLE_ERROR_CHARS)
            if (!text) return
            viewportConsoleErrors.push(text)
            addUnique(viewportAllErrors, text, MAX_CONSOLE_ERRORS)
          })
          page.setDefaultTimeout(6500)
          const origin = 'https://preview.invalid/'
          await page.route(
            origin,
            (route) =>
              route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: '<style>html,body,iframe{margin:0;border:0;display:block;width:100%;height:100%}</style><iframe sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer"></iframe>',
              }),
            { times: 1 },
          )
          await page.goto(origin)
          const el = await page.locator('iframe').elementHandle()
          if (!el) throw new Error('No preview iframe')
          await el.evaluate((element, markup) => {
            ;(element as unknown as { srcdoc: string }).srcdoc = markup
          }, doc)
          const frame = await el.contentFrame()
          if (!frame) throw new Error('No preview frame')
          await frame.waitForFunction(() => {
            const g = globalThis as unknown as {
              location: { href: string }
              document: {
                readyState: string
                body?: { innerText: string; querySelector: (s: string) => unknown }
              }
            }
            return (
              g.location.href === 'about:srcdoc' &&
              g.document.readyState === 'complete' &&
              !!g.document.body &&
              // biome-ignore lint/performance/useDomNodeTextContent: innerText excludes hidden CSS text for visible render readiness
              (g.document.body.innerText.trim() !== '' ||
                g.document.body.querySelector('svg,img,canvas,input,button,textarea,video'))
            )
          })

          const assertionFailures: string[] = []
          for (const assertion of checks) {
            let foundVisible = false
            try {
              const item = frame.locator('css=' + assertion.selector).first()
              await item.waitFor({ state: 'visible', timeout: assertionTimeout })
              foundVisible = true
            } catch {
              if (signal.aborted) throw new Error('Browser interrupted')
              const state = await frame
                .evaluate((selector) => {
                  const doc = (
                    globalThis as unknown as { document: { querySelector: (s: string) => unknown } }
                  ).document
                  try {
                    return doc.querySelector(selector) ? 'hidden' : 'missing'
                  } catch {
                    return 'invalid'
                  }
                }, assertion.selector)
                .catch(() => 'missing')
              const sel = cleanText(assertion.selector, 200)
              if (state === 'invalid') assertionFailures.push(`Invalid selector: ${sel}`)
              else if (state === 'hidden') assertionFailures.push(`Element not visible: ${sel}`)
              else assertionFailures.push(`Missing element: ${sel}`)
            }
            if (foundVisible && assertion.text) {
              try {
                await frame.waitForFunction(
                  ({ selector, text }) => {
                    const g = globalThis as unknown as {
                      document: { querySelectorAll: (s: string) => Iterable<unknown> }
                      HTMLElement?: new () => { innerText: string }
                    }
                    const expected = text.replace(/\s+/g, ' ').trim()
                    const nodes = Array.from(g.document.querySelectorAll(selector))
                    return nodes.some((node) => {
                      const elem = node as { innerText?: string; textContent?: string | null }
                      const isEl = Boolean(g.HTMLElement && node instanceof g.HTMLElement)
                      // biome-ignore lint/performance/useDomNodeTextContent: innerText verifies user-visible text rather than hidden DOM nodes
                      const raw = (isEl ? elem.innerText : elem.textContent) ?? ''
                      return (
                        raw.includes(text) ||
                        (expected !== '' && raw.replace(/\s+/g, ' ').trim().includes(expected))
                      )
                    })
                  },
                  { selector: assertion.selector, text: assertion.text },
                  { timeout: assertionTimeout },
                )
              } catch {
                if (signal.aborted) throw new Error('Browser interrupted')
                const actual = await frame
                  .evaluate((selector) => {
                    const g = globalThis as unknown as {
                      document: {
                        querySelector: (
                          s: string,
                        ) => { innerText?: string; textContent?: string | null } | null
                      }
                      HTMLElement?: new () => { innerText: string }
                    }
                    const node = g.document.querySelector(selector)
                    const isEl = Boolean(g.HTMLElement && node instanceof g.HTMLElement)
                    // biome-ignore lint/performance/useDomNodeTextContent: innerText captures user-visible mismatch text for diagnostics
                    const text = (isEl ? node?.innerText : node?.textContent) ?? ''
                    return text.replace(/\s+/g, ' ').trim().slice(0, 100)
                  }, assertion.selector)
                  .catch(() => '')
                const sel = cleanText(assertion.selector, 200)
                const exp = cleanText(assertion.text, 120)
                assertionFailures.push(
                  `Text mismatch at ${sel}: expected "${exp}"` +
                    (actual ? ` (got "${cleanText(actual, 80)}")` : ''),
                )
              }
            }
          }

          const overflows = await frame.evaluate(() => {
            const de = (
              globalThis as unknown as {
                document: { documentElement: { scrollWidth: number; clientWidth: number } }
              }
            ).document.documentElement
            return de.scrollWidth > de.clientWidth + 1
          })

          const rawBroken = await detectBrokenImages(frame).catch(() => [] as string[])
          for (const item of rawBroken) {
            const safe = cleanText(item, MAX_BROKEN_IMAGE_CHARS)
            if (!safe) continue
            addUnique(viewportBroken, safe, MAX_BROKEN_IMAGES)
          }

          try {
            const buf = await page.screenshot({ type: 'jpeg', quality: 62, fullPage: false })
            if (buf.length > 0 && buf.length <= MAX_SCREENSHOT_BYTES) {
              screenshot = 'data:image/jpeg;base64,' + buf.toString('base64')
            }
          } catch {
            // Best-effort screenshot capture must not fail verification.
          }

          if (vp.key === 'desktop' && requestedStates.length) {
            for (const st of requestedStates) {
              if (signal.aborted) break
              const errsBefore = viewportPageErrors.length
              try {
                await frame.evaluate((targetState) => {
                  ;(
                    globalThis as unknown as {
                      window: { postMessage: (msg: unknown, targetOrigin: string) => void }
                    }
                  ).window.postMessage({ type: 'idk:state', state: targetState }, '*')
                }, st)
                await page.waitForTimeout(220)
                const stateOverflows = await frame.evaluate(() => {
                  const de = (
                    globalThis as unknown as {
                      document: { documentElement: { scrollWidth: number; clientWidth: number } }
                    }
                  ).document.documentElement
                  return de.scrollWidth > de.clientWidth + 1
                })
                const stateBuf = await page.screenshot({ type: 'jpeg', quality: 56, fullPage: false })
                if (stateBuf.length > 0 && stateBuf.length <= MAX_SCREENSHOT_BYTES) {
                  stateShots[st] = 'data:image/jpeg;base64,' + stateBuf.toString('base64')
                }
                const newErrs = viewportPageErrors.length - errsBefore
                const stateProblems: string[] = []
                if (newErrs > 0) stateProblems.push(`JavaScript errors (${newErrs})`)
                if (stateOverflows) stateProblems.push('Horizontal overflow')
                extraChecks.push({
                  name: `browser state:${st}`,
                  status: stateProblems.length ? 'failed' : 'passed',
                  detail: stateProblems.length
                    ? stateProblems.join(' · ')
                    : `Captured ${st} state at ${width}×${height}`,
                })
              } catch {
                if (signal.aborted) throw new Error('Browser interrupted')
                extraChecks.push({
                  name: `browser state:${st}`,
                  status: 'unknown',
                  detail: `Could not capture ${st} state`,
                })
              }
            }
            // Restore default state before accessibility inspection so baseline audit matches default view.
            await frame
              .evaluate(() => {
                ;(
                  globalThis as unknown as {
                    window: { postMessage: (msg: unknown, targetOrigin: string) => void }
                  }
                ).window.postMessage({ type: 'idk:state', state: 'default' }, '*')
              })
              .catch(() => {})
            await page.waitForTimeout(80).catch(() => {})
          }

          const domViolations = await runDomA11yAudit(frame).catch(() => [] as A11yViolationSummary[])
          for (const v of domViolations) mergeViolation(viewportA11yMap, v)
          const axeViolations = await runOptionalAxe(frame, opts.onLog)
          for (const v of axeViolations) mergeViolation(viewportA11yMap, v)
          if (vp.key === 'desktop') {
            vpVitals = await collectWebVitals(frame).catch(() => undefined)
            const xssCheck = await runXssProbe(frame)
            vpSecurity.push(xssCheck)
            extraChecks.push(xssCheck)
            if (acceptance?.length) {
              vpAcceptance = await runAcceptanceCriteria(frame, acceptance, signal)
              for (const ar of vpAcceptance) {
                extraChecks.push({
                  name: `acceptance:${ar.id}`,
                  status: ar.status,
                  detail: ar.detail ?? ar.label,
                })
              }
            }
          }
          const viewportA11y = [...viewportA11yMap.values()].sort(
            (a, b) =>
              (IMPACT_ORDER[a.impact] ?? 9) - (IMPACT_ORDER[b.impact] ?? 9) || a.id.localeCompare(b.id),
          )

          const failures: string[] = []
          if (viewportPageErrors.length) {
            failures.push(
              `JavaScript errors (${viewportPageErrors.length}): ${cleanText(viewportPageErrors[0], 200)}`,
            )
          }
          if (assertionFailures.length) {
            failures.push(
              assertionFailures.slice(0, 3).join('; ') +
                (assertionFailures.length > 3 ? ` (+${assertionFailures.length - 3} more)` : ''),
            )
          }
          if (viewportBroken.length) {
            failures.push(`Broken images (${viewportBroken.length}): ${cleanText(viewportBroken[0], 160)}`)
          }
          if (overflows) failures.push('Horizontal overflow')

          const notes: string[] = []
          if (viewportConsoleErrors.length) {
            notes.push(
              `console errors (${viewportConsoleErrors.length}): ${cleanText(viewportConsoleErrors[0], 160)}`,
            )
          }
          if (viewportA11y.length) {
            notes.push(
              `${viewportA11y.length} a11y issues (${viewportA11y
                .slice(0, 3)
                .map((v) => v.id)
                .join(', ')})`,
            )
          }

          const check: Check = failures.length
            ? {
                name,
                status: 'failed',
                detail: cleanText([...failures, ...notes].join(' · '), 1200),
              }
            : {
                name,
                status: 'passed',
                detail: cleanText(
                  [
                    'Rendered in Chromium',
                    'no horizontal overflow',
                    checks.length + ' element assertions',
                    ...notes,
                  ].join(' · '),
                  1200,
                ),
              }
          return {
            key: vp.key,
            check,
            extraChecks,
            screenshot,
            stateShots: Object.keys(stateShots).length ? stateShots : undefined,
            consoleErrors: viewportAllErrors,
            brokenImages: viewportBroken,
            a11y: viewportA11y,
            vitals: vpVitals,
            securityChecks: vpSecurity.length ? vpSecurity : undefined,
            acceptanceResults: vpAcceptance,
          }
        } catch {
          if (signal.aborted) throw new Error('Browser interrupted')
          const detail = viewportPageErrors.length
            ? cleanText(
                `Render failed · JavaScript errors (${viewportPageErrors.length}): ${cleanText(viewportPageErrors[0], 240)}`,
                1200,
              )
            : viewportConsoleErrors.length
              ? cleanText(
                  `Render failed · console errors (${viewportConsoleErrors.length}): ${cleanText(viewportConsoleErrors[0], 240)}`,
                  1200,
                )
              : 'Render failed or expected visible elements were missing'
          return {
            key: vp.key,
            check: { name, status: 'failed', detail },
            extraChecks,
            screenshot,
            stateShots: Object.keys(stateShots).length ? stateShots : undefined,
            consoleErrors: viewportAllErrors,
            brokenImages: viewportBroken,
            a11y: [...viewportA11yMap.values()],
          }
        } finally {
          await context.close().catch(() => {})
        }
      }),
    )
    for (const outcome of outcomes) {
      result.push(outcome.check)
      if (outcome.extraChecks.length) result.push(...outcome.extraChecks)
      if (outcome.screenshot) screenshots[outcome.key] = outcome.screenshot
      if (outcome.stateShots) {
        for (const [k, v] of Object.entries(outcome.stateShots)) {
          if (v) stateScreenshots[k as CaptureState] = v
        }
      }
      for (const err of outcome.consoleErrors) addUnique(consoleErrors, err, MAX_CONSOLE_ERRORS)
      for (const img of outcome.brokenImages) addUnique(brokenImages, img, MAX_BROKEN_IMAGES)
      for (const v of outcome.a11y) mergeViolation(a11yMap, v)
      if (outcome.vitals) collectedVitals = outcome.vitals
      if (outcome.securityChecks?.length) securityChecks.push(...outcome.securityChecks)
      if (outcome.acceptanceResults?.length) acceptanceResults = outcome.acceptanceResults
    }
    return buildOutput(result)
  } catch {
    opts.signal.throwIfAborted()
    return buildOutput([
      ...result,
      {
        name: 'browser',
        status: 'unknown',
        detail: 'Sandboxed Chromium unavailable or interrupted. Check IDK_CHROMIUM_PATH and sandbox support.',
      },
    ])
  } finally {
    signal.removeEventListener('abort', close)
    await browser?.close().catch(() => {})
    await rm(temp, { recursive: true, force: true })
  }
}

export async function browserChecks(
  doc: string,
  checks: BrowserCheck[],
  opts: ExecutionOptions,
  preferred?: string,
): Promise<Check[]> {
  return (await browserAudit(doc, checks, opts, preferred)).checks
}
