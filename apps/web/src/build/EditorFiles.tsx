import { Component, lazy, Suspense, useState, type ReactNode } from 'react'
import { FileCode2, FilePlus2, Plus, Trash2 } from 'lucide-react'
import { Modal } from '../common.tsx'
import { checkedPath, sizeLabel, sizeOf } from './shared.ts'
import type { Artifact } from '@idk/contracts'

const MonacoPane = lazy(() => import('./MonacoPane.tsx'))
class EditorGuard extends Component<
  { children: ReactNode; fallback: ReactNode; resetKey?: string },
  { hasError: boolean }
> {
  state = { hasError: false }
  static getDerivedStateFromError() {
    return { hasError: true }
  }
  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false })
    }
  }
  render() {
    return this.state.hasError ? this.props.fallback : this.props.children
  }
}

type Props = {
  files: Artifact['files']
  identity: string
  saved: Artifact['files']
  setFiles: (v: Artifact['files']) => void
  file: string
  setFile: (v: string) => void
}

export default function EditorFiles({ files, identity, saved, setFiles, file, setFile }: Props) {
  const paths = Object.keys(files).sort()
  const [dialog, show] = useState<'add' | 'delete'>()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [plain, usePlain] = useState(false)
  const active = Object.hasOwn(files, file)
  const add = () => {
    setName('')
    setError('')
    show('add')
  }
  function create() {
    const path = name.trim()
    if (!checkedPath(path) || Object.hasOwn(files, path))
      return setError('사용할 수 있는 새 상대 경로를 입력하세요.')
    if (paths.some((p) => path.startsWith(p + '/') || p.startsWith(path + '/')))
      return setError('기존 파일과 경로가 겹칩니다.')
    if (paths.length >= 180) return setError('후보에 최대 180개 파일을 보관할 수 있습니다.')
    setFiles({ ...files, [path]: '' })
    setFile(path)
    show(undefined)
  }
  function remove() {
    const next = { ...files }
    delete next[file]
    setFiles(next)
    setFile(Object.keys(next)[0] ?? '')
    show(undefined)
  }
  const change = (value: string) => setFiles({ ...files, [file]: value })
  const fallback = (
    <textarea
      spellCheck={false}
      className="bld-plain"
      aria-label={file + ' 텍스트 편집기'}
      value={files[file]}
      onChange={(e) => change(e.target.value)}
    />
  )
  return (
    <div className="bld-editor">
      <div className="bld-filebar">
        <FileCode2 />
        <select
          disabled={!paths.length}
          value={file}
          aria-label="편집할 파일"
          onChange={(e) => setFile(e.target.value)}
        >
          {paths.length ? (
            paths.map((p) => (
              <option key={p} value={p}>
                {p}
                {files[p] !== saved[p] ? ' •' : ''}
              </option>
            ))
          ) : (
            <option value="">후보 파일이 없습니다</option>
          )}
        </select>
        {active && (
          <button type="button" className="bld-link" aria-pressed={plain} onClick={() => usePlain(!plain)}>
            {plain ? '코드 보기' : '텍스트 보기'}
          </button>
        )}
        <button type="button" className="bld-icon" title="파일 추가" aria-label="파일 추가" onClick={add}>
          <FilePlus2 />
        </button>
        <button
          type="button"
          className="bld-icon"
          title="후보에서 파일 제거"
          aria-label="후보에서 파일 제거"
          disabled={!active}
          onClick={() => show('delete')}
        >
          <Trash2 />
        </button>
      </div>
      <div className="bld-editorbox">
        {!active ? (
          <div className="bld-empty">
            <FileCode2 />
            <strong>첫 파일을 추가해 보세요</strong>
            <p>연결한 프로젝트에 적용할 파일도 여기서 준비할 수 있습니다.</p>
            <button type="button" className="bld-btn" onClick={add}>
              <Plus />새 파일
            </button>
          </div>
        ) : plain ? (
          fallback
        ) : (
          <EditorGuard fallback={fallback} resetKey={identity + ':' + file}>
            <Suspense
              fallback={
                <div className="bld-empty" role="status">
                  편집기 불러오는 중…
                </div>
              }
            >
              <MonacoPane file={file} value={files[file]} change={change} identity={identity} />
            </Suspense>
          </EditorGuard>
        )}
      </div>
      <div className="bld-filefoot">
        <span>
          {paths.length}개 파일 · {sizeLabel(sizeOf(files))}
        </span>
        <span>원본은 그대로 유지됩니다</span>
      </div>
      {dialog === 'add' && (
        <Modal title="후보에 파일 추가" close={() => show(undefined)}>
          <form
            className="bld-form"
            onSubmit={(e) => {
              e.preventDefault()
              create()
            }}
          >
            <label>
              프로젝트 기준 파일 경로
              <input
                value={name}
                autoFocus
                required
                autoComplete="off"
                placeholder="src/main.ts"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {error && (
              <p role="alert" className="bld-alert">
                {error}
              </p>
            )}
            <div className="bld-actions">
              <button type="submit" className="bld-btn bld-primary" disabled={!name.trim()}>
                파일 추가
              </button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === 'delete' && (
        <Modal title="후보에서 파일을 제거할까요?" close={() => show(undefined)}>
          <div className="bld-form">
            <p>
              <code>{file}</code> 파일을 현재 편집 목록에서 제거합니다. 연결한 프로젝트의 원본 파일은 삭제되지
              않습니다.
            </p>
            <div className="bld-actions">
              <button type="button" className="bld-btn" onClick={() => show(undefined)}>
                취소
              </button>
              <button type="button" className="bld-btn bld-primary" onClick={remove}>
                후보에서 제거
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
