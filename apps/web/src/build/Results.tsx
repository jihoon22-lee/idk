import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  Columns2,
  Copy,
  Filter,
  ImageOff,
  LoaderCircle,
  Maximize2,
  Monitor,
  Play,
  Search,
  ShieldAlert,
  Smartphone,
  Terminal,
} from 'lucide-react'
import {
  isActive,
  type Build,
  type CaptureState,
  type Check as Stage,
  type Job,
  type Payload,
} from '@idk/contracts'
import { baseJob, uid } from '@idk/engine'
import { cancel } from '../api.ts'
import { Busy, classNames, failText, Modal } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import type { BuildProps } from '../buildProps.ts'
import { messages, sourceOf } from './shared.ts'

const ImageWipeCompare = lazy(() =>
  import('../formats/ImageView.tsx').then((m) => ({ default: m.ImageWipeCompare })),
)

const STATE_SHOT_LABELS: Record<CaptureState, string> = {
  loading: '로딩',
  empty: '빈 상태',
  error: '오류',
  long: '긴 텍스트',
}

type ShotTabKey = 'desktop' | 'mobile' | CaptureState

const LOG_ERROR_RE =
  /\b(?:error|err!|fail(?:ed|ure)?|exception|fatal|uncaught|typeerror|syntaxerror|referenceerror)\b|실패|오류/i

async function computePixelDiffPercent(leftSrc: string, rightSrc: string): Promise<number | null> {
  const load = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = reject
      img.src = src
    })
  try {
    const [a, b] = await Promise.all([load(leftSrc), load(rightSrc)])
    const w = Math.min(360, Math.max(1, Math.min(a.naturalWidth || 360, b.naturalWidth || 360)))
    const h = Math.min(240, Math.max(1, Math.min(a.naturalHeight || 240, b.naturalHeight || 240)))
    const c1 = document.createElement('canvas')
    const c2 = document.createElement('canvas')
    c1.width = c2.width = w
    c1.height = c2.height = h
    const ctx1 = c1.getContext('2d')
    const ctx2 = c2.getContext('2d')
    if (!ctx1 || !ctx2) return null
    ctx1.drawImage(a, 0, 0, w, h)
    ctx2.drawImage(b, 0, 0, w, h)
    const d1 = ctx1.getImageData(0, 0, w, h).data
    const d2 = ctx2.getImageData(0, 0, w, h).data
    let changed = 0
    const total = w * h
    for (let i = 0; i < d1.length; i += 4) {
      const delta =
        Math.abs(d1[i] - d2[i]) + Math.abs(d1[i + 1] - d2[i + 1]) + Math.abs(d1[i + 2] - d2[i + 2])
      if (delta > 28) changed++
    }
    return Math.round((changed / total) * 1000) / 10
  } catch {
    return null
  }
}

const labels: Record<string, string> = {
  install: '의존성 준비',
  build: '빌드',
  test: '테스트',
  preview: '미리보기',
  dev: '개발 서버',
  cleanup: '실행 환경 정리',
  cloud: '클라우드',
  execution: '실행',
}
const statuses: Record<Stage['status'], string> = {
  passed: '통과',
  failed: '실패',
  skipped: '생략',
  unknown: '미확인',
}
const icons = { passed: CircleCheck, failed: CircleAlert, skipped: CircleMinus, unknown: CircleHelp }
const statusTone: Record<Stage['status'], string> = {
  passed: 'bld-passed text-good',
  failed: 'bld-failed text-error',
  skipped: 'bld-skipped text-muted',
  unknown: 'bld-unknown text-caution',
}

type AnsiSegment = { text: string; className?: string }
type AnsiState = {
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
  fg: string
  bg: string
}

const ANSI_FG: Record<number, string> = {
  30: 'text-ink',
  31: 'text-error',
  32: 'text-good',
  33: 'text-caution',
  34: 'text-blue-700 dark:text-blue-400',
  35: 'text-link',
  36: 'text-mint',
  37: 'text-body',
  90: 'text-muted',
  91: 'text-error',
  92: 'text-good',
  93: 'text-caution',
  94: 'text-blue-600 dark:text-blue-300',
  95: 'text-accent',
  96: 'text-teal-600 dark:text-teal-300',
  97: 'text-ink',
}

const ANSI_BG: Record<number, string> = {
  40: 'bg-inset',
  41: 'bg-error-bg',
  42: 'bg-good-bg',
  43: 'bg-caution-bg',
  44: 'bg-blue-500/15',
  45: 'bg-accent-soft',
  46: 'bg-mint-soft',
  47: 'bg-soft',
  100: 'bg-inset',
  101: 'bg-error-bg',
  102: 'bg-good-bg',
  103: 'bg-caution-bg',
  104: 'bg-blue-500/20',
  105: 'bg-accent-soft',
  106: 'bg-mint-soft',
  107: 'bg-panel',
}

// Match valid SGR sequences (\x1b[...m) in group 1 and strip all other OSC/CSI/ESC sequences safely.
const ANSI_TOKEN = /\x1b(?:\[([0-9;]*)m|\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-9;?]*[ -/]*[@-~]|[@-Z\\-_])|\x1b/g

function stripAnsi(input: string) {
  return input.replace(ANSI_TOKEN, '').replace(/\r/g, '')
}

function ansiClass(state: AnsiState): string {
  const parts: string[] = []
  if (state.bold) parts.push('font-semibold')
  if (state.dim) parts.push('opacity-70')
  if (state.italic) parts.push('italic')
  if (state.underline) parts.push('underline')
  if (state.fg) parts.push(state.fg)
  if (state.bg) parts.push(state.bg, 'rounded-[2px] px-0.5')
  return parts.join(' ')
}

function parseAnsiLine(line: string, state: AnsiState): AnsiSegment[] {
  const normalized = line.replace(/\r/g, '')
  const segments: AnsiSegment[] = []
  let lastIndex = 0
  ANSI_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ANSI_TOKEN.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      const text = normalized.slice(lastIndex, match.index)
      const cls = ansiClass(state)
      segments.push(cls ? { text, className: cls } : { text })
    }
    if (match[1] !== undefined) {
      const rawCodes = match[1] ? match[1].split(';').map((n) => Number.parseInt(n, 10)) : [0]
      for (let i = 0; i < rawCodes.length; i++) {
        const code = Number.isFinite(rawCodes[i]) ? rawCodes[i] : 0
        if (code === 0) {
          state.bold = false
          state.dim = false
          state.italic = false
          state.underline = false
          state.fg = ''
          state.bg = ''
        } else if (code === 1) state.bold = true
        else if (code === 2) state.dim = true
        else if (code === 3) state.italic = true
        else if (code === 4) state.underline = true
        else if (code === 22) {
          state.bold = false
          state.dim = false
        } else if (code === 23) state.italic = false
        else if (code === 24) state.underline = false
        else if (code === 39) state.fg = ''
        else if (code === 49) state.bg = ''
        else if (code === 38 || code === 48) {
          // Safely consume extended 256-color (5;n) or truecolor (2;r;g;b) parameters.
          if (rawCodes[i + 1] === 5) i += 2
          else if (rawCodes[i + 1] === 2) i += 4
        } else if (ANSI_FG[code]) state.fg = ANSI_FG[code]
        else if (ANSI_BG[code]) state.bg = ANSI_BG[code]
      }
    }
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < normalized.length) {
    const text = normalized.slice(lastIndex)
    const cls = ansiClass(state)
    segments.push(cls ? { text, className: cls } : { text })
  }
  return segments
}

function safeScreenshot(src?: string) {
  if (!src) return undefined
  return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(src) ? src : undefined
}

function impactTone(impact: string) {
  const low = impact.toLowerCase()
  if (low === 'critical' || low === 'serious') return ui.pillError
  if (low === 'moderate') return ui.pillCaution
  return ui.pillNeutral
}

export function Results({
  job,
  previousBuildJob,
  openRun,
  repair,
  onError,
  viewPreview,
  viewDiff,
  publication,
}: {
  publication?: ReactNode
  job?: Job
  previousBuildJob?: Job
  openRun: () => void
  repair: (note: string) => void
  onError: (message: string) => void
  viewPreview: () => void
  viewDiff: () => void
}) {
  const [stopping, setStopping] = useState(false)
  const [logQuery, setLogQuery] = useState('')
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [copied, setCopied] = useState(false)
  const [shotTab, setShotTab] = useState<ShotTabKey>('desktop')
  const [comparingPrev, setComparingPrev] = useState(false)
  const [diffPercent, setDiffPercent] = useState<number | null>(null)
  const [lightbox, setLightbox] = useState<{ src: string; label: string } | null>(null)

  const rawLogs = job ? job.logs.join('\n') : ''
  const parsedLogLines = useMemo(() => {
    if (!rawLogs) return []
    const state: AnsiState = { bold: false, dim: false, italic: false, underline: false, fg: '', bg: '' }
    return rawLogs.split('\n').map((line) => ({
      plain: stripAnsi(line),
      segments: parseAnsiLine(line, state),
    }))
  }, [rawLogs])

  const logNeedle = logQuery.trim().toLowerCase()
  const visibleLogLines = useMemo(
    () =>
      parsedLogLines.filter((l) => {
        if (errorsOnly && !LOG_ERROR_RE.test(l.plain)) return false
        if (logNeedle && !l.plain.toLowerCase().includes(logNeedle)) return false
        return true
      }),
    [parsedLogLines, logNeedle, errorsOnly],
  )

  const currentBuild = job?.result?.build
  const prevBuild = previousBuildJob?.result?.build
  const desktopShot = safeScreenshot(currentBuild?.screenshots?.desktop)
  const mobileShot = safeScreenshot(currentBuild?.screenshots?.mobile)
  const stateShotEntries = useMemo(() => {
    const map = currentBuild?.stateScreenshots
    if (!map) return [] as { key: CaptureState; label: string; src: string }[]
    const out: { key: CaptureState; label: string; src: string }[] = []
    for (const key of ['loading', 'empty', 'error', 'long'] as const) {
      const safe = safeScreenshot(map[key])
      if (safe) out.push({ key, label: STATE_SHOT_LABELS[key], src: safe })
    }
    return out
  }, [currentBuild?.stateScreenshots])

  const availableShots = useMemo(() => {
    const out: { key: ShotTabKey; label: string; src: string }[] = []
    if (desktopShot) out.push({ key: 'desktop', label: '데스크톱 1440×900', src: desktopShot })
    if (mobileShot) out.push({ key: 'mobile', label: '모바일 390×844', src: mobileShot })
    for (const st of stateShotEntries) {
      out.push({ key: st.key, label: `상태 · ${st.label}`, src: st.src })
    }
    return out
  }, [desktopShot, mobileShot, stateShotEntries])

  const activeShot = availableShots.find((s) => s.key === shotTab) ?? availableShots[0]
  const activeShotTab = activeShot?.key ?? 'desktop'
  const activeShotSrc = activeShot?.src

  const prevMatchingShot = useMemo(() => {
    if (!prevBuild || !activeShot) return undefined
    if (activeShot.key === 'desktop') return safeScreenshot(prevBuild.screenshots?.desktop)
    if (activeShot.key === 'mobile') return safeScreenshot(prevBuild.screenshots?.mobile)
    return safeScreenshot(prevBuild.stateScreenshots?.[activeShot.key])
  }, [prevBuild, activeShot])

  useEffect(() => {
    let cancelled = false
    if (!activeShotSrc || !prevMatchingShot) {
      setDiffPercent(null)
      return
    }
    void computePixelDiffPercent(prevMatchingShot, activeShotSrc).then((pct) => {
      if (!cancelled) setDiffPercent(pct)
    })
    return () => {
      cancelled = true
    }
  }, [activeShotSrc, prevMatchingShot])

  if (!job)
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 p-5 text-center text-muted">
        <Terminal size={28} strokeWidth={1.5} className="text-accent mb-2" />
        <strong className="font-semibold text-ink text-[15px]">실행 기록이 없습니다</strong>
        <p className="m-0 max-w-[35ch] break-keep">격리된 작업 사본으로 빌드와 테스트를 확인해 보세요.</p>
        <button type="button" className={btn('secondary', 'sm', 'mt-2')} onClick={openRun}>
          <Play size={15} />
          실행 설정
        </button>
      </div>
    )

  const build = currentBuild
  const problem =
    build?.error ||
    job.error ||
    (job.status === 'unknown' || job.status === 'failed' ? '실행 결과를 확인할 수 없습니다.' : '')
  const failed = (build?.checks ?? []).filter((s) => s.status === 'failed' || s.status === 'unknown')
  const consoleErrors = build?.consoleErrors ?? []
  const brokenImages = build?.brokenImages ?? []
  const a11yViolations = build?.a11yViolations ?? []
  const hasDiagnostics = consoleErrors.length > 0 || brokenImages.length > 0 || a11yViolations.length > 0

  const diagnosticParts: string[] = []
  if (failed.length) {
    diagnosticParts.push('[실패한 검사]', ...failed.map((s) => `- ${s.name}: ${s.detail ?? s.status}`))
  }
  if (consoleErrors.length) {
    diagnosticParts.push(
      `[브라우저 콘솔 오류 (${consoleErrors.length}건)]`,
      ...consoleErrors.slice(0, 10).map((e) => `- ${e}`),
    )
  }
  if (brokenImages.length) {
    diagnosticParts.push(
      `[깨진 이미지 (${brokenImages.length}건)]`,
      ...brokenImages.slice(0, 10).map((src) => `- ${src}`),
    )
  }
  if (a11yViolations.length) {
    diagnosticParts.push(
      `[접근성 위반 (${a11yViolations.length}종)]`,
      ...a11yViolations.slice(0, 12).map((v) => `- [${v.impact}] ${v.id} (${v.count}건): ${v.help}`),
    )
  }

  const retryNote = [
    '다음 빌드 및 브라우저 검증 결과를 참고해 구현을 수정해 주세요.',
    problem,
    ...diagnosticParts,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000)

  async function stop(id: string) {
    setStopping(true)
    try {
      await cancel(id)
    } catch (e) {
      onError(failText(e))
    } finally {
      setStopping(false)
    }
  }

  async function copyLogs() {
    const plainText = visibleLogLines.map((l) => l.plain).join('\n')
    try {
      await navigator.clipboard.writeText(plainText)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      onError('로그를 클립보드에 복사할 수 없습니다.')
    }
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-4 overflow-auto overscroll-contain p-4.5 @max-[500px]:p-3">
      <div className="flex items-center justify-between gap-2.5 min-w-0" role="status">
        <strong className="flex items-center gap-2 min-w-0 text-sm font-semibold text-ink">
          {isActive(job) && <LoaderCircle size={16} className="spin text-accent shrink-0" />}
          {job.cancelRequested && isActive(job)
            ? '중단 확인 중'
            : problem
              ? '결과 확인 필요'
              : messages[job.status]}
        </strong>
        {isActive(job) ? (
          <button
            type="button"
            className={btn('secondary', 'sm')}
            disabled={job.cancelRequested || stopping}
            onClick={() => void stop(job.id)}
          >
            중단 요청
          </button>
        ) : (
          <span className="text-xs text-muted">
            {job.payload.location === 'cloud' ? '클라우드' : '로컬'} ·{' '}
            {new Date(job.createdAt).toLocaleString('ko-KR')}
          </span>
        )}
      </div>

      {problem && (
        <div className="flex flex-col gap-2 min-w-0">
          <p className={ui.noticeError} role="alert">
            {problem}
          </p>
          <div>
            <button
              type="button"
              className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
              onClick={() => repair(retryNote)}
            >
              오류 수정 요청 작성
              <ArrowRight size={15} />
            </button>
          </div>
        </div>
      )}

      {build && (
        <div className="bld-steps divide-y divide-line">
          {build.checks.map((check, i) => {
            const Icon = icons[check.status]
            return (
              <div className={'flex items-start gap-3 py-3 first:pt-0 ' + statusTone[check.status]} key={i}>
                <Icon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="flex-1 min-w-0 font-semibold text-ink [overflow-wrap:anywhere]">
                  {labels[check.name] ?? check.name.replace(/^browser /, '화면 ')}
                  {check.detail && (
                    <small className="block mt-0.5 text-xs font-normal text-muted whitespace-pre-wrap">
                      {check.detail}
                    </small>
                  )}
                </span>
                <strong className="text-xs font-semibold shrink-0">{statuses[check.status]}</strong>
              </div>
            )
          })}
        </div>
      )}

      {/* Structured browser diagnostics */}
      {hasDiagnostics && (
        <div className="rounded-md border border-line bg-panel divide-y divide-line overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-soft">
            <strong className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink">
              <AlertTriangle size={14} className="text-caution shrink-0" />
              브라우저 진단
            </strong>
            {!problem && (
              <button
                type="button"
                className={btn('ghost', 'sm', 'text-link hover:text-link px-2 min-h-7 text-xs')}
                onClick={() => repair(retryNote)}
              >
                오류 수정 요청 작성
                <ArrowRight size={14} />
              </button>
            )}
          </div>

          {consoleErrors.length > 0 && (
            <div className="px-3.5 py-3 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-error">
                  <CircleAlert size={14} />
                  콘솔 오류
                </span>
                <span className={ui.pillBase + ' ' + ui.pillError}>{consoleErrors.length}건</span>
              </div>
              <ul className="m-0 p-0 list-none flex flex-col gap-1 max-h-40 overflow-auto">
                {consoleErrors.map((err, i) => (
                  <li
                    key={i}
                    className="rounded-xs bg-error-bg/70 px-2.5 py-1.5 font-mono text-xs text-error whitespace-pre-wrap [overflow-wrap:anywhere]"
                  >
                    {err}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {brokenImages.length > 0 && (
            <div className="px-3.5 py-3 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-caution">
                  <ImageOff size={14} />
                  깨진 이미지
                </span>
                <span className={ui.pillBase + ' ' + ui.pillCaution}>{brokenImages.length}건</span>
              </div>
              <ul className="m-0 p-0 list-none flex flex-col gap-1 max-h-36 overflow-auto">
                {brokenImages.map((src, i) => (
                  <li
                    key={i}
                    className="rounded-xs bg-caution-bg/70 px-2.5 py-1.5 font-mono text-xs text-caution [overflow-wrap:anywhere]"
                  >
                    {src}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {a11yViolations.length > 0 && (
            <div className="px-3.5 py-3 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <ShieldAlert size={14} className="text-caution" />
                  접근성 위반
                </span>
                <span className={ui.pillBase + ' ' + ui.pillCaution}>{a11yViolations.length}종</span>
              </div>
              <ul className="m-0 p-0 list-none flex flex-col gap-1.5 max-h-48 overflow-auto">
                {a11yViolations.map((v, i) => (
                  <li
                    key={v.id + ':' + i}
                    className="flex items-start justify-between gap-2 rounded-xs border border-line bg-soft px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span
                          className={ui.pillBase + ' ' + impactTone(v.impact) + ' text-[11px] py-0 px-1.5'}
                        >
                          {v.impact}
                        </span>
                        <code className="font-mono font-semibold text-ink">{v.id}</code>
                      </div>
                      <p className="m-0 mt-1 text-body break-keep">{v.help}</p>
                    </div>
                    <span className="shrink-0 font-semibold text-muted tabular-nums">{v.count}건</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Visual verification screenshots */}
      {availableShots.length > 0 && (
        <details open className="rounded-md border border-line bg-panel overflow-hidden">
          <summary className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-soft cursor-pointer font-semibold text-[13px] text-ink list-none">
            <span className="inline-flex items-center gap-1.5">
              <Camera size={14} className="text-muted shrink-0" />
              브라우저 캡처
              {diffPercent !== null && (
                <span
                  className={classNames(
                    ui.pillBase,
                    diffPercent > 1 ? ui.pillCaution : ui.pillGood,
                    'text-[11px] py-0 px-1.5 tabular-nums',
                  )}
                >
                  이전 빌드 대비 픽셀 차이 {diffPercent.toFixed(1)}%
                </span>
              )}
            </span>
            <span className="text-xs font-normal text-muted">{availableShots.length}개 캡처</span>
          </summary>
          <div className="p-3 flex flex-col gap-3 border-t border-line">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {availableShots.length > 1 && (
                <div className={ui.segTrack + ' flex-wrap'} role="group" aria-label="브라우저 캡처 화면 선택">
                  {availableShots.map((shot) => (
                    <button
                      key={shot.key}
                      type="button"
                      className={ui.segItem + ' min-h-7 px-2.5 text-xs'}
                      aria-pressed={activeShotTab === shot.key}
                      onClick={() => setShotTab(shot.key)}
                    >
                      {shot.key === 'desktop' && <Monitor size={13} />}
                      {shot.key === 'mobile' && <Smartphone size={13} />}
                      {shot.label}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-1.5 ml-auto">
                {prevMatchingShot && activeShotSrc && (
                  <button
                    type="button"
                    aria-pressed={comparingPrev}
                    className={btn(
                      'secondary',
                      'sm',
                      'min-h-7 px-2 text-xs aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-link',
                    )}
                    onClick={() => setComparingPrev((v) => !v)}
                  >
                    <Columns2 size={13} />
                    이전 빌드 비교
                  </button>
                )}
                {activeShotSrc && (
                  <button
                    type="button"
                    className={btn('secondary', 'sm', 'min-h-7 px-2 text-xs')}
                    onClick={() =>
                      setLightbox({
                        src: activeShotSrc,
                        label: activeShot?.label ?? '브라우저 캡처',
                      })
                    }
                  >
                    <Maximize2 size={13} />
                    확대
                  </button>
                )}
              </div>
            </div>
            {activeShotSrc && (
              <div className="rounded-sm border border-line bg-soft p-2 flex items-center justify-center overflow-hidden">
                <button
                  type="button"
                  className="p-0 border-0 bg-transparent cursor-zoom-in rounded-xs focus-visible:outline-2 focus-visible:outline-accent"
                  aria-label={`브라우저 캡처 확대 · ${activeShot?.label ?? ''}`}
                  onClick={() =>
                    setLightbox({
                      src: activeShotSrc,
                      label: activeShot?.label ?? '브라우저 캡처',
                    })
                  }
                >
                  <img
                    src={activeShotSrc}
                    alt={`브라우저 캡처 · ${activeShot?.label ?? ''}`}
                    className={classNames(
                      'block max-h-[380px] rounded-xs border border-line bg-white object-contain',
                      activeShotTab === 'mobile' ? 'max-w-[260px]' : 'max-w-full',
                    )}
                  />
                </button>
              </div>
            )}
          </div>
        </details>
      )}
      {comparingPrev && prevMatchingShot && activeShotSrc && (
        <Suspense fallback={<Busy text="비교 도구를 불러오는 중…" />}>
          <ImageWipeCompare
            left={{ label: '이전 빌드', title: '이전 캡처', src: prevMatchingShot }}
            right={{ label: '현재 빌드', title: activeShot?.label ?? '현재 캡처', src: activeShotSrc }}
            close={() => setComparingPrev(false)}
          />
        </Suspense>
      )}
      {lightbox && (
        <Modal title={`브라우저 캡처 · ${lightbox.label}`} wide close={() => setLightbox(null)}>
          <div className="flex items-center justify-center overflow-auto rounded-md border border-line bg-soft p-3 max-h-[75dvh]">
            <img
              src={lightbox.src}
              alt={`브라우저 캡처 확대 · ${lightbox.label}`}
              className="block max-w-full max-h-[70dvh] rounded-xs border border-line bg-white object-contain"
            />
          </div>
        </Modal>
      )}

      {build && (
        <div className="flex items-center justify-end flex-wrap gap-2">
          {!problem && !hasDiagnostics && failed.length > 0 && (
            <button
              type="button"
              className={btn('ghost', 'sm', 'text-link hover:text-link px-2 mr-auto')}
              onClick={() => repair(retryNote)}
            >
              오류 수정 요청 작성
              <ArrowRight size={15} />
            </button>
          )}
          <button
            type="button"
            className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
            onClick={viewDiff}
          >
            변경 {build.changedPaths.length}개<ChevronRight size={15} />
          </button>
          {build.preview && (
            <button type="button" className={btn('secondary', 'sm')} onClick={viewPreview}>
              미리보기
            </button>
          )}
        </div>
      )}

      {publication}

      {rawLogs && (
        <div className="flex flex-col gap-2 min-w-0">
          <div className="flex items-center justify-between flex-wrap gap-2 min-w-0">
            <p className="m-0 font-semibold text-[13px] text-ink">실행 로그</p>
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
              <label className="flex items-center gap-1.5 rounded-xs border border-edge bg-panel px-2 py-1 focus-within:border-accent min-w-[140px]">
                <Search size={13} className="text-muted shrink-0" />
                <input
                  type="search"
                  value={logQuery}
                  aria-label="실행 로그 검색"
                  placeholder="로그 검색…"
                  onChange={(e) => setLogQuery(e.target.value)}
                  className="flex-1 min-w-0 bg-transparent text-xs text-ink placeholder:text-muted/80"
                />
              </label>
              <button
                type="button"
                aria-pressed={errorsOnly}
                className={btn(
                  'secondary',
                  'sm',
                  'min-h-7 px-2 text-xs aria-pressed:border-error aria-pressed:bg-error-bg aria-pressed:text-error',
                )}
                onClick={() => setErrorsOnly((v) => !v)}
              >
                <Filter size={12} />
                오류만
              </button>
              {(logNeedle || errorsOnly) && (
                <span className="text-xs text-muted tabular-nums">
                  {visibleLogLines.length}/{parsedLogLines.length}줄
                </span>
              )}
              <button
                type="button"
                className={btn('secondary', 'sm', 'min-h-7 px-2 text-xs')}
                onClick={() => void copyLogs()}
              >
                {copied ? <Check size={13} className="text-good" /> : <Copy size={13} />}
                {copied ? '복사됨' : '로그 복사'}
              </button>
            </div>
          </div>
          <pre
            className="m-0 max-h-64 overflow-auto rounded-md border border-line bg-soft px-4 py-3 font-mono text-xs leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere]"
            role="region"
            aria-label="실행 로그"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard-focusable for WCAG 2.1
            tabIndex={0}
          >
            {visibleLogLines.length ? (
              visibleLogLines.map((line, lineIdx) => (
                <div key={lineIdx}>
                  {line.segments.length
                    ? line.segments.map((seg, segIdx) =>
                        seg.className ? (
                          <span key={segIdx} className={seg.className}>
                            {seg.text}
                          </span>
                        ) : (
                          <span key={segIdx}>{seg.text}</span>
                        ),
                      )
                    : ' '}
                </div>
              ))
            ) : (
              <span className="font-sans text-muted">일치하는 로그가 없습니다.</span>
            )}
          </pre>
        </div>
      )}
    </div>
  )
}

export function ApplyDialog({
  context,
  job,
  build,
  close,
  onRequest,
}: {
  context: BuildProps
  job: Job
  build: Build
  close: () => void
  onRequest: (p: Payload) => Promise<void>
}) {
  const [selection, choose] = useState<string[]>([])
  const [confirmed, confirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const source = sourceOf(job)
  const deletions = Array.isArray(job.payload.deletePaths) ? job.payload.deletePaths : []
  async function apply() {
    if (!confirmed || busy || !selection.length || !build.canApply) return
    setBusy(true)
    try {
      const via = job.payload.via === 'runner' ? 'runner' : 'server'
      await onRequest({
        ...baseJob(context.state.settings, context.state.active || 'apply', uid(), via),
        kind: 'apply',
        buildId: build.buildId,
        paths: selection,
      })
    } catch (e) {
      setError(failText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="선택한 변경 반영"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="flex flex-col gap-4 min-w-0 text-[13px] text-ink">
        <div className="flex flex-col gap-1 rounded-md border border-line bg-soft px-3.5 py-3 text-xs text-muted">
          <strong className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{source?.ref}</strong>
          <span>검토한 기준 {build.sourceDigest?.slice(0, 10)} · 원본 상태가 다르면 적용이 중단됩니다.</span>
        </div>
        <div className="flex flex-col gap-2 min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <strong className="text-sm font-semibold text-ink">반영할 파일 · {selection.length}개</strong>
            <button
              type="button"
              className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
              disabled={busy || build.changedPaths.length > 180}
              onClick={() => {
                choose(selection.length === build.changedPaths.length ? [] : build.changedPaths)
                confirm(false)
              }}
            >
              {selection.length === build.changedPaths.length ? '선택 해제' : '전체 선택'}
            </button>
          </div>
          <div className="flex flex-col max-h-[min(230px,28dvh)] overflow-auto rounded-md border border-line p-1.5">
            {build.changedPaths.map((p) => (
              <label
                key={p}
                className="flex items-center gap-2 cursor-pointer min-h-9 px-2.5 py-1.5 rounded-xs font-mono text-xs text-ink shrink-0 hover:bg-surface-hover has-[:checked]:bg-accent-soft"
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 accent-accent cursor-pointer"
                  disabled={busy || (!selection.includes(p) && selection.length >= 180)}
                  checked={selection.includes(p)}
                  onChange={(e) => {
                    choose(e.target.checked ? [...selection, p] : selection.filter((k) => p !== k))
                    confirm(false)
                  }}
                />
                <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">{p}</span>
                {deletions.includes(p) && <strong className="text-error text-xs font-semibold">삭제</strong>}
              </label>
            ))}
          </div>
          <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
            이 시점의 변경은 한 번만 적용할 수 있어요. 일부만 반영하면 남은 파일은 다시 검사해 주세요.
          </p>
        </div>
        <label className="flex items-start gap-2.5 break-keep [overflow-wrap:anywhere] leading-relaxed cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-accent cursor-pointer"
            checked={confirmed}
            disabled={!selection.length || busy}
            onChange={(e) => confirm(e.target.checked)}
          />
          <span>선택한 파일을 원본 프로젝트에서 직접 수정하거나 삭제합니다. 변경 내용을 확인했습니다.</span>
        </label>
        {error && (
          <p className={ui.noticeError} role="alert">
            {error}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          <button type="button" className={btn('secondary', 'sm')} disabled={busy} onClick={close}>
            취소
          </button>
          <button
            type="button"
            className={btn('primary', 'sm')}
            disabled={!confirmed || busy || !selection.length}
            onClick={() => void apply()}
          >
            <Check size={15} />
            {selection.length}개 원본에 반영
          </button>
        </div>
      </div>
    </Modal>
  )
}
