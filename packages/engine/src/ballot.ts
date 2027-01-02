import type {
  Artifact,
  Candidate,
  IdkClipV1,
  IdkVotesV1,
  Job,
  LensRecipeV1,
  PairResponse,
  Round,
  Workspace,
} from '@idk/contracts/lite'
import { newReview, pairOrder, reviewScores } from './match.ts'
import { sha256Base64, sha256Hex } from './sha256.ts'

export type BlindBallotCandidate = {
  id: string
  slot: string
  title: string
  summary: string
  markdown: string
}

export type OfflineBallotResult = {
  html: string
  ballotId: string
  ballotDigest: string
  candidateIds: string[]
  filename: string
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Deterministic Fisher-Yates shuffle seeded by ballotId hash (browser- & Node-safe). */
function seededShuffle<T>(items: T[], seedStr: string): T[] {
  const arr = [...items]
  let seed = Number.parseInt(sha256Hex(seedStr).slice(0, 8), 16) >>> 0
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 0x1_0000_0000
  }
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j]!, arr[i]!]
  }
  return arr
}

/**
 * Generate a serverless offline blind voting ballot (.idk.ballot.html).
 * Strictly strips route, model, ticket, buildTicket, appliedTicket, evaluation,
 * decisions, and notes so voters only see anonymized candidate content.
 */
export function buildOfflineBallotHtml(
  round: Round,
  candidates: Array<{ c: Candidate; a: Artifact }>,
  opts: { ballotId?: string; createdAt?: string } = {},
): OfflineBallotResult {
  const ballotId =
    opts.ballotId ?? `ballot-${sha256Hex(round.id + (opts.createdAt ?? Date.now())).slice(0, 12)}`
  const shuffled = seededShuffle(candidates, ballotId).slice(0, 16)
  const sanitized: BlindBallotCandidate[] = shuffled.map(({ c, a }, idx) => ({
    id: c.id,
    slot: String.fromCharCode(65 + idx),
    title: a.title.slice(0, 200),
    summary: a.summary.slice(0, 400),
    markdown: a.markdown.slice(0, 12_000),
  }))

  const candidateIds = sanitized.map((c) => c.id)
  const canonicalPayload = JSON.stringify({
    ballotId,
    goal: round.goal,
    candidateIds,
    items: sanitized.map((c) => ({ id: c.id, title: c.title })),
  })
  const ballotDigest = sha256Hex(canonicalPayload)
  const pairs = pairOrder(candidateIds)

  const embeddedData = JSON.stringify({
    ballotId,
    ballotDigest,
    goal: round.goal,
    candidates: sanitized,
    pairs,
  }).replace(/<\/script/gi, '<\\/script')

  const inlineScript = `const DATA=${embeddedData};let idx=0;const answers=[];const root=document.getElementById('app');function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}function find(id){return DATA.candidates.find(c=>c.id===id);}function download(){const alias=(document.getElementById('alias')?.value||'').trim()||'anon';const out={kind:'idk.votes',version:1,ballotId:DATA.ballotId,ballotDigest:DATA.ballotDigest,voterAlias:alias,submittedAt:new Date().toISOString(),answers};const blob=new Blob([JSON.stringify(out,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=DATA.ballotId+'.idk.votes.json';a.click();}function render(){if(idx>=DATA.pairs.length){root.innerHTML='<h2>투표가 완료되었습니다</h2><p>'+answers.length+'개 비교 결과를 JSON 파일로 저장해 공유하세요.</p><label>별칭 <input id="alias" placeholder="예: reviewer-1" maxlength="60"></label> <button id="dl">투표 파일(.idk.votes.json) 저장</button>';document.getElementById('dl').addEventListener('click',download);return;}const [lid,rid]=DATA.pairs[idx];const l=find(lid),r=find(rid);root.innerHTML='<p class="meta">블라인드 비교 '+(idx+1)+' / '+DATA.pairs.length+'</p><div class="grid"><article><h3>'+esc(l.slot)+' · '+esc(l.title)+'</h3><p>'+esc(l.summary)+'</p><pre>'+esc(l.markdown.slice(0,2000))+'</pre></article><article><h3>'+esc(r.slot)+' · '+esc(r.title)+'</h3><p>'+esc(r.summary)+'</p><pre>'+esc(r.markdown.slice(0,2000))+'</pre></article></div><div class="actions"><button data-c="left">왼쪽 선택</button><button data-c="both">둘 다 좋음</button><button data-c="neither">둘 다 아님</button><button data-c="skip">보류</button><button data-c="right">오른쪽 선택</button></div>';root.querySelectorAll('[data-c]').forEach(b=>b.addEventListener('click',()=>{answers.push({choice:b.getAttribute('data-c'),note:'',leftId:lid,rightId:rid});idx++;render();}));}render();`

  const cspHash = sha256Base64(inlineScript)
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${cspHash}'`

  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>idk 블라인드 투표</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;max-width:980px;margin:0 auto;padding:24px;color:#1f1e29;background:#fff}
.meta{font-size:12px;color:#5e5a6d}.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:12px 0}
article{border:1px solid #d7d2e5;border-radius:10px;padding:12px;background:#faf9fd}
pre{white-space:pre-wrap;font-size:12px;max-height:280px;overflow:auto;margin:8px 0 0}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
button{padding:8px 14px;border-radius:8px;border:1px solid #c9c4db;background:#fff;cursor:pointer;font-weight:600}
</style>
</head>
<body>
<h1>블라인드 비교 투표</h1>
<p class="meta">목표: ${escapeHtml(round.goal)} · 모델명·경로·티켓·기존 평가 정보는 제거되어 있습니다.</p>
<div id="app"></div>
<script>${inlineScript}</script>
</body>
</html>`

  return {
    html,
    ballotId,
    ballotDigest,
    candidateIds,
    filename: `${ballotId}.idk.ballot.html`,
  }
}

export type ExternalVoteMergeResult = {
  accepted: IdkVotesV1[]
  rejected: Array<{ voterAlias: string; reason: string }>
  aggregate: ReturnType<typeof reviewScores>
}

/**
 * Validate and aggregate external .idk.votes.json files strictly by ballotId and ballotDigest.
 * Never mutates the owner's personal PairReview!
 */
export function verifyAndMergeVotes(
  expectedBallotId: string,
  expectedDigest: string,
  candidateIds: string[],
  voteFiles: IdkVotesV1[],
): ExternalVoteMergeResult {
  const validSet = new Set(candidateIds)
  const accepted: IdkVotesV1[] = []
  const rejected: Array<{ voterAlias: string; reason: string }> = []
  const combinedAnswers: PairResponse[] = []

  for (const file of voteFiles) {
    const alias = file.voterAlias ?? 'anon'
    if (file.kind !== 'idk.votes' || file.version !== 1) {
      rejected.push({ voterAlias: alias, reason: '지원하지 않는 투표 파일 형식' })
      continue
    }
    if (file.ballotId !== expectedBallotId || file.ballotDigest !== expectedDigest) {
      rejected.push({ voterAlias: alias, reason: 'ballotId 또는 ballotDigest 불일치' })
      continue
    }
    const validAnswers = file.answers.filter(
      (a) =>
        a.leftId && a.rightId && validSet.has(a.leftId) && validSet.has(a.rightId) && a.leftId !== a.rightId,
    )
    if (!validAnswers.length) {
      rejected.push({ voterAlias: alias, reason: '유효한 비교 응답 없음' })
      continue
    }
    accepted.push({ ...file, answers: validAnswers })
    combinedAnswers.push(...validAnswers)
  }

  const base = newReview(candidateIds)
  const aggregate = reviewScores({ ...base, answers: combinedAnswers })
  return { accepted, rejected, aggregate }
}

/**
 * Export a verified UI/monitoring candidate as a live Lens widget recipe (.lensrecipe.json).
 * Strictly emits ZERO static dataset dumps and ZERO secrets.
 */
export function exportLensRecipe(
  state: Workspace,
  candidate: Candidate,
  artifact: Artifact,
  _jobs: Job[] = [],
  opts: { title?: string; createdAt?: string } = {},
): LensRecipeV1 {
  const title = (opts.title ?? artifact.title ?? 'idk 위젯 레시피').slice(0, 200)
  const refId = `idk_${sha256Hex(candidate.id).slice(0, 10)}`
  const sourceUrl = artifact.sources.find((s) => /^https?:\/\//i.test(s.url))?.url
  const hasJsonUrl = sourceUrl ? /\.json(?:$|\?)/i.test(sourceUrl) : false

  return {
    kind: 'lens.recipe',
    version: 1,
    sourceApp: 'idk',
    meta: {
      title,
      ...(artifact.summary ? { description: artifact.summary.slice(0, 500) } : {}),
      createdAt: opts.createdAt ?? new Date().toISOString(),
      minLensVersion: '0.4.0',
    },
    placeholders: {
      TARGET_URL: sourceUrl ?? 'https://example.com/status.json',
    },
    widgets: [
      {
        refId,
        name: artifact.title.slice(0, 160) || title.slice(0, 160),
        source: hasJsonUrl ? 'json' : 'web',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: lens.recipe placeholder syntax
        urlTemplate: '${TARGET_URL}',
        interval: 300,
        ...(state.pins.length ? { rule: { hint: state.pins[0]!.label.slice(0, 120) } } : {}),
      },
    ],
  }
}

export type ImportedIdkClip = {
  title: string
  goal?: string
  intent?: string
  targetMode: 'direct' | 'new_round'
  items: Array<{ label: string; dataUrl: string }>
  diffSpec?: Record<string, unknown>
}

/** Convert a validated idk.clip v1 payload from `ici` into Direct Compare image drafts. */
export function normalizeIdkClip(clip: IdkClipV1): ImportedIdkClip {
  return {
    title: clip.title.slice(0, 150),
    goal: clip.goal,
    intent: clip.intent,
    targetMode: clip.targetMode,
    items: clip.items.slice(0, 6).map((item) => ({
      label: item.label.slice(0, 100),
      dataUrl: `data:${item.mimeType};base64,${item.dataBase64}`,
    })),
    ...(clip.diffSpec ? { diffSpec: clip.diffSpec } : {}),
  }
}
