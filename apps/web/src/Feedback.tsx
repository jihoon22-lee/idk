import { useState } from 'react'
import { Check, ChevronRight, FileCode2, FileSearch, FlaskConical } from 'lucide-react'
import { contentOf, now, pendingImpact, runFor } from '@idk/engine'
import type { Candidate } from '@idk/contracts'
import { Modal, Switch, clean } from './common.tsx'
import { useApp } from './state.tsx'
import { api } from './api.ts'

type Props = { c: Candidate; close: () => void }

export function Evaluation({ c, close }: Props) {
  const app = useApp()
  const s = app.project!.state
  const saved = s.evaluations?.find((e) => e.candidateId === c.id)
  const [useful, good] = useState(saved?.useful ?? false)
  const [surprised, discover] = useState(saved?.unexpected ?? false)
  const [note, change] = useState(saved?.note ?? '')
  const [busy, wait] = useState(false)
  const artifact = contentOf(c, app.jobs)!
  return (
    <Modal
      title="이 결과를 돌아보기"
      description="내 프로젝트에만 남습니다. 선호로 사용하려면 별도로 저장하세요."
      close={close}
    >
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault()
          wait(true)
          app.safe(async () => {
            try {
              await app.update((s) => ({
                ...s,
                evaluations: [
                  ...(s.evaluations ?? []).filter((v) => v.candidateId !== c.id),
                  { candidateId: c.id, at: now(), note: note.trim(), useful, unexpected: surprised },
                ],
              }))
              close()
            } finally {
              wait(false)
            }
          })
        }}
      >
        <b className="font-semibold text-ink">{artifact.title}</b>
        <Switch label="실제로 사용할 만한 결과예요" checked={useful} onChange={good} />
        <Switch label="예상하지 못한 좋은 방향을 발견했어요" checked={surprised} onChange={discover} />
        <label className="field">
          다시 열었을 때 기억할 점
          <textarea
            maxLength={3000}
            rows={3}
            value={note}
            onChange={(e) => change(e.target.value)}
            placeholder="좋았던 부분이나 다음에 수정할 점"
          />
        </label>
        <div className="row">
          {saved ? (
            <button
              className="ghost danger"
              type="button"
              onClick={() =>
                app.safe(async () => {
                  await app.update({ evaluations: s.evaluations?.filter((v) => v.candidateId !== c.id) })
                  close()
                })
              }
            >
              평가 삭제
            </button>
          ) : (
            <span />
          )}
          <button type="submit" disabled={busy} className="primary">
            평가 저장
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Remember({ initial, close }: { initial: string; close: () => void }) {
  const app = useApp()
  const [value, set] = useState(initial.slice(0, 500))
  const [busy, wait] = useState(false)
  const active = app.project?.state.settings.autoPersonalize
  return (
    <Modal
      title="개인 선호로 저장"
      description="다른 프로젝트에서 ‘내가 승인한 선호 사용’을 켠 경우에만 활용합니다. 설정에서 수정하거나 삭제할 수 있습니다."
      close={close}
    >
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault()
          app.safe(async () => {
            if (!app.signed) {
              close()
              app.show('login')
              return
            }
            wait(true)
            try {
              const saved = await api<{ items: string[] }>('preferences', 'PUT', {
                items: [...new Set([...app.preferences, value.trim()])],
              })
              app.setPreferences(saved.items)
              if (active) await app.update({ context: saved.items })
              close()
              app.notify('내 선호에 저장했습니다.')
            } finally {
              wait(false)
            }
          })
        }}
      >
        <label className="field">
          다음에도 적용할 내용
          <textarea rows={4} required maxLength={500} value={value} onChange={(e) => set(e.target.value)} />
        </label>
        <button type="submit" disabled={busy || !value.trim()} className="primary">
          <Check size={16} />내 선호에 저장
        </button>
      </form>
    </Modal>
  )
}

export function Impact({
  c,
  go,
  close,
}: {
  c: Candidate
  go: (roundId: string, id?: string) => void
  close: () => void
}) {
  const app = useApp()
  const s = app.project!.state
  const linked = pendingImpact(s, c.id)
  const related = s.rounds.filter((r) => linked.includes(r.id))
  return (
    <Modal
      title="변경 영향"
      wide
      close={close}
      description="이 결과를 바탕으로 만든 버전과 검증 기록입니다. 검토할 범위를 보여주며 새 버전에서는 관련 검사를 다시 실행해야 합니다."
    >
      <div className="form-stack">
        <div className="notice">
          <strong className="text-ink">{contentOf(c, app.jobs)?.title}</strong>에서 이어진 탐색{' '}
          {linked.length}개
        </div>
        {related.map((r) => (
          <div key={r.id} className="space-y-2">
            <h3 className="sub">
              {s.rounds.indexOf(r) + 1}차 · {clean(r.change || r.goal, 90)}
            </h3>
            {r.candidates.map((v) => {
              const a = contentOf(v, app.jobs)
              const build = runFor(app.jobs, v.buildTicket)
              const files = [
                ...new Set([...Object.keys(a?.files ?? {}), ...(build?.result?.build?.changedPaths ?? [])]),
              ]
              const tests = files.filter((path) => /(?:^|[/.])(?:tests?|spec)(?:[/.]|$)/i.test(path))
              const runs = build?.result?.build?.checks ?? []
              return (
                <button
                  type="button"
                  className="impact-link transition-colors hover:border-edge-strong"
                  key={v.id}
                  onClick={() => {
                    close()
                    go(r.id, v.id)
                  }}
                >
                  <strong>{a?.title ?? v.angle}</strong>
                  <ChevronRight size={16} />
                  {!!files.length && (
                    <span>
                      <FileCode2 size={14} />
                      {clean(files.join(' · '), 220)}
                    </span>
                  )}
                  {!!tests.length && (
                    <span>
                      <FlaskConical size={14} />
                      연결된 테스트　{clean(tests.join(' · '), 180)}
                    </span>
                  )}
                  {!!a?.checks?.length && (
                    <span>
                      <FileSearch size={14} />
                      화면 검사　{a.checks.map((x) => x.selector).join(' · ')}
                    </span>
                  )}
                  {runs.length > 0 ? (
                    <small>이전 실행 {runs.map((k) => k.name + ' ' + k.status).join(' · ')}</small>
                  ) : files.length > 0 ? (
                    <small>실행 기록 없음</small>
                  ) : null}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </Modal>
  )
}
