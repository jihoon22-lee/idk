import type { Artifact, Candidate, Constraint, Options, Payload, Job, Workspace } from '@idk/contracts'

export type BrowserCheck = { selector: string; text?: string }

export interface BuildProps {
  state: Workspace
  jobs: Job[]
  candidate: Candidate
  artifact: Artifact
  options: Options
  signedIn: boolean
  openLogin: () => void
  openSettings: () => void
  // revision-safe save, merges settings/sourceContext. Used by source selection
  patch: (updates: Partial<Workspace>) => Promise<void>
  // submit a build or apply or inspect. Idempotent. Caller creates payload via baseJob().
  // The server associates the run with this revision of the candidate when it accepts the request.
  submit: (payload: Payload) => Promise<Job>
  // commit edited files as a new version
  onSave: (artifact: Artifact) => Promise<void>
  onRepair: (failure: string) => void
  onToast: (text: string) => void
  // reuse safe preview when a build has output
  preview: (html: string) => React.ReactNode
}
export type SourceProps = Pick<
  BuildProps,
  'state' | 'jobs' | 'options' | 'signedIn' | 'openLogin' | 'openSettings' | 'patch' | 'submit' | 'onToast'
>

const MAX_BROWSER_CHECKS = 24
const MAX_SELECTOR_LEN = 500
const MAX_TEXT_LEN = 200
const INLINE_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'ins',
  'kbd',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
])
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ''
      try {
        return String.fromCodePoint(code)
      } catch {
        return ''
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}

function visibleTextFromHtml(html: string): string {
  const withoutHidden = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|textarea|object|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  const stripped = withoutHidden.replace(/<\/?([a-z][a-z0-9:-]*)\b[^>]*>/gi, (_tag, name: string) =>
    INLINE_TAGS.has(name.toLowerCase()) ? '' : ' ',
  )
  const compact = decodeHtmlEntities(stripped).replace(/\0/g, '').replace(/\s+/g, ' ').trim()
  const clipped = compact.length > MAX_TEXT_LEN ? compact.slice(0, MAX_TEXT_LEN).trimEnd() : compact
  return clipped.toWellFormed()
}

/** Convert pinned UI elements into bounded Chromium BrowserCheck assertions (up to 24 checks). */
export function pinBrowserChecks(
  pins: readonly Constraint[],
  existing: readonly BrowserCheck[] = [],
): BrowserCheck[] {
  const checks: BrowserCheck[] = []
  const seen = new Set<string>()
  const add = (selector: string, text?: string) => {
    if (checks.length >= MAX_BROWSER_CHECKS) return
    const cleanSel = selector.replace(/\0/g, '').trim().toWellFormed()
    if (!cleanSel || cleanSel.length > MAX_SELECTOR_LEN) return
    const cleanTxt = text
      ? text.replace(/\0/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_LEN).trimEnd().toWellFormed()
      : undefined
    const key = cleanSel + '\0' + (cleanTxt ?? '')
    if (seen.has(key)) return
    seen.add(key)
    checks.push(cleanTxt ? { selector: cleanSel, text: cleanTxt } : { selector: cleanSel })
  }
  for (const check of existing) add(check.selector, check.text)
  for (const pin of pins) {
    if (!pin.element) continue
    const selector = pin.element.selector.replace(/\0/g, '').trim().toWellFormed()
    if (!selector || selector.length > MAX_SELECTOR_LEN) continue
    const text = visibleTextFromHtml(pin.element.html)
    add(selector, text || undefined)
  }
  return checks
}

/** Resolve initial Chromium BrowserCheck[] for a build, forwarding SPA/React element pins when uncached. */
export function buildBrowserChecks(
  artifact: Pick<Artifact, 'checks'>,
  pins: readonly Constraint[] = [],
  cached?: readonly BrowserCheck[],
): BrowserCheck[] {
  if (cached) return pinBrowserChecks([], cached)
  return pinBrowserChecks(pins, artifact.checks ?? [])
}
