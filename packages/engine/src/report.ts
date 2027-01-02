import { redactSensitive, type Job, type Workspace } from '@idk/contracts/lite'
import { reviewScores } from './match.ts'
import { sha256Base64 } from './sha256.ts'

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g
const LOCAL_PATH_RE = /(?:\/(?:home|Users|root|tmp|var|opt|etc)\/[^\s"'<>)]+|[A-Za-z]:\\[^\s"'<>)]+)/g
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

function sanitizeForReport(raw: string, maxLen = 800): string {
  return redactSensitive(raw, { maxInputLength: maxLen, stripControls: true })
    .replace(EMAIL_RE, '[email]')
    .replace(LOCAL_PATH_RE, '[path]')
    .replace(UUID_RE, '[id]')
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderDagSvg(state: Workspace): string {
  const rounds = state.rounds.slice(0, 12)
  const colWidth = 170
  const rowHeight = 64
  const maxRows = Math.max(1, ...rounds.map((r) => Math.min(6, r.candidates.length)))
  const width = Math.max(320, rounds.length * colWidth + 40)
  const height = Math.max(120, maxRows * rowHeight + 60)

  const coords = new Map<string, { x: number; y: number }>()
  const nodes: string[] = []
  const edges: string[] = []

  rounds.forEach((r, ri) => {
    const x = 30 + ri * colWidth
    nodes.push(`<text x="${x}" y="22" font-size="11" font-weight="600" fill="#5e5a6d">${ri + 1}차</text>`)
    r.candidates.slice(0, 6).forEach((c, ci) => {
      const y = 40 + ci * rowHeight
      coords.set(c.id, { x, y })
      const fill = c.selected ? '#ece6ff' : c.rejected ? '#f3f2f6' : '#ffffff'
      const stroke = c.selected ? '#6442dc' : c.rejected ? '#cbc7d8' : '#b7b2c9'
      const label = escapeHtml(sanitizeForReport(c.angle || `후보 ${ci + 1}`, 22))
      nodes.push(
        `<rect x="${x}" y="${y}" width="136" height="42" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${c.selected ? 2 : 1}"/>`,
        `<text x="${x + 10}" y="${y + 25}" font-size="11" fill="#1f1e29">${label}</text>`,
      )
      for (const pid of r.parents.slice(0, 2)) {
        const p = coords.get(pid)
        if (!p) continue
        edges.push(
          `<path d="M ${p.x + 136} ${p.y + 21} C ${p.x + 154} ${p.y + 21}, ${x - 18} ${y + 21}, ${x} ${y + 21}" fill="none" stroke="#9e97b8" stroke-width="1.2"/>`,
        )
      }
    })
  })

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" style="max-height:360px;background:#faf9fd;border:1px solid #e4e1ef;border-radius:10px" role="img" aria-label="탐색 DAG 요약">${edges.join('')}${nodes.join('')}</svg>`
}

export type OfflineReportResult = {
  html: string
  cspHash: string
  filename: string
}

/**
 * Generate a single-file offline PR decision report (.idk.report.html) with a strict
 * SHA-256 hash-pinned CSP. Strips secrets, emails, local paths, UUID tickets, chat logs,
 * and pending/dismissed AI hypotheses.
 */
export function buildOfflineReportHtml(
  state: Workspace,
  jobs: Job[],
  opts: { title?: string; createdAt?: string } = {},
): OfflineReportResult {
  const title = escapeHtml(sanitizeForReport(opts.title ?? 'idk 탐색 의사결정 리포트', 160))
  const createdAt = escapeHtml(opts.createdAt ?? new Date().toISOString())
  const jobById = new Map(jobs.map((j) => [j.id, j]))

  const userDecisions = state.decisions.map((d) => sanitizeForReport(d, 400))
  const approvedHypotheses = (state.hypotheses ?? [])
    .filter((h) => h.status === 'accepted_round' || h.status === 'promoted_long_term')
    .map((h) => ({ status: h.status, text: sanitizeForReport(h.statement, 300) }))
  const pins = state.pins.map((p) => `${sanitizeForReport(p.label, 80)}: ${sanitizeForReport(p.value, 300)}`)
  const excluded = state.rounds.flatMap((r, ri) =>
    r.candidates
      .filter((c) => c.rejected)
      .map(
        (c) =>
          `${ri + 1}차 · ${sanitizeForReport(c.angle, 120)}${c.notes ? ` (${sanitizeForReport(c.notes, 180)})` : ''}`,
      ),
  )

  // Pairwise Bradley-Terry evidence rows
  const btRows: string[] = []
  state.rounds.forEach((r, ri) => {
    if (!r.pairReview?.answers.length) return
    const scores = reviewScores(r.pairReview)
    for (const sc of scores) {
      const cand = r.candidates.find((c) => c.id === sc.id)
      const label = escapeHtml(sanitizeForReport(cand?.angle ?? sc.id, 80))
      const ci = sc.ciWidth !== undefined ? `±${(sc.ciWidth / 2).toFixed(1)}` : '—'
      btRows.push(
        `<tr><td>${ri + 1}차</td><td>${label}</td><td>${sc.rating.toFixed(1)}</td><td>${ci}</td><td>${sc.wins}승 ${sc.ties}동시 ${sc.losses}패</td></tr>`,
      )
    }
  })

  // Eval gate summary rows (no raw logs or secrets)
  const evalRows: string[] = []
  state.rounds.forEach((r, ri) => {
    r.candidates.forEach((c) => {
      const build = c.buildTicket ? jobById.get(c.buildTicket)?.result?.build : undefined
      if (!build?.evalGate) return
      const secFail = (build.evalGate.securityChecks ?? []).filter((ch) => ch.status === 'failed').length
      const acc = build.evalGate.acceptanceResults ?? []
      const accPass = acc.filter((a) => a.status === 'passed').length
      const a11yCount = build.a11yViolations?.length ?? 0
      const label = escapeHtml(sanitizeForReport(c.angle, 80))
      evalRows.push(
        `<tr><td>${ri + 1}차</td><td>${label}</td><td>${secFail > 0 ? `주의 ${secFail}건` : '통과'}</td><td>${acc.length ? `${accPass}/${acc.length}` : '—'}</td><td>${a11yCount}건</td><td>${build.evalGate.vitals?.domNodes ?? '—'}</td></tr>`,
      )
    })
  })

  const inlineScript = `document.querySelectorAll('[data-toggle]').forEach(function(btn){btn.addEventListener('click',function(){var el=document.getElementById(btn.getAttribute('data-toggle'));if(el)el.hidden=!el.hidden;});});`
  const cspHash = sha256Base64(inlineScript)
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'sha256-${cspHash}'`

  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;max-width:960px;margin:0 auto;padding:24px;color:#1f1e29;background:#fff;line-height:1.55}
h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:24px 0 8px;border-bottom:1px solid #e4e1ef;padding-bottom:4px}
.meta{font-size:12px;color:#5e5a6d;margin-bottom:18px}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:#ece6ff;color:#4f32b8}
ul{margin:6px 0;padding-left:20px}li{margin:4px 0;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #e4e1ef;padding:6px 8px;text-align:left}th{background:#f7f6fb}
button{padding:4px 10px;border:1px solid #c9c4db;border-radius:6px;background:#fff;font-size:12px;cursor:pointer}
</style>
</head>
<body>
<h1>${title}</h1>
<p class="meta">생성 시각: ${createdAt} · <span class="badge">오프라인 PR 결정 리포트</span> · 비밀값·이메일·로컬 경로·대화 기록·미승인 AI 가설 제외됨</p>
<h2>탐색 계보 (DAG)</h2>
${renderDagSvg(state)}
<h2>확정된 사용자 결정 (${userDecisions.length})</h2>
${userDecisions.length ? `<ul>${userDecisions.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>` : '<p class="meta">기록된 결정이 없습니다.</p>'}
<h2>고정 조건 (${pins.length})</h2>
${pins.length ? `<ul>${pins.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>` : '<p class="meta">고정된 조건이 없습니다.</p>'}
<h2>제외된 방향 (${excluded.length})</h2>
${excluded.length ? `<ul>${excluded.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : '<p class="meta">제외된 방향이 없습니다.</p>'}
${approvedHypotheses.length ? `<h2>사용자가 승인한 가설 (${approvedHypotheses.length})</h2><ul>${approvedHypotheses.map((h) => `<li><span class="badge">${h.status === 'promoted_long_term' ? '장기 승격' : '회차 적용'}</span> ${escapeHtml(h.text)}</li>`).join('')}</ul>` : ''}
<h2>Bradley-Terry 비교 근거</h2>
${btRows.length ? `<table><thead><tr><th>회차</th><th>후보</th><th>평점</th><th>95% CI</th><th>전적</th></tr></thead><tbody>${btRows.join('')}</tbody></table>` : '<p class="meta">완료된 둘씩 고르기 기록이 없습니다.</p>'}
<h2>Eval Gate / 접근성 요약</h2>
${evalRows.length ? `<table><thead><tr><th>회차</th><th>후보</th><th>보안</th><th>수용 기준</th><th>a11y 이슈</th><th>DOM 노드</th></tr></thead><tbody>${evalRows.join('')}</tbody></table>` : '<p class="meta">실행된 Eval Gate 기록이 없습니다.</p>'}
<p style="margin-top:24px"><button type="button" data-toggle="report-note">보안·제외 범위 안내 보기</button></p>
<div id="report-note" hidden class="meta">이 문서는 네트워크 요청 없이 단독으로 열리며, 스크립트는 SHA-256 해시가 일치하는 토글 코드만 실행됩니다.</div>
<script>${inlineScript}</script>
</body>
</html>`

  const slug = (opts.title ?? 'idk-decision')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return {
    html,
    cspHash,
    filename: `${slug || 'idk-decision'}.idk.report.html`,
  }
}
