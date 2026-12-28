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
  X,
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
import '@fontsource-variable/manrope'
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css'
import './style.css'
import Recovery from './Recovery.tsx'
import Appearance from './Appearance.tsx'
import { AppContext, useApp, useWorkbench } from './state.tsx'
import { Brand, IconButton, Busy, Modal, Menu, nav, saveFile } from './common.tsx'
import { Home } from './Home.tsx'

const ImportProject = lazy(() => import('./ProjectFile.tsx').then((m) => ({ default: m.ImportProject })))
const ExportProject = lazy(() => import('./ProjectFile.tsx').then((m) => ({ default: m.ExportProject })))
const Notebook = lazy(() => import('./Notebook.tsx'))
const Direct = lazy(() => import('./Direct.tsx'))
const Library = lazy(() => import('./Library.tsx'))
const SearchLibrary = lazy(() => import('./Library.tsx').then((m) => ({ default: m.SearchLibrary })))
const Checkpoints = lazy(() => import('./Checkpoints.tsx'))
const SettingsModal = lazy(() => import('./Settings.tsx'))
const Login = lazy(() => import('./Settings.tsx').then((m) => ({ default: m.Login })))
const WorkspacePage = lazy(() => import('./Workspace.tsx'))
function Sidebar() {
  const app = useApp()
  const filed = app.projects
    .filter((item) => !item.bucket || item.bucket === 'active')
    .sort((a, b) => Number(!!b.starred) - Number(!!a.starred))

  return (
    <>
      {app.compact && (
        <button className="side-backdrop" aria-label="목록 닫기" onClick={() => app.toggle(false)} />
      )}
      <aside className="sidebar">
        <div className="brand-line">
          <button className="brand" onClick={() => app.home()} aria-label="idk 홈">
            <Brand />
            idk
          </button>
          <IconButton label="사이드바 닫기" onClick={() => app.toggle(false)}>
            <PanelLeft />
          </IconButton>
        </div>
        <button className="new" onClick={() => app.home()}>
          <Plus size={18} strokeWidth={2.2} />새 탐색
          <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
        </button>
        <nav>
          <button className="nav-item" onClick={() => app.show('search')}>
            <Search />
            검색<kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ P' : 'Ctrl P'}</kbd>
          </button>
          <button
            className={'nav-item' + (app.page === 'projects' ? ' highlighted' : '')}
            onClick={() => nav('projects')}
          >
            <Folder />내 프로젝트
          </button>
          <button
            className={'nav-item' + (app.page === 'examples' ? ' highlighted' : '')}
            onClick={() => nav('examples')}
          >
            <Compass />
            예시 둘러보기
          </button>
        </nav>
        <div className="sec-head">최근 프로젝트</div>
        <div className="recent">
          {app.locals.map((item) => (
            <button
              key={item.id}
              className={'nav-item recent-link ' + (item.id === app.project?.id ? 'highlighted' : '')}
              onClick={() => nav(item.id)}
            >
              <span className="local-indicator">임시</span>
              <span className="truncate">{item.title}</span>
            </button>
          ))}
          {filed.length || app.locals.length ? (
            filed.slice(0, 18).map((item) => (
              <button
                key={item.id}
                className={'nav-item recent-link ' + (item.id === app.project?.id ? 'highlighted' : '')}
                onClick={() => nav('p/' + item.id)}
              >
                {item.starred && <Star size={13} fill="currentColor" />}
                <span className="truncate">{item.title}</span>
              </button>
            ))
          ) : (
            <p className="recent-note">
              {app.signed
                ? '첫 프로젝트를 시작해 보세요.'
                : '로그인하면 탐색한 프로젝트가 여기에 표시됩니다.'}
            </p>
          )}
        </div>
        <div className="side-foot">
          <div className="side-prefs">
            <button className="nav-item" onClick={() => app.show(app.signed ? 'settings' : 'login')}>
              <Settings />
              설정
            </button>
            <Appearance />
          </div>
          <button className="profile" onClick={() => app.show(app.signed ? 'settings' : 'login')}>
            <span className={'avatar' + (app.signed ? ' member' : '')}>
              {app.session.user?.email[0].toUpperCase() || <UserRound size={16} />}
            </span>
            <span className="truncate">
              {app.session.user?.email ?? '게스트'}
              <small>{app.signed ? '개인 작업 공간' : '로그인 또는 가입'}</small>
            </span>
            <ChevronRight size={15} />
          </button>
        </div>
      </aside>
    </>
  )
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
          <button className="brand" onClick={() => app.home()}>
            <Brand />
            idk
          </button>
        ) : (
          <button className="root-link" onClick={() => app.home()}>
            작업 공간
          </button>
        )}
        {p && (
          <>
            <ChevronRight size={14} />
            <Menu
              trigger={
                <button className="crumb-title">
                  <strong className="truncate">{p.title}</strong>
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
                          if (
                            window.confirm('이 탭의 임시 비교를 지울까요? 저장하지 않은 변경은 사라집니다.')
                          )
                            app.discardLocal(p.id)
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
                        run: () => app.show('delete'),
                        danger: true,
                      },
                    ]
                  : []),
              ]}
            />
            {temporary && (
              <span
                className="local-indicator"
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
          <span className="offline" title="서버 연결을 확인해 주세요.">
            <CloudOff size={15} />
            오프라인
          </span>
        )}
        {!!p?.state.rounds.length && (
          <button
            className="ghost small notebook-link"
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
            className="secondary small"
            disabled={app.creating}
            onClick={() => app.safe(app.saveSample)}
          >
            {app.signed ? '내 공간에 저장' : '로그인하고 저장'}
          </button>
        )}
        {!p && (
          <button
            className="ghost small import-idk"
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
            className="ghost small open-project"
            onClick={() => app.show(app.signed ? 'project' : 'login')}
          >
            <FolderGit2 size={16} />
            프로젝트 가져오기
          </button>
        )}
        {!app.signed && !p && (
          <button className="dark-button small" onClick={() => app.show('login')}>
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
          <button className="ghost" onClick={close}>
            취소
          </button>
          <button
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
        <button className="primary" disabled={!title.trim() || busy}>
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
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      const current = appRef.current
      if (current.overlay || document.querySelector('[role=dialog],[role=menu]')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        current.home()
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        current.show('search')
      }
      if (e.key === 'Escape' && current.sidebar && current.compact) current.toggle(false)
    }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [])
  return (
    <div className={'shell ' + (app.sidebar ? 'expanded' : 'collapsed') + ' ' + app.page}>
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
              className="textlink"
              onClick={() =>
                app.project && saveFile('작업 사본.json', JSON.stringify(app.project), 'application/json')
              }
            >
              사본 내보내기
            </button>
            <button
              className="textlink"
              onClick={() => {
                if (confirm('저장하지 않은 변경을 버리고 최신본을 열까요?')) location.reload()
              }}
            >
              변경 버리기
            </button>
          </div>
        )}
        <Recovery key={app.project?.id ?? app.page}>
          {!app.loaded || app.loading ? (
            <Busy />
          ) : app.page === 'workspace' && app.project ? (
            <Suspense fallback={<Busy />}>
              <WorkspacePage key={app.project.id} />
            </Suspense>
          ) : app.page === 'projects' ? (
            <Suspense fallback={<Busy />}>
              <Library />
            </Suspense>
          ) : (
            <Home />
          )}
        </Recovery>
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
            ) : app.overlay === 'search' ? (
              <SearchLibrary />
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
      {app.toast && (
        <div className="toast" role="status">
          {app.toast}
          <IconButton label="알림 닫기" onClick={() => app.notify('')}>
            <X size={14} />
          </IconButton>
        </div>
      )}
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
