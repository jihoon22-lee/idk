import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  FileArchive,
  FileDown,
  FileJson,
  FileText,
  ArrowDownToLine,
  FolderOpen,
  Layers,
} from 'lucide-react'
import type { Artifact, Job, Project } from '@idk/contracts'
import { isActive } from '@idk/contracts'
import { runFor } from '@idk/engine'
import {
  exportRounds,
  fileLimit,
  readProjectFile,
  writeProjectFile,
  type FileScope,
} from '@idk/engine/portable'
import { api, jobs as fullHistory } from './api.ts'
import { Modal, failText, saveFile } from './common.tsx'
import { useApp } from './state.tsx'
import './project-file.css'

async function gather(project: Project, jobs: Job[], scope: FileScope, signal: AbortSignal) {
  const results = new Map<string, Artifact>()
  const rounds = exportRounds(project.state, scope)
  const tickets = new Set(
    rounds.flatMap((r) => r.candidates.flatMap((c) => (!c.content && c.ticket ? [c.ticket] : []))),
  )
  let total = 0
  for (const ticket of tickets) {
    const run = runFor(jobs, ticket)
    if (!run || run.projectId !== project.id)
      throw new Error('가져오지 못한 실행이 있습니다. 새로고침 후 다시 시도하세요.')
    if (isActive(run)) throw new Error('생성 중인 결과가 있습니다. 완료 후 다시 내보내세요.')
    if (run.status !== 'succeeded') continue
    let content = run.result?.artifact
    if (!content) {
      const value = await api<{ projectId: string; ticket: string; artifact: Artifact }>(
        'runs/' + encodeURIComponent(run.id) + '/artifact',
        'GET',
        undefined,
        signal,
      )
      if (value.projectId !== project.id || value.ticket !== ticket || !value.artifact)
        throw new Error('결과의 출처가 일치하지 않습니다.')
      content = value.artifact
    }
    total += new Blob([JSON.stringify(content)]).size
    if (total > fileLimit)
      throw new Error('내보낼 결과가 6MB를 넘습니다. 현재 탐색을 선택하거나 후보별로 내보내세요.')
    results.set(ticket, content)
  }
  return writeProjectFile(project, scope, results)
}

export function ExportProject() {
  const app = useApp()
  const project = app.project!
  const [scope, change] = useState<FileScope>('all')
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const controller = useRef<AbortController | undefined>(undefined)
  const close = () => app.show(undefined)
  useEffect(() => () => controller.current?.abort(), [])
  const rounds = project.state.rounds
  async function download(raw = false) {
    if (busy) return
    const ctrl = new AbortController()
    controller.current = ctrl
    wait(true)
    warn('')
    try {
      let text: string
      if (raw) {
        const runs = project.id.startsWith('guest/') ? [] : await fullHistory(project.id, 'all', ctrl.signal)
        text = JSON.stringify({ project, runs }, null, 2)
      } else text = await gather(project, app.jobs, scope, ctrl.signal)
      if (ctrl.signal.aborted || app.current.current?.id !== project.id) return
      saveFile(project.title + (raw ? '.archive.json' : '.idk.json'), text, 'application/json')
      close()
      app.notify(
        raw
          ? '실행 기록을 포함한 보관용 JSON을 만들었습니다.'
          : '홈의 idk 파일 열기에서 이어서 작업할 수 있어요.',
      )
    } catch (e) {
      if (!ctrl.signal.aborted) warn(failText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="프로젝트 내보내기"
      description="선택한 범위의 문서, 시안, 코드, 선택과 메모를 하나의 idk 파일로 만듭니다."
      close={close}
    >
      <div className="file-sheet">
        <div className="file-summary">
          <FileJson />
          <strong>{project.title}.idk.json</strong>
        </div>
        <div className="file-scopes">
          <button
            aria-pressed={scope === 'all'}
            disabled={busy}
            onClick={() => {
              change('all')
              warn('')
            }}
          >
            <Layers />
            전체 탐색<span>{rounds.length}개</span>
          </button>
          <button
            aria-pressed={scope === 'current'}
            disabled={busy || rounds.length < 2}
            onClick={() => {
              change('current')
              warn('')
            }}
          >
            <FileText />
            현재 탐색만
          </button>
        </div>
        <p>
          실행 설정, 원본 연결, 대화, 첨부, 실행 이력과 개인 선호 설정은 제외합니다. 결과와 고정한 내용에
          민감한 정보가 있는지 확인하세요.
        </p>
        <button className="primary" disabled={busy || !rounds.length} onClick={() => void download()}>
          <FileDown size={16} />
          {busy ? '파일 준비 중…' : 'idk 파일 저장'}
        </button>
        {error && <p role="alert">{error}</p>}
        <details>
          <summary>
            <FileArchive size={15} />
            실행 기록도 필요하다면
          </summary>
          <p>
            원래 요청, 실행 로그, 원본 경로 등 작업 기록 전체를 보관할 수 있습니다. 이 JSON은 다시 여는 용도로
            사용할 수 없습니다.
          </p>
          <button className="secondary small" disabled={busy} onClick={() => void download(true)}>
            <ArrowDownToLine size={15} />
            기록 포함 JSON 저장
          </button>
        </details>
      </div>
    </Modal>
  )
}
export function ImportProject() {
  const app = useApp()
  const [data, load] = useState<ReturnType<typeof readProjectFile>>()
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  async function read(f: File) {
    if (busy) return
    wait(true)
    warn('')
    load(undefined)
    try {
      if (f.size > fileLimit) throw new Error('6MB 미만의 idk 파일을 선택하세요.')
      load(readProjectFile(new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())))
    } catch (e) {
      warn(e instanceof TypeError ? '읽을 수 없는 파일입니다.' : failText(e))
    } finally {
      wait(false)
    }
  }
  function open() {
    if (!data) return
    try {
      app.openLocal(data.title, data.state)
    } catch (e) {
      warn(failText(e))
    }
  }
  const rounds = data?.state.rounds ?? []
  const candidates = rounds.flatMap((r) => r.candidates).filter((c) => c.content)
  return (
    <Modal
      title="idk 파일 열기"
      description="이 탭에 새 임시 사본으로 엽니다. 현재 프로젝트와 계정에는 변화가 없습니다."
      close={() => app.show(undefined)}
    >
      <div className="file-sheet">
        <button className="file-pick" disabled={busy} onClick={() => file.current?.click()}>
          <FolderOpen size={23} />
          <strong>{busy ? '파일 확인 중…' : data ? '다른 파일 선택' : '내 기기에서 선택'}</strong>
          <span>.idk.json · 6MB 미만</span>
        </button>
        <input
          type="file"
          hidden
          ref={file}
          aria-label="idk 프로젝트 파일"
          accept=".json,application/json"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void read(f)
            e.target.value = ''
          }}
        />
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            <div className="file-summary">
              <FileJson />
              <div>
                <strong>{data.title}</strong>
                <p>
                  탐색 {rounds.length}개 · 결과 {candidates.length}개 · 고정 {data.state.pins.length}개
                </p>
              </div>
            </div>
            <p>
              저장한 결정과 메모를 함께 엽니다. 파일 속 실행 이력이나 원본 연결은 사용하지 않습니다.
              {candidates.some((c) => c.content?.files['index.html']) &&
                ' HTML 화면은 격리된 미리보기에서 실행됩니다. 신뢰하는 시안인지 확인하세요.'}
            </p>
            <button className="primary" onClick={open}>
              이 탭에서 열기
              <ArrowRight size={16} />
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}
