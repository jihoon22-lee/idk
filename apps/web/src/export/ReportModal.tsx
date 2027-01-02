import { useRef, useState } from 'react'
import { FileCode2, FileDown, ShieldCheck, Upload, Users } from 'lucide-react'
import {
  idkVotesV1Schema,
  type Artifact,
  type Candidate,
  type IdkVotesV1,
  type Job,
  type Round,
  type Workspace,
} from '@idk/contracts'
import { activeRound, contentOf } from '@idk/engine'
import {
  buildOfflineBallotHtml,
  exportLensRecipe,
  verifyAndMergeVotes,
  type ExternalVoteMergeResult,
} from '@idk/engine/ballot'
import { buildOfflineReportHtml } from '@idk/engine/report'
import { Modal, failText, saveFile } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'

/**
 * Offline PR Decision Report, Serverless Blind Ballot (.idk.ballot.html -> .idk.votes.json),
 * and Lens Recipe (.lensrecipe.json) export/import modal. Lazy-loaded to keep initial Brotli low.
 */
export default function ReportModal({
  title,
  state,
  jobs,
  close,
}: {
  title: string
  state: Workspace
  jobs: Job[]
  close: () => void
}) {
  const [ballotMeta, setBallotMeta] = useState<{
    ballotId: string
    ballotDigest: string
    candidateIds: string[]
  } | null>(null)
  const [mergeResult, setMergeResult] = useState<ExternalVoteMergeResult | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const voteInput = useRef<HTMLInputElement>(null)

  const round: Round | undefined = activeRound(state) ?? state.rounds.at(-1)
  const readyCandidates: Array<{ c: Candidate; a: Artifact }> = (round?.candidates ?? []).flatMap((c) => {
    const a = contentOf(c, jobs)
    return a && !c.rejected ? [{ c, a }] : []
  })

  function exportReport() {
    setError('')
    const { html, filename } = buildOfflineReportHtml(state, jobs, { title })
    saveFile(html, filename, 'text/html;charset=utf-8')
    setNotice(`오프라인 PR 리포트(${filename})를 저장했습니다.`)
  }

  function exportBallot() {
    if (!round || readyCandidates.length < 2) {
      setError('블라인드 투표를 만들려면 현재 회차에 2개 이상의 후보가 필요합니다.')
      return
    }
    setError('')
    const built = buildOfflineBallotHtml(round, readyCandidates)
    setBallotMeta({
      ballotId: built.ballotId,
      ballotDigest: built.ballotDigest,
      candidateIds: built.candidateIds,
    })
    saveFile(built.html, built.filename, 'text/html;charset=utf-8')
    setNotice(`블라인드 투표(${built.filename})를 저장했습니다.`)
  }

  function exportRecipe() {
    const first = readyCandidates.find(({ c }) => c.selected) ?? readyCandidates[0]
    if (!first) {
      setError('레시피로 내보낼 후보가 없습니다.')
      return
    }
    setError('')
    const recipe = exportLensRecipe(state, first.c, first.a, jobs, { title })
    const name = `${title.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 40) || 'idk'}.lensrecipe.json`
    saveFile(JSON.stringify(recipe, null, 2), name, 'application/json')
    setNotice(`Lens 위젯 레시피(${name})를 저장했습니다.`)
  }

  async function importVotes(files: FileList | null) {
    if (!files?.length) return
    if (!ballotMeta) {
      setError('먼저 이 세션에서 투표 파일(.idk.ballot.html)을 생성해 ballotDigest 기준을 설정하세요.')
      return
    }
    setError('')
    try {
      const parsedVotes: IdkVotesV1[] = []
      for (const file of Array.from(files)) {
        const raw = JSON.parse(await file.text())
        const checked = idkVotesV1Schema.safeParse(raw)
        if (!checked.success) throw new Error(`${file.name}: 지원하지 않는 투표 JSON 형식입니다.`)
        parsedVotes.push(checked.data)
      }
      const merged = verifyAndMergeVotes(
        ballotMeta.ballotId,
        ballotMeta.ballotDigest,
        ballotMeta.candidateIds,
        parsedVotes,
      )
      setMergeResult(merged)
      setNotice(
        `외부 투표 ${merged.accepted.length}건 집계됨 (제외 ${merged.rejected.length}건). 개인 선택은 덮어쓰지 않습니다.`,
      )
    } catch (err) {
      setError(failText(err))
    }
  }

  return (
    <Modal
      title="리포트 · 외부 투표 · 레시피"
      description="개인 작업 공간을 유지한 채 오프라인 PR 증빙, 블라인드 투표, Lens 위젯 레시피를 주고받습니다."
      close={close}
    >
      <div className="flex flex-col gap-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" className={btn('secondary', 'md', 'justify-start')} onClick={exportReport}>
            <ShieldCheck size={16} className="text-accent" />
            PR 결정 리포트 (.idk.report.html)
          </button>
          <button type="button" className={btn('secondary', 'md', 'justify-start')} onClick={exportRecipe}>
            <FileCode2 size={16} className="text-accent" />
            Lens 레시피 (.lensrecipe.json)
          </button>
        </div>

        <div className="rounded-md border border-line bg-soft p-3.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-ink">
            <Users size={14} className="text-accent" />
            서버리스 블라인드 투표
          </div>
          <p className="mt-1 leading-relaxed text-muted">
            모델명·경로·티켓을 제거한 단일 HTML 투표지를 배포하고, 돌려받은 <code>.idk.votes.json</code>을
            별도 Bradley-Terry 집계로 확인합니다. 내 개인 비교 기록은 절대 덮어쓰지 않습니다.
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button type="button" className={btn('primary', 'sm')} onClick={exportBallot}>
              <FileDown size={14} />
              투표지(.idk.ballot.html) 저장
            </button>
            <button
              type="button"
              className={btn('secondary', 'sm')}
              onClick={() => voteInput.current?.click()}
            >
              <Upload size={14} />
              투표 결과(.idk.votes.json) 가져오기
            </button>
            <input
              ref={voteInput}
              type="file"
              accept=".json"
              multiple
              hidden
              onChange={(e) => {
                void importVotes(e.target.files)
                e.target.value = ''
              }}
            />
          </div>
          {ballotMeta && (
            <p className="mt-2 font-mono text-[11px] text-muted">
              ballotId: {ballotMeta.ballotId} · digest: {ballotMeta.ballotDigest.slice(0, 12)}…
            </p>
          )}
          {mergeResult && (
            <div className="mt-2.5 rounded-sm border border-line bg-panel p-2.5">
              <strong className="text-xs font-semibold text-ink">
                외부 집계 (수락 {mergeResult.accepted.length}건 · 거절 {mergeResult.rejected.length}건)
              </strong>
              <ul className="mt-1.5 space-y-1 text-[11px] text-body">
                {mergeResult.aggregate.map((s) => (
                  <li key={s.id} className="tabular-nums">
                    {s.id.slice(0, 8)} · 평점 {s.rating.toFixed(1)} ({s.wins}승 {s.ties}동시 {s.losses}패)
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {notice && (
          <p role="status" className={ui.noticeGood}>
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className={ui.noticeError}>
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
