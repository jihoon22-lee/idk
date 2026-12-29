import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Menu as Bars,
  PanelLeft,
  Plus,
  Compass,
  Folder,
  Settings,
  Search,
  ChevronRight,
  Ellipsis,
  Layers,
  NotebookPen,
  FileUp,
  FolderGit2,
  Pencil,
  Trash2,
  Check,
  CloudOff,
  History,
  Star,
  UserRound,
} from 'lucide-react'
import './manrope-latin.css'
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css'
import './style.css'
import Recovery from './Recovery.tsx'
import Appearance from './Appearance.tsx'
import { AppContext, useApp, useWorkbench } from './state.tsx'
import { Brand, IconButton, Busy, Modal, Menu, nav, saveFile, classNames } from './common.tsx'
import { Home } from './Home.tsx'
import { LibrarySkeleton, CardSkeleton } from './ui/Skeleton.tsx'
import { Drawer } from './ui/Drawer.tsx'
import { askConfirm, ConfirmHost } from './ConfirmDialog.tsx'
import { ToastStack } from './ToastStack.tsx'

const ImportProject = lazy(() => import('./ProjectFile.tsx').then((m) => ({ default: m.ImportProject })))
const ExportProject = lazy(() => import('./ProjectFile.tsx').then((m) => ({ default: m.ExportProject })))
const Notebook = lazy(() => import('./Notebook.tsx'))
const Direct = lazy(() => import('./Direct.tsx'))
const Library = lazy(() => import('./Library.tsx'))
const CommandPalette = lazy(() => import('./CommandPalette.tsx'))
const Checkpoints = lazy(() => import('./Checkpoints.tsx'))
const SettingsModal = lazy(() => import('./Settings.tsx'))
const Login = lazy(() => import('./Settings.tsx').then((m) => ({ default: m.Login })))
const WorkspacePage = lazy(() => import('./Workspace.tsx'))

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return !!target.closest('[contenteditable="true"], [contenteditable=""], .monaco-editor')
}

const navItemCls =
  'nav-item flex h-10 w-full min-w-0 items-center gap-3 rounded-sm px-3 text-left text-sm font-medium text-body transition-colors hover:bg-surface-hover hover:text-ink [&>svg]:text-muted'

function Sidebar() {
  const app = useApp()
  const closeRef = useRef<HTMLButtonElement>(null)
  const filed = app.projects
    .filter((item) => !item.bucket || item.bucket === 'active')
    .sort((a, b) => Number(!!b.starred) - Number(!!a.starred))

  useEffect(() => {
    if (app.compact) closeRef.current?.focus()
  }, [app.compact])

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
  const shortcut = (key: string) => (isMac ? '⌘ ' + key : 'Ctrl ' + key)
  const altShortcut = (key: string) => (isMac ? '⌥ ' + key : 'Alt ' + key)

  const sidebarClass = classNames(
    'sidebar flex h-dvh shrink-0 flex-col border-r border-edge bg-sidebar px-4 pb-3',
    app.compact
      ? 'fixed inset-y-0 left-0 z-[33] w-[min(288px,84vw)] shadow-modal'
      : 'sticky top-0 z-10 w-[213px] min-[1101px]:w-[238px]',
  )
  const sidebarContent = (
    <>
      <div className="flex h-[78px] shrink-0 items-center justify-between pr-0.5 pl-2">
        <button
          type="button"
          className="flex items-center gap-[7px] text-[28px] leading-none font-bold tracking-[-0.06em] text-ink"
          onClick={() => app.home()}
          aria-label="idk 홈"
        >
          <Brand className="mt-0.5" />
          idk
        </button>
        <IconButton ref={closeRef} label="사이드바 닫기" onClick={() => app.toggle(false)}>
          <PanelLeft />
        </IconButton>
      </div>
      <button
        type="button"
        className="flex h-[42px] shrink-0 items-center gap-2.5 rounded-md border border-edge bg-panel px-3.5 text-sm font-semibold text-ink shadow-card transition-colors hover:border-accent-edge hover:text-link"
        onClick={() => app.home()}
      >
        <Plus size={18} strokeWidth={2.2} className="text-accent" />새 탐색
        <kbd className="ml-auto text-muted">{altShortcut('N')}</kbd>
      </button>
      <nav aria-label="주요 메뉴" className="mt-5 flex flex-col gap-0.5">
        <button type="button" className={navItemCls} onClick={() => app.show('search')}>
          <Search />
          검색<kbd className="ml-auto text-muted">{shortcut('K')}</kbd>
        </button>
        <button
          type="button"
          aria-current={app.page === 'projects' ? 'page' : undefined}
          className={classNames(navItemCls, app.page === 'projects' && 'bg-inset font-semibold text-ink')}
          onClick={() => nav('projects')}
        >
          <Folder />내 프로젝트
        </button>
        <button
          type="button"
          aria-current={app.page === 'examples' ? 'page' : undefined}
          className={classNames(navItemCls, app.page === 'examples' && 'bg-inset font-semibold text-ink')}
          onClick={() => nav('examples')}
        >
          <Compass />
          예시 둘러보기
        </button>
      </nav>
      <div className="px-3 pt-7 pb-2 text-xs font-semibold text-muted">최근 프로젝트</div>
      <div className="flex-1 overflow-y-auto [scrollbar-width:thin]">
        {app.locals.map((item) => {
          const active = item.id === app.project?.id
          return (
            <button
              type="button"
              key={item.id}
              aria-current={active ? 'page' : undefined}
              className={classNames(
                navItemCls,
                'recent-link h-9 text-[13px]',
                active && 'bg-inset font-semibold text-ink',
              )}
              onClick={() => nav(item.id)}
            >
              <span className="local-indicator">임시</span>
              <span className="truncate">{item.title}</span>
            </button>
          )
        })}
        {filed.length || app.locals.length ? (
          filed.slice(0, 18).map((item) => {
            const active = item.id === app.project?.id
            return (
              <button
                type="button"
                key={item.id}
                aria-current={active ? 'page' : undefined}
                className={classNames(
                  navItemCls,
                  'recent-link h-9 text-[13px]',
                  active && 'bg-inset font-semibold text-ink',
                )}
                onClick={() => nav('p/' + item.id)}
              >
                {item.starred && <Star size={13} fill="currentColor" className="text-caution" />}
                <span className="truncate">{item.title}</span>
              </button>
            )
          })
        ) : (
          <p className="px-3 py-1 text-[13px] leading-relaxed text-muted [word-break:keep-all]">
            {app.signed ? '첫 프로젝트를 시작해 보세요.' : '로그인하면 탐색한 프로젝트가 여기에 표시됩니다.'}
          </p>
        )}
      </div>
      <div className="shrink-0 pt-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            className={classNames(navItemCls, 'min-w-0 flex-1')}
            onClick={() => app.show(app.signed ? 'settings' : 'login')}
          >
            <Settings />
            설정
          </button>
          <Appearance />
        </div>
        <button
          type="button"
          className="mt-2 flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] font-semibold text-body transition-colors hover:bg-surface-hover hover:text-ink"
          onClick={() => app.show(app.signed ? 'settings' : 'login')}
        >
          <span
            className={classNames(
              'grid h-8 w-8 flex-none place-items-center rounded-full',
              app.signed ? 'bg-accent-soft font-bold text-link' : 'bg-inset text-body',
            )}
          >
            {app.session.user?.email[0].toUpperCase() || <UserRound size={16} />}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {app.session.user?.email ?? '게스트'}
            <small className="block text-xs font-normal leading-normal text-muted">
              {app.signed ? '개인 작업 공간' : '로그인 또는 가입'}
            </small>
          </span>
          <ChevronRight size={15} className="ml-auto text-muted" />
        </button>
      </div>
    </>
  )

  if (app.compact) {
    return (
      <Drawer
        open
        side="left"
        title="탐색 메뉴"
        onClose={() => app.toggle(false)}
        className="sidebar w-[min(288px,84vw)] bg-sidebar px-4 pb-3"
      >
        {sidebarContent}
      </Drawer>
    )
  }

  return <aside className={sidebarClass}>{sidebarContent}</aside>
}

function Toolbar() {
  const app = useApp()
  const p = app.project
  const temporary = !!p && app.locals.some((item) => item.id === p.id)
  return (
    <header className="top">
      <div className="crumbs">
        {!app.sidebar && (
          <IconButton label="사이드바 열기" onClick={() => app.toggle(true)}>
            {app.compact ? <Bars /> : <PanelLeft />}
          </IconButton>
        )}
        {app.compact && !p ? (
          <button
            type="button"
            className="flex items-center gap-1.5 text-[24px] leading-none font-bold tracking-[-0.06em] text-ink"
            onClick={() => app.home()}
          >
            <Brand className="mt-0.5 h-[23px] w-[23px]" />
            idk
          </button>
        ) : (
          <button
            type="button"
            className="root-link whitespace-nowrap text-sm font-medium text-muted transition-colors hover:text-link"
            onClick={() => app.home()}
          >
            작업 공간
          </button>
        )}
        {p && (
          <>
            <ChevronRight size={14} />
            <Menu
              trigger={
                <button type="button" className="crumb-title">
                  <strong className="truncate font-semibold">{p.title}</strong>
                  <Ellipsis size={15} />
                </button>
              }
              options={[
                { label: '이름 바꾸기', icon: <Pencil />, run: () => app.show('rename') },
                {
                  label: '프로젝트 내보내기',
                  icon: <Layers />,
                  run: () => app.show('export'),
                },
                ...(temporary
                  ? [
                      {
                        label: '임시 비교 닫기',
                        icon: <Trash2 />,
                        danger: true,
                        run: () => {
                          void askConfirm({
                            title: '임시 비교 닫기',
                            message: '이 탭의 임시 비교를 지울까요? 저장하지 않은 변경은 사라집니다.',
                            confirmLabel: '임시 비교 지우기',
                            danger: true,
                          }).then((ok) => {
                            if (ok) app.discardLocal(p.id)
                          })
                        },
                      },
                    ]
                  : []),
                ...(!p.id.startsWith('guest/')
                  ? [
                      { label: '저장 지점', icon: <History />, run: () => app.show('checkpoints') },
                      {
                        label: p.starred ? '즐겨찾기에서 제거' : '즐겨찾기에 추가',
                        icon: <Star />,
                        run: () => app.safe(() => app.fileProject(p, { starred: !p.starred })),
                      },
                      {
                        label: '휴지통으로 이동',
                        icon: <Trash2 />,
                        run: () => {
                          void askConfirm({
                            title: '휴지통으로 이동할까요?',
                            message: `‘${p.title}’의 탐색과 실행 기록은 내 프로젝트의 휴지통에서 복원할 수 있습니다.`,
                            confirmLabel: '휴지통으로 이동',
                            danger: true,
                          }).then((ok) => {
                            if (ok) app.safe(() => app.removeProject(p.id))
                          })
                        },
                        danger: true,
                      },
                    ]
                  : []),
              ]}
            />
            {temporary && (
              <span
                className="local-indicator hidden min-[521px]:inline-flex"
                title="현재 탭에만 있습니다. 새로고침 전에 파일로 내보내거나 저장하세요."
              >
                임시
              </span>
            )}
            {!p.id.startsWith('guest/') && (
              <span className="save-info">
                {app.saving ? (
                  '저장 중'
                ) : app.unsaved ? (
                  '저장 실패'
                ) : (
                  <>
                    <Check size={13} />
                    저장됨
                  </>
                )}
              </span>
            )}
          </>
        )}
      </div>
      <div className="top-actions">
        {!app.online && (
          <span
            className="flex items-center gap-1 whitespace-nowrap text-xs text-muted"
            title="서버 연결을 확인해 주세요."
          >
            <CloudOff size={15} />
            오프라인
          </span>
        )}
        {!!p?.state.rounds.length && (
          <button
            type="button"
            className="ghost small notebook-link max-[780px]:px-1.5"
            aria-label="작업 노트"
            title="작업 노트"
            onClick={() => app.show('notebook')}
          >
            <NotebookPen size={16} />
            {!app.compact && '작업 노트'}
          </button>
        )}
        {p?.id.startsWith('guest/') && (
          <button
            type="button"
            className="secondary small"
            disabled={app.creating}
            onClick={() => app.safe(app.saveSample)}
          >
            {app.signed ? '내 공간에 저장' : '로그인하고 저장'}
          </button>
        )}
        {!p && (
          <button
            type="button"
            className="ghost small max-[850px]:px-2"
            aria-label="idk 파일 열기"
            title="idk 파일 열기"
            onClick={() => app.show('import')}
          >
            <FileUp size={16} />
            {!app.compact && 'idk 파일 열기'}
          </button>
        )}
        {!p && app.page === 'home' && (
          <button
            type="button"
            className="ghost small hidden sm:inline-flex"
            onClick={() => app.show(app.signed ? 'project' : 'login')}
          >
            <FolderGit2 size={16} />
            프로젝트 가져오기
          </button>
        )}
        {!app.signed && !p && (
          <button
            type="button"
            className="dark-button small rounded-[9px] px-4"
            onClick={() => app.show('login')}
          >
            로그인
          </button>
        )}
        {app.signed && (
          <IconButton label="실행 설정" onClick={() => app.show('settings')}>
            <Settings />
          </IconButton>
        )}
      </div>
    </header>
  )
}

function ProjectDialog() {
  const app = useApp()
  const [title, set] = useState(app.overlay === 'rename' ? (app.project?.title ?? '') : '')
  const [busy, wait] = useState(false)
  const close = () => app.show(undefined)
  if (app.overlay === 'delete' && app.project)
    return (
      <Modal title="휴지통으로 이동할까요?" close={close}>
        <p className="sub">
          ‘{app.project.title}’의 탐색과 실행 기록은 내 프로젝트의 휴지통에서 복원할 수 있습니다.
        </p>
        <div className="row end">
          <button type="button" className="ghost" onClick={close}>
            취소
          </button>
          <button
            type="button"
            className="primary danger-fill"
            disabled={!!app.saving || !!app.unsaved}
            onClick={() => app.safe(() => app.removeProject(app.project!.id))}
          >
            휴지통으로 이동
          </button>
        </div>
      </Modal>
    )
  const rename = app.overlay === 'rename'
  return (
    <Modal
      title={rename ? '프로젝트 이름 바꾸기' : '프로젝트 시작'}
      close={close}
      description={
        rename
          ? undefined
          : '먼저 내 공간을 만들고 로컬 프로젝트나 공개 GitHub 저장소를 연결합니다. 빈 프로젝트로 시작할 수도 있습니다.'
      }
    >
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault()
          wait(true)
          app.safe(async () => {
            try {
              if (rename) await app.update({}, title.trim())
              else await app.newBlank(title.trim())
              close()
            } finally {
              wait(false)
            }
          })
        }}
      >
        <label className="field">
          프로젝트 이름
          <input
            autoFocus
            required
            maxLength={160}
            placeholder="새 프로젝트"
            value={title}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <button type="submit" className="primary" disabled={!title.trim() || busy}>
          {rename ? '저장' : '프로젝트 만들기'}
        </button>
      </form>
    </Modal>
  )
}

function Shell() {
  const app = useApp()
  const appRef = useRef(app)
  appRef.current = app

  const projectTitle = app.project?.title
  useEffect(() => {
    const title =
      app.page === 'workspace' && projectTitle
        ? `${projectTitle} · idk`
        : app.page === 'projects'
          ? '내 프로젝트 · idk'
          : app.page === 'examples'
            ? '예시 둘러보기 · idk'
            : 'idk'
    document.title = title
  }, [app.page, projectTitle])

  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      const current = appRef.current
      if (e.key === 'Escape' && current.sidebar && current.compact && !current.overlay) {
        current.toggle(false)
        return
      }
      const key = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === 'k') {
        if (current.overlay === 'search' || current.overlay === 'palette') {
          e.preventDefault()
          current.show(undefined)
          return
        }
        if (!current.overlay && !document.querySelector('[role=dialog],[role=menu]')) {
          e.preventDefault()
          current.show('palette')
          return
        }
      }
      if (current.overlay || document.querySelector('[role=dialog],[role=menu]')) return
      if (isEditableTarget(e.target)) return
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyN' || key === 'n')) {
        e.preventDefault()
        current.home()
        return
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (key === 'z' && !e.shiftKey) {
          if (current.canUndo) {
            e.preventDefault()
            current.safe(current.undo)
          }
          return
        }
        if ((key === 'z' && e.shiftKey) || (!e.metaKey && key === 'y' && !e.shiftKey)) {
          if (current.canRedo) {
            e.preventDefault()
            current.safe(current.redo)
          }
        }
      }
    }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [])
  return (
    <div className={classNames('shell', app.sidebar ? 'expanded' : 'collapsed', app.page)}>
      <a
        href="#idk-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[var(--z-skip)] focus:rounded-sm focus:bg-solid focus:px-3.5 focus:py-2 focus:text-sm focus:font-semibold focus:text-white focus:shadow-pop"
      >
        본문으로 바로가기
      </a>
      {app.sidebar && <Sidebar />}
      <div className="main-shell">
        <Toolbar />
        {app.unsaved && (
          <div role="alert" className="conflict">
            <span>저장하지 못했습니다. {app.unsaved}</span>
            {!app.conflict && (
              <button
                type="button"
                className="textlink"
                disabled={app.recovering}
                onClick={() => app.safe(app.retrySave)}
              >
                다시 저장
              </button>
            )}
            {app.conflict && (
              <button
                type="button"
                className="textlink"
                disabled={app.recovering}
                onClick={() => app.safe(app.retainLocal)}
              >
                내 변경 보관 후 최신본 열기
              </button>
            )}
            <button
              type="button"
              className="textlink"
              onClick={() =>
                app.project && saveFile('작업 사본.json', JSON.stringify(app.project), 'application/json')
              }
            >
              사본 내보내기
            </button>
            <button
              type="button"
              className="textlink"
              onClick={() => {
                void askConfirm({
                  title: '변경 버리기',
                  message: '저장하지 않은 변경을 버리고 최신본을 열까요?',
                  confirmLabel: '변경 버리기',
                  danger: true,
                }).then((ok) => {
                  if (ok) location.reload()
                })
              }}
            >
              변경 버리기
            </button>
          </div>
        )}
        <div id="idk-main" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
          <Recovery key={app.project?.id ?? app.page}>
            {!app.loaded || app.loading ? (
              app.page === 'workspace' ? (
                <div className="grid flex-1 grid-cols-1 gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
                  <CardSkeleton />
                  <CardSkeleton />
                  <CardSkeleton />
                </div>
              ) : (
                <Busy className="h-[65vh]" />
              )
            ) : app.page === 'workspace' && app.project ? (
              <Suspense fallback={<Busy className="h-[65vh]" />}>
                <WorkspacePage key={app.project.id} />
              </Suspense>
            ) : app.page === 'projects' ? (
              <Suspense
                fallback={
                  <div className="mx-auto w-[min(1056px,calc(100%-32px))] pt-12 sm:w-[min(1056px,calc(100%-84px))]">
                    <LibrarySkeleton />
                  </div>
                }
              >
                <Library />
              </Suspense>
            ) : (
              <Home />
            )}
          </Recovery>
        </div>
      </div>
      <Recovery overlay key={app.overlay ?? 'hidden'}>
        <Suspense fallback={<Busy />}>
          {app.overlay &&
            (app.overlay === 'notebook' && app.project ? (
              <Notebook />
            ) : app.overlay === 'import' ? (
              <ImportProject />
            ) : app.overlay === 'export' && app.project ? (
              <ExportProject />
            ) : app.overlay === 'direct' ? (
              <Direct />
            ) : app.overlay === 'search' || app.overlay === 'palette' ? (
              <CommandPalette />
            ) : app.overlay === 'checkpoints' && app.project ? (
              <Checkpoints />
            ) : ['settings', 'preferences', 'uploads'].includes(app.overlay) ? (
              <SettingsModal />
            ) : app.overlay === 'login' ? (
              <Login />
            ) : (
              <ProjectDialog key={app.overlay} />
            ))}
        </Suspense>
      </Recovery>
      <ConfirmHost />
      <ToastStack />
    </div>
  )
}

function App() {
  const value = useWorkbench()
  return (
    <AppContext value={value}>
      <Shell key={value.identity} />
    </AppContext>
  )
}

createRoot(document.querySelector('#root')!).render(<App />)
