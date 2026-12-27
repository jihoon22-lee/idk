import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium, type Browser } from 'playwright-core'
import type { BrowserCheck, Check, ExecutionOptions } from './types.ts'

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

export async function browserChecks(
  doc: string,
  checks: BrowserCheck[],
  opts: ExecutionOptions,
  preferred?: string,
): Promise<Check[]> {
  opts.signal.throwIfAborted()
  const file = browserCommand(preferred)
  if (!file)
    return [
      {
        name: 'browser',
        status: checks.length ? 'unknown' : 'skipped',
        detail: 'Configure IDK_CHROMIUM_PATH for browser verification',
      },
    ]
  const result: Check[] = []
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
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      const name = 'browser ' + width + '×' + height
      const context = await browser.newContext({
        viewport: { width, height },
        serviceWorkers: 'block',
        acceptDownloads: false,
        permissions: [],
        offline: true,
      })
      try {
        await context.route('**/*', (route) => route.abort())
        await context.routeWebSocket('**/*', (socket) => socket.close())
        const page = await context.newPage()
        let errors = 0
        page.on('pageerror', () => errors++)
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
        await el.evaluate((element, markup) => {
          ;(element as HTMLIFrameElement).srcdoc = markup
        }, doc)
        const frame = await el.contentFrame()
        if (!frame) throw new Error('No preview frame')
        await frame.waitForFunction(
          () =>
            location.href === 'about:srcdoc' &&
            document.readyState === 'complete' &&
            !!document.body &&
            (document.body.innerText.trim() !== '' ||
              document.body.querySelector('svg,img,canvas,input,button,textarea,video')),
        )
        for (const assertion of checks) {
          const item = frame.locator('css=' + assertion.selector).first()
          await item.waitFor({ state: 'visible' })
          if (assertion.text) {
            await frame.waitForFunction(
              ({ selector, text }) => {
                const el = document.querySelector(selector)
                return (el instanceof HTMLElement ? el.innerText : el?.textContent)?.includes(text)
              },
              { selector: assertion.selector, text: assertion.text },
            )
          }
        }
        const overflows = await frame.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        )
        if (errors) result.push({ name, status: 'failed', detail: 'JavaScript errors: ' + errors })
        else if (overflows) result.push({ name, status: 'failed', detail: 'Horizontal overflow' })
        else
          result.push({
            name,
            status: 'passed',
            detail:
              'Rendered in Chromium · no horizontal overflow · ' + checks.length + ' element assertions',
          })
      } catch {
        if (signal.aborted) throw new Error('Browser interrupted')
        result.push({
          name,
          status: 'failed',
          detail: 'Render failed or expected visible elements were missing',
        })
      } finally {
        await context.close().catch(() => {})
      }
    }
    return result
  } catch {
    opts.signal.throwIfAborted()
    return [
      ...result,
      {
        name: 'browser',
        status: 'unknown',
        detail: 'Sandboxed Chromium unavailable or interrupted. Check IDK_CHROMIUM_PATH and sandbox support.',
      },
    ]
  } finally {
    signal.removeEventListener('abort', close)
    await browser?.close().catch(() => {})
    await rm(temp, { recursive: true, force: true })
  }
}
