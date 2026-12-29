import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderTree,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type { Artifact } from '@idk/contracts'
import { classNames, Modal } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import { checkedPath } from './shared.ts'

type FolderNode = {
  kind: 'folder'
  name: string
  path: string
  children: TreeNode[]
}
type FileNode = {
  kind: 'file'
  name: string
  path: string
}
type TreeNode = FolderNode | FileNode

function buildTree(paths: string[]): TreeNode[] {
  const root: FolderNode = { kind: 'folder', name: '', path: '', children: [] }
  for (const fullPath of paths) {
    const parts = fullPath.split('/')
    let current = root
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const isFile = i === parts.length - 1
      if (isFile) {
        current.children.push({ kind: 'file', name: part, path: fullPath })
      } else {
        const folderPath = parts.slice(0, i + 1).join('/')
        let next = current.children.find(
          (node): node is FolderNode => node.kind === 'folder' && node.path === folderPath,
        )
        if (!next) {
          next = { kind: 'folder', name: part, path: folderPath, children: [] }
          current.children.push(next)
        }
        current = next
      }
    }
  }
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    for (const node of nodes) {
      if (node.kind === 'folder') sortNodes(node.children)
    }
  }
  sortNodes(root.children)
  return root.children
}

export type FileModalRequest = { kind: 'add' } | { kind: 'delete'; path: string }

type Props = {
  files: Artifact['files']
  saved: Artifact['files']
  file: string
  sidebarOpen: boolean
  modalRequest?: FileModalRequest
  onModalHandled?: () => void
  onSelect: (path: string) => void
  onAdd: (path: string) => void
  onRename: (oldPath: string, newPath: string) => string | null
  onRevert: (path: string) => void
  onDelete: (path: string) => void
}

export default function EditorFiles({
  files,
  saved,
  file,
  sidebarOpen,
  modalRequest,
  onModalHandled,
  onSelect,
  onAdd,
  onRename,
  onRevert,
  onDelete,
}: Props) {
  const paths = useMemo(() => Object.keys(files).sort(), [files])
  const [filter, setFilter] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false)
  const [dialog, setDialog] = useState<'add' | 'delete'>()
  const [deleteTarget, setDeleteTarget] = useState('')
  const [newName, setNewName] = useState('')
  const [addError, setAddError] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState('')
  const renameInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!modalRequest) return
    if (modalRequest.kind === 'add') {
      setNewName('')
      setAddError('')
      setDialog('add')
    } else if (modalRequest.kind === 'delete' && Object.hasOwn(files, modalRequest.path)) {
      setDeleteTarget(modalRequest.path)
      setDialog('delete')
    }
    onModalHandled?.()
  }, [modalRequest, files, onModalHandled])

  useEffect(() => {
    if (renaming && !Object.hasOwn(files, renaming)) {
      setRenaming(null)
      setRenameError('')
    }
  }, [files, renaming])

  const query = filter.trim().toLowerCase()
  const filteredPaths = useMemo(
    () => (query ? paths.filter((p) => p.toLowerCase().includes(query)) : paths),
    [paths, query],
  )
  const tree = useMemo(() => buildTree(filteredPaths), [filteredPaths])

  function openAdd() {
    setNewName('')
    setAddError('')
    setDialog('add')
  }

  function openDelete(targetPath: string) {
    if (!Object.hasOwn(files, targetPath)) return
    setDeleteTarget(targetPath)
    setDialog('delete')
  }

  function create() {
    const trimmed = newName.trim()
    if (!checkedPath(trimmed) || Object.hasOwn(files, trimmed)) {
      return setAddError('사용할 수 있는 새 상대 경로를 입력하세요.')
    }
    if (paths.some((p) => trimmed.startsWith(p + '/') || p.startsWith(trimmed + '/'))) {
      return setAddError('기존 파일과 경로가 겹칩니다.')
    }
    if (paths.length >= 180) {
      return setAddError('후보에 최대 180개 파일을 보관할 수 있습니다.')
    }
    onAdd(trimmed)
    setDialog(undefined)
  }

  function confirmDelete() {
    if (deleteTarget && Object.hasOwn(files, deleteTarget)) {
      onDelete(deleteTarget)
    }
    setDialog(undefined)
  }

  function toggleFolder(folderPath: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(folderPath)) next.delete(folderPath)
      else next.add(folderPath)
      return next
    })
  }

  function startRename(targetPath: string) {
    setRenaming(targetPath)
    setRenameValue(targetPath)
    setRenameError('')
    requestAnimationFrame(() => {
      const input = renameInputRef.current
      if (!input) return
      input.focus()
      const slash = targetPath.lastIndexOf('/')
      const dot = targetPath.lastIndexOf('.')
      const start = slash + 1
      const end = dot > start ? dot : targetPath.length
      input.setSelectionRange(start, end)
    })
  }

  function cancelRename() {
    setRenaming(null)
    setRenameError('')
  }

  function submitRename(oldPath: string) {
    const trimmed = renameValue.trim()
    if (!trimmed) {
      setRenameError('새 파일 경로를 입력하세요.')
      return
    }
    if (!checkedPath(trimmed)) {
      setRenameError('사용할 수 있는 상대 경로를 입력하세요.')
      return
    }
    const err = onRename(oldPath, trimmed)
    if (err) {
      setRenameError(err)
      return
    }
    setRenaming(null)
    setRenameError('')
  }

  function renderNodes(nodes: TreeNode[], depth: number) {
    return (
      <ul className="m-0 p-0 list-none flex flex-col gap-0.5">
        {nodes.map((node) => {
          if (node.kind === 'folder') {
            const isExpanded = !!query || !collapsed.has(node.path)
            return (
              <li key={'d:' + node.path}>
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => toggleFolder(node.path)}
                  style={{ paddingLeft: 8 + depth * 12 }}
                  className="flex items-center gap-1.5 w-full min-h-7 pr-2 py-1 rounded-xs text-left text-xs font-medium text-body hover:bg-surface-hover hover:text-ink transition-colors"
                >
                  {isExpanded ? (
                    <ChevronDown size={13} className="text-muted shrink-0" />
                  ) : (
                    <ChevronRight size={13} className="text-muted shrink-0" />
                  )}
                  {isExpanded ? (
                    <FolderOpen size={14} className="text-muted shrink-0" />
                  ) : (
                    <Folder size={14} className="text-muted shrink-0" />
                  )}
                  <span className="truncate font-mono text-[12px]">{node.name}</span>
                </button>
                {isExpanded && renderNodes(node.children, depth + 1)}
              </li>
            )
          }

          const isActive = node.path === file
          const isModified = files[node.path] !== saved[node.path]
          const canRevert = Object.hasOwn(saved, node.path) && isModified
          const isRenaming = renaming === node.path

          if (isRenaming) {
            return (
              <li key={'f:' + node.path} className="px-1.5 py-1">
                <form
                  className="flex flex-col gap-1"
                  onSubmit={(e) => {
                    e.preventDefault()
                    submitRename(node.path)
                  }}
                >
                  <div className="flex items-center gap-1">
                    <input
                      ref={renameInputRef}
                      type="text"
                      aria-label="새 파일 경로"
                      className="flex-1 min-w-0 rounded-xs border border-accent bg-panel px-1.5 py-1 font-mono text-xs text-ink"
                      value={renameValue}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(e) => {
                        setRenameValue(e.target.value)
                        if (renameError) setRenameError('')
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelRename()
                        }
                      }}
                    />
                    <button
                      type="submit"
                      title="이름 변경 확인"
                      aria-label="이름 변경 확인"
                      className="inline-grid place-items-center h-6 w-6 rounded-xs bg-solid text-white shrink-0"
                    >
                      <Check size={12} />
                    </button>
                    <button
                      type="button"
                      title="이름 변경 취소"
                      aria-label="이름 변경 취소"
                      onClick={cancelRename}
                      className="inline-grid place-items-center h-6 w-6 rounded-xs text-muted hover:bg-surface-hover hover:text-ink shrink-0"
                    >
                      <X size={12} />
                    </button>
                  </div>
                  {renameError && (
                    <p role="alert" className="m-0 rounded-xs bg-error-bg px-1.5 py-1 text-[11px] text-error">
                      {renameError}
                    </p>
                  )}
                </form>
              </li>
            )
          }

          return (
            <li key={'f:' + node.path}>
              <div
                className={classNames(
                  'group flex items-center gap-0.5 rounded-xs pr-1 transition-colors',
                  isActive ? 'bg-accent-soft text-link' : 'text-ink hover:bg-surface-hover',
                )}
              >
                <button
                  type="button"
                  title={node.path}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => {
                    onSelect(node.path)
                    setMobileTreeOpen(false)
                  }}
                  style={{ paddingLeft: 10 + depth * 12 }}
                  className="flex items-center gap-1.5 flex-1 min-w-0 min-h-7 py-1 text-left font-mono text-[12px]"
                >
                  <FileCode2
                    size={13}
                    className={classNames('shrink-0', isActive ? 'text-link' : 'text-muted')}
                  />
                  <span className={classNames('truncate', isActive && 'font-semibold')}>{node.name}</span>
                  {isModified && (
                    <>
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-accent shrink-0"
                        title="수정됨"
                        aria-hidden="true"
                      />
                      <span className="sr-only">수정됨</span>
                    </>
                  )}
                </button>
                <div
                  className={classNames(
                    'flex items-center gap-0.5 shrink-0 transition-opacity',
                    isActive
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
                  )}
                >
                  <button
                    type="button"
                    title="이름 바꾸기"
                    aria-label={node.path + ' 이름 바꾸기'}
                    onClick={() => startRename(node.path)}
                    className="inline-grid place-items-center h-6 w-6 rounded-xs text-muted hover:bg-panel hover:text-ink"
                  >
                    <Pencil size={12} />
                  </button>
                  {canRevert && (
                    <button
                      type="button"
                      title="되돌리기"
                      aria-label={node.path + ' 되돌리기'}
                      onClick={() => onRevert(node.path)}
                      className="inline-grid place-items-center h-6 w-6 rounded-xs text-muted hover:bg-panel hover:text-caution"
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    title="후보에서 파일 제거"
                    aria-label={node.path + ' 제거'}
                    onClick={() => openDelete(node.path)}
                    className="inline-grid place-items-center h-6 w-6 rounded-xs text-muted hover:bg-error-bg hover:text-error"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            </li>
          )
        })}
      </ul>
    )
  }

  const filterBar =
    paths.length >= 5 ? (
      <div className="px-2 py-1.5 border-b border-line shrink-0">
        <label className="flex items-center gap-1.5 rounded-xs border border-edge bg-panel px-2 py-1 focus-within:border-accent">
          <Search size={13} className="text-muted shrink-0" />
          <input
            type="search"
            value={filter}
            aria-label="파일 필터"
            placeholder="파일 필터…"
            onChange={(e) => setFilter(e.target.value)}
            className="flex-1 min-w-0 bg-transparent text-xs text-ink placeholder:text-muted/80"
          />
        </label>
      </div>
    ) : null

  const treeContent = (
    <nav aria-label="파일 목록" className="flex-1 min-h-0 overflow-auto p-1.5 [scrollbar-width:thin]">
      {!paths.length ? (
        <p className="m-0 px-2 py-4 text-center text-xs text-muted">후보 파일이 없습니다.</p>
      ) : !filteredPaths.length ? (
        <p className="m-0 px-2 py-4 text-center text-xs text-muted">일치하는 파일이 없습니다.</p>
      ) : (
        renderNodes(tree, 0)
      )}
    </nav>
  )

  return (
    <>
      {/* Desktop collapsible hierarchical folder tree sidebar */}
      {sidebarOpen && (
        <aside
          aria-label="파일 탐색기"
          className="hidden @min-[640px]:flex flex-col w-52 xl:w-56 shrink-0 min-h-0 border-r border-line bg-sidebar"
        >
          <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 min-h-[38px] border-b border-line bg-soft shrink-0">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-body truncate">
              <FolderTree size={14} className="text-muted shrink-0" />
              파일
              <span className="rounded-xs bg-inset px-1.5 py-0.5 text-[11px] font-semibold text-muted tabular-nums">
                {paths.length}
              </span>
            </span>
            <button
              type="button"
              className="inline-grid place-items-center h-7 w-7 rounded-xs text-muted hover:bg-surface-hover hover:text-ink transition-colors shrink-0"
              title="파일 추가"
              aria-label="파일 추가"
              onClick={openAdd}
            >
              <FilePlus2 size={15} />
            </button>
          </div>
          {filterBar}
          {treeContent}
        </aside>
      )}

      {/* Compact viewport file bar + collapsible folder tree */}
      <div className="flex flex-col shrink-0 @min-[640px]:hidden border-b border-line bg-soft">
        <div className="flex items-center gap-1 px-2 py-1 min-w-0">
          <button
            type="button"
            className={ui.iconBtnSm}
            title="파일 트리 열기"
            aria-label="파일 트리"
            aria-expanded={mobileTreeOpen}
            onClick={() => setMobileTreeOpen((v) => !v)}
          >
            <FolderTree size={15} />
          </button>
          <select
            className="flex-1 min-w-0 min-h-8 rounded-xs border border-transparent bg-transparent px-1.5 py-1 font-mono text-[12.5px] text-ink truncate cursor-pointer hover:bg-surface-hover focus:border-accent disabled:opacity-50"
            disabled={!paths.length}
            value={file}
            aria-label="편집할 파일"
            onChange={(e) => onSelect(e.target.value)}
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
          <button
            type="button"
            className={ui.iconBtnSm}
            title="파일 추가"
            aria-label="파일 추가"
            onClick={openAdd}
          >
            <FilePlus2 size={15} />
          </button>
        </div>
        {mobileTreeOpen && (
          <div className="flex flex-col max-h-52 border-t border-line bg-sidebar">
            {filterBar}
            {treeContent}
          </div>
        )}
      </div>

      {dialog === 'add' && (
        <Modal title="후보에 파일 추가" close={() => setDialog(undefined)}>
          <form
            className="flex flex-col gap-4 min-w-0 text-[13px] text-ink"
            onSubmit={(e) => {
              e.preventDefault()
              create()
            }}
          >
            <label className="flex flex-col gap-1.5 font-medium min-w-0">
              프로젝트 기준 파일 경로
              <input
                className={ui.input}
                value={newName}
                autoFocus
                required
                autoComplete="off"
                placeholder="src/main.ts"
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            {addError && (
              <p role="alert" className={ui.noticeError}>
                {addError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              <button type="submit" className={btn('primary', 'sm', 'primary')} disabled={!newName.trim()}>
                파일 추가
              </button>
            </div>
          </form>
        </Modal>
      )}

      {dialog === 'delete' && deleteTarget && (
        <Modal title="후보에서 파일을 제거할까요?" close={() => setDialog(undefined)}>
          <div className="flex flex-col gap-4 min-w-0 text-[13px] text-ink">
            <p className="m-0 text-body leading-relaxed">
              <code className="rounded-xs bg-soft px-1.5 py-0.5 font-mono text-xs text-ink border border-line">
                {deleteTarget}
              </code>{' '}
              파일을 현재 편집 목록에서 제거합니다. 연결한 프로젝트의 원본 파일은 삭제되지 않습니다.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button type="button" className={btn('secondary', 'sm')} onClick={() => setDialog(undefined)}>
                취소
              </button>
              <button type="button" className={btn('danger', 'sm')} onClick={confirmDelete}>
                후보에서 제거
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
