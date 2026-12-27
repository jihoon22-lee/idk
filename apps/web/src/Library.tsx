import { useState, useEffect } from 'react'
import {
  Archive,
  ArrowUpRight,
  Folder,
  Plus,
  Star,
  ArchiveRestore,
  Trash2,
  Search,
  PanelsTopLeft,
  NotebookPen,
  ChartNoAxesCombined,
  CodeXml,
  PenLine,
  Ellipsis,
  Pin,
  Layers,
  RotateCcw,
  CheckCheck,
  LoaderCircle,
  ArrowRight,
  FolderGit2,
  RefreshCw,
  Compass,
  X,
} from 'lucide-react'
import { formats, type ProjectInfo, type Bucket, type ProjectMatch } from '@idk/contracts'
import { useApp } from './state.tsx'
import { Modal, Empty, Menu, IconButton, relative, nav, failText } from './common.tsx'
import { api } from './api.ts'
import './library.css'

const icons = {
  prototype: PanelsTopLeft,
  plan: NotebookPen,
  code: CodeXml,
  data: ChartNoAxesCombined,
  decision: CheckCheck,
  idea: Compass,
  research: Search,
  document: PenLine,
}
const filters = [
  ['active', '진행 목록', Layers],
  ['stars', '즐겨찾기', Star],
  ['archive', '보관함', Archive],
  ['trash', '휴지통', Trash2],
] as const
const match = (p: ProjectInfo, q: string) =>
  [p.title, p.info?.caption, p.info?.next, p.info?.format && formats[p.info.format]]
    .join(' ')
    .toLowerCase()
    .includes(q.trim().toLowerCase())
export default function Library() {
  const app = useApp()
  const [query, search] = useState('')
  const [filter, choose] = useState<Bucket | 'stars'>('active')
  const [sort, order] = useState('recent')
  const [target, confirm] = useState<ProjectInfo>()
  const [busy, wait] = useState('')
  const [limit, more] = useState(24)
  const scope = (p: ProjectInfo) =>
    filter === 'stars' ? p.starred && p.bucket !== 'trash' : (p.bucket ?? 'active') === filter
  const items = app.projects
    .filter((p) => scope(p) && match(p, query))
    .sort((a, b) =>
      sort === 'name'
        ? a.title.localeCompare(b.title, 'ko')
        : sort === 'size'
          ? (b.info?.candidates ?? 0) - (a.info?.candidates ?? 0)
          : b.updatedAt.localeCompare(a.updatedAt),
    )
  const active = app.projects.filter((p) => !p.bucket || p.bucket === 'active')
  function act(id: string, work: () => Promise<unknown>) {
    if (busy) return
    wait(id)
    app.safe(async () => {
      try {
        await work()
      } finally {
        wait('')
      }
    })
  }
  function file(p: ProjectInfo, bucket: Bucket) {
    act(p.id, async () => {
      await app.fileProject(p, { bucket, revision: p.revision })
      app.notify(
        bucket === 'active'
          ? '진행 목록으로 복원했습니다.'
          : bucket === 'trash'
            ? '휴지통으로 옮겼습니다.'
            : '보관함으로 옮겼습니다.',
      )
    })
  }
  return (
    <main className="library page-max">
      <div className="lib-header">
        <div>
          <h1>내 프로젝트</h1>
          <p>
            {active.length
              ? '진행 목록 ' +
                active.length +
                '개 · 확정한 결과가 있는 프로젝트 ' +
                active.filter((p) => p.info?.progress === 'decided').length +
                '개'
              : '저장한 탐색과 결정에서 다시 시작하세요.'}
          </p>
        </div>
        <button className="primary" onClick={() => app.home()}>
          <Plus size={17} />새 탐색
        </button>
      </div>
      {!app.signed ? (
        <Empty
          title="개인 작업 공간"
          icon={<FolderGit2 />}
          description="로그인하고 저장한 프로젝트를 불러오세요."
        >
          <button className="secondary" onClick={() => app.show('login')}>
            로그인
          </button>
        </Empty>
      ) : (
        <>
          <nav className="lib-tabs" aria-label="프로젝트 분류">
            {filters.map(([id, label, Icon]) => (
              <button
                key={id}
                aria-pressed={filter === id}
                onClick={() => {
                  choose(id)
                  search('')
                  more(24)
                }}
              >
                <Icon size={16} />
                {label}
              </button>
            ))}
            <IconButton
              label="프로젝트 목록 새로고침"
              disabled={!!busy}
              onClick={() => act('refresh', app.refreshProjects)}
            >
              <RefreshCw className={busy === 'refresh' ? 'spin' : ''} size={16} />
            </IconButton>
          </nav>
          <div className="lib-tools">
            <div className="search-input">
              <Search size={17} />
              <input
                type="search"
                aria-label="프로젝트 검색"
                value={query}
                placeholder="프로젝트 제목, 요청, 형식으로 찾기"
                onChange={(e) => {
                  search(e.target.value)
                  more(24)
                }}
              />
            </div>
            <select
              aria-label="목록 정렬"
              className="lib-sort"
              value={sort}
              onChange={(e) => order(e.target.value)}
            >
              <option value="recent">최근 수정순</option>
              <option value="name">이름순</option>
              <option value="size">후보 많은 순</option>
            </select>
          </div>
          {filter === 'trash' && (
            <p className="lib-note">
              휴지통은 자동으로 비워지지 않습니다. 영구 삭제 전까지 저장 한도에 포함됩니다.
            </p>
          )}
          {!items.length ? (
            <Empty
              title={
                query
                  ? '검색 결과가 없습니다.'
                  : filter === 'trash'
                    ? '휴지통이 비어 있습니다.'
                    : filter === 'archive'
                      ? '보관된 프로젝트가 없습니다.'
                      : filter === 'stars'
                        ? '자주 쓰는 프로젝트에 별을 표시하세요.'
                        : '첫 탐색을 시작해 보세요.'
              }
              description={query ? '검색 범위를 넓혀 후보와 결정도 찾아보세요.' : undefined}
            >
              {query || filter === 'active' ? (
                <button className="secondary" onClick={() => (query ? app.show('search') : app.home())}>
                  {query ? '전체 내용 검색' : '새 탐색'}
                </button>
              ) : null}
            </Empty>
          ) : (
            <section aria-label="프로젝트 목록" className="lib-grid">
              {items.slice(0, limit).map((p) => {
                const trash = p.bucket === 'trash',
                  archived = p.bucket === 'archive',
                  type = p.info?.format
                const Icon = type ? icons[type] : Folder
                return (
                  <article
                    key={p.id}
                    className={'library-entry ' + (type ?? 'empty-entry') + (trash ? ' in-trash' : '')}
                  >
                    <div className="lib-card-top">
                      <span className="lib-type">
                        <i>
                          <Icon size={18} />
                        </i>
                        {type ? formats[type] : '프로젝트'}
                      </span>
                      {!trash && (
                        <IconButton
                          label={p.starred ? '즐겨찾기에서 제거' : '즐겨찾기에 추가'}
                          aria-pressed={!!p.starred}
                          className={p.starred ? 'lit' : ''}
                          disabled={!!busy}
                          onClick={() => act(p.id, () => app.fileProject(p, { starred: !p.starred }))}
                        >
                          <Star fill={p.starred ? 'currentColor' : 'none'} size={16} />
                        </IconButton>
                      )}
                      {trash ? (
                        <IconButton label="영구 삭제" onClick={() => confirm(p)}>
                          <Trash2 size={16} />
                        </IconButton>
                      ) : (
                        <Menu
                          align="end"
                          trigger={
                            <button className="icon-btn" aria-label={p.title + ' 작업'} disabled={!!busy}>
                              <Ellipsis size={18} />
                            </button>
                          }
                          options={[
                            {
                              label: archived ? '진행 목록으로 복원' : '보관함으로 이동',
                              icon: archived ? <ArchiveRestore /> : <Archive />,
                              run: () => file(p, archived ? 'active' : 'archive'),
                            },
                            {
                              label: '휴지통으로 이동',
                              icon: <Trash2 />,
                              danger: true,
                              run: () => file(p, 'trash'),
                            },
                          ]}
                        />
                      )}
                    </div>
                    <button className="lib-card-title" disabled={trash} onClick={() => nav('p/' + p.id)}>
                      <strong>{p.title}</strong>
                      <span>
                        {p.info?.next
                          ? '다음 · ' + p.info.next
                          : p.info?.caption || '작업 공간을 열어 탐색을 이어가세요.'}
                      </span>
                    </button>
                    <div className="lib-card-footer">
                      {trash ? (
                        <button disabled={!!busy} className="textlink" onClick={() => file(p, 'active')}>
                          <RotateCcw size={14} />
                          복원
                        </button>
                      ) : (
                        <>
                          {p.info?.progress === 'decided' ? (
                            <strong className="lib-done">
                              <CheckCheck size={15} />
                              확정
                            </strong>
                          ) : (
                            <span>
                              <Layers size={14} />
                              후보 {p.info?.candidates ?? '–'}
                            </span>
                          )}
                          {!!p.info?.pins && (
                            <span>
                              <Pin size={14} />
                              고정 {p.info.pins}
                            </span>
                          )}
                        </>
                      )}
                      <time dateTime={p.updatedAt}>{relative(p.updatedAt)}</time>
                    </div>
                  </article>
                )
              })}
            </section>
          )}
          {items.length > limit && (
            <button className="secondary lib-more" onClick={() => more((n) => n + 24)}>
              프로젝트 더 보기
            </button>
          )}
          {target && (
            <Modal
              title="이 프로젝트를 영구 삭제할까요?"
              close={() => {
                if (!busy) confirm(undefined)
              }}
            >
              <p className="sub">
                ‘{target.title}’의 탐색, 저장 지점과 실행 기록이 사라집니다. 첨부 보관함과 원본 소스, 이미
                공개한 결과는 남습니다. 이 작업은 되돌릴 수 없습니다.
              </p>
              <div className="row end">
                <button className="ghost" disabled={!!busy} onClick={() => confirm(undefined)}>
                  취소
                </button>
                <button
                  className="primary danger-fill"
                  disabled={!!busy}
                  onClick={() =>
                    act(target.id, async () => {
                      await app.purgeProject(target)
                      confirm(undefined)
                    })
                  }
                >
                  영구 삭제
                </button>
              </div>
            </Modal>
          )}
        </>
      )}
    </main>
  )
}

export function SearchLibrary() {
  const app = useApp()
  const [q, type] = useState('')
  const [found, results] = useState<{ items: ProjectMatch[]; more: boolean }>()
  const [error, fail] = useState('')
  const [cursor, focus] = useState(0)
  const needle = q.trim()
  const items = needle
    ? (found?.items ?? [])
    : app.projects
        .filter((p) => p.bucket !== 'trash')
        .slice(0, 8)
        .map((p) => ({ id: p.id, title: p.title, label: p.info?.caption || relative(p.updatedAt) }))
  useEffect(() => {
    results(undefined)
    fail('')
    focus(0)
    if (!needle || !app.signed) return
    const ctl = new AbortController()
    const id = setTimeout(() => {
      void api<{ items: ProjectMatch[]; more: boolean }>('find', 'POST', { q: needle }, ctl.signal)
        .then((data) => {
          if (!ctl.signal.aborted) results(data)
        })
        .catch((e) => {
          if (!ctl.signal.aborted) fail(failText(e))
        })
    }, 220)
    return () => {
      clearTimeout(id)
      ctl.abort()
    }
  }, [q, app.signed])
  useEffect(() => {
    document.getElementById('project-hit-' + cursor)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])
  return (
    <Modal title="검색" close={() => app.show(undefined)}>
      <div className="lib-find">
        <div className="search-input">
          <Search size={17} />
          <input
            type="search"
            role="combobox"
            aria-label="내 작업 검색"
            aria-autocomplete="list"
            aria-expanded={!!items.length}
            aria-controls="project-hits"
            aria-activedescendant={items[cursor] ? 'project-hit-' + cursor : undefined}
            value={q}
            maxLength={120}
            autoFocus
            placeholder="프로젝트, 요청, 후보 제목, 결정으로 찾기"
            onChange={(e) => {
              type(e.target.value)
              results(undefined)
              focus(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !items.length) return
              if (e.key === 'Enter') {
                e.preventDefault()
                app.openMatch(items[cursor])
              }
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                focus((cursor + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
              }
            }}
          />
          {needle && !found && !error && app.signed ? (
            <LoaderCircle className="spin" size={16} />
          ) : q ? (
            <IconButton label="검색어 지우기" onClick={() => type('')}>
              <X size={16} />
            </IconButton>
          ) : null}
        </div>
        <p aria-live="polite">
          {error ||
            (needle
              ? found
                ? '검색 결과 ' + items.length + (found.more ? '+' : '') + '개 · 최근 탐색부터 표시'
                : '최근 150회와 후보에서 찾습니다.'
              : '최근 프로젝트')}
        </p>
        <div id="project-hits" role="listbox" aria-label="찾은 작업">
          {items.map((hit, index) => (
            <button
              key={index}
              id={'project-hit-' + index}
              role="option"
              aria-selected={cursor === index}
              onMouseMove={() => focus(index)}
              onClick={() => app.openMatch(hit)}
              className="lib-hit"
            >
              {'roundId' in hit && hit.roundId ? <ArrowUpRight size={17} /> : <Folder size={17} />}
              <span>
                <strong>{hit.title}</strong>
                {hit.title !== hit.label && <small>{hit.label}</small>}
              </span>
              <ArrowRight size={15} />
            </button>
          ))}
        </div>
        {!app.signed ? (
          <button className="secondary" onClick={() => app.show('login')}>
            로그인 후 내 작업 찾기
          </button>
        ) : !items.length && found ? (
          <p>검색어를 바꿔 보세요. 휴지통에 있는 프로젝트는 검색되지 않습니다.</p>
        ) : null}
      </div>
    </Modal>
  )
}
