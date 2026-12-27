import { useEffect, useState } from 'react'
import { BookmarkPlus, History, RotateCcw, Trash2, Layers, Save, LoaderCircle } from 'lucide-react'
import type { Checkpoint } from '@idk/contracts'
import { isActive } from '@idk/contracts'
import { useApp } from './state.tsx'
import { Busy, Empty, IconButton, Modal, failText } from './common.tsx'
import { checkpoints, removePoint, savePoint } from './api.ts'

const kinds = { manual: '직접 저장', automatic: '복원 전', recovery: '복구 사본' }
export default function Checkpoints() {
  const app = useApp()
  const p = app.project!
  const [list, refresh] = useState<Checkpoint[]>()
  const [name, setName] = useState('')
  const [selected, pick] = useState<{ op: 'restore' | 'delete'; point: Checkpoint }>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const canWrite = !app.saving && !app.unsaved && !busy
  const running = app.jobs.some(isActive)
  useEffect(() => {
    let active = true
    void checkpoints(p.id)
      .then((r) => {
        if (active) refresh(r.items)
      })
      .catch((e) => {
        if (active) fail(failText(e))
      })
    return () => {
      active = false
    }
  }, [p.id])
  async function run(action: () => Promise<void>) {
    if (busy) return
    wait(true)
    fail('')
    try {
      await action()
    } catch (e) {
      fail(failText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="저장 지점"
      description="탐색과 결정을 원하는 시점에 묶어 두세요. 모델을 다시 호출하거나 원본 코드를 바꾸지 않습니다."
      close={() => {
        if (!busy) app.show(undefined)
      }}
    >
      <div className="checkpoint-list">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!canWrite || !name.trim()) return
            void run(async () => {
              const item = await savePoint(p, name.trim())
              refresh((items) => [item, ...(items ?? [])])
              setName('')
            })
          }}
        >
          <label className="field">
            지금 상태 저장
            <input
              required
              value={name}
              maxLength={90}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: 첫 화면 확정 전"
            />
          </label>
          <button className="primary" disabled={!list || !name.trim() || !canWrite || list.length >= 32}>
            <BookmarkPlus size={16} />
            저장
          </button>
        </form>
        <div className="checkpoint-limit">
          <span>
            현재 버전 {p.revision} · 탐색 {p.state.rounds.length}회
          </span>
          <span>{list?.length ?? 0} / 32</span>
        </div>
        {running && <p className="notice">진행 중인 실행이 끝나면 복원할 수 있습니다.</p>}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {!list && !error ? (
          <Busy />
        ) : list?.length === 0 ? (
          <Empty
            icon={<History />}
            title="아직 저장 지점이 없습니다."
            description="다른 방향을 시도하기 전에 현재 상태를 남겨 두세요."
          />
        ) : null}
        {list?.map((item) => (
          <div key={item.id} className="checkpoint-item">
            <div className="checkpoint-row">
              <span className={'checkpoint-icon ' + item.kind}>
                {item.kind === 'automatic' ? (
                  <History size={17} />
                ) : item.kind === 'recovery' ? (
                  <Save size={17} />
                ) : (
                  <Layers size={17} />
                )}
              </span>
              <div className="checkpoint-info">
                <strong>{item.name}</strong>
                <small>
                  {kinds[item.kind]} · {item.rounds}회 ·{' '}
                  {new Date(item.createdAt).toLocaleString('ko-KR', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                </small>
              </div>
              <button
                type="button"
                className="secondary small"
                disabled={!canWrite || running || list.length >= 32}
                onClick={() => pick({ point: item, op: 'restore' })}
              >
                복원
              </button>
              <IconButton
                label={item.name + ' 저장 지점 삭제'}
                disabled={busy}
                onClick={() => pick({ point: item, op: 'delete' })}
              >
                <Trash2 size={16} />
              </IconButton>
            </div>
            {selected?.point.id === item.id && (
              <div className="checkpoint-confirm">
                <p>
                  {selected.op === 'restore'
                    ? '현재 상태를 자동으로 보관하고 선택한 시점으로 돌아갑니다. 실행 내역과 첨부 보관함은 유지됩니다.'
                    : '이 저장 지점을 영구 삭제합니다. 현재 프로젝트와 다른 지점은 유지됩니다.'}
                </p>
                <div className="row end">
                  <button
                    type="button"
                    className="ghost small"
                    disabled={busy}
                    onClick={() => pick(undefined)}
                  >
                    취소
                  </button>
                  <button
                    className={'primary small' + (selected.op === 'delete' ? ' danger-fill' : '')}
                    type="button"
                    disabled={busy || (selected.op === 'restore' && (running || !canWrite))}
                    onClick={() =>
                      void run(async () => {
                        if (selected.op === 'delete') {
                          await removePoint(p.id, item.id)
                          refresh((rows) => rows?.filter((v) => v.id !== item.id))
                        } else await app.restorePoint(item.id)
                        pick(undefined)
                      })
                    }
                  >
                    {busy ? (
                      <LoaderCircle className="spin" size={14} />
                    ) : selected.op === 'restore' ? (
                      <RotateCcw size={14} />
                    ) : null}
                    {selected.op === 'restore' ? '이 시점으로 복원' : '영구 삭제'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
        {list && list.length >= 32 && (
          <p className="notice">새 저장 지점과 복원 전 사본을 만들려면 기존 지점을 하나 정리하세요.</p>
        )}
      </div>
    </Modal>
  )
}
