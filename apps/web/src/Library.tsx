import { useState, useEffect } from 'react'
import {
  Archive,
  ArrowUpRight,
  Copy,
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
  Image as ImageIcon,
  Network,
  Presentation,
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
import { formats, type Format, type ProjectInfo, type Bucket, type ProjectMatch } from '@idk/contracts'
import { contentOf } from '@idk/engine'
import { useApp } from './state.tsx'
import { Modal, Empty, Menu, IconButton, relative, nav, failText, classNames, clean } from './common.tsx'
import { askConfirm, askPrompt } from './ConfirmDialog.tsx'
import { LibrarySkeleton } from './ui/Skeleton.tsx'
import * as apiModule from './api.ts'
import { api } from './api.ts'

const icons: Record<Format, typeof PanelsTopLeft> = {
  prototype: PanelsTopLeft,
  plan: NotebookPen,
  code: CodeXml,
  data: ChartNoAxesCombined,
  decision: CheckCheck,
  idea: Compass,
  research: Search,
  document: PenLine,
  image: ImageIcon,
  diagram: Network,
  slide: Presentation,
}

const typeTone: Record<Format | 'default', { text: string; box: string }> = {
  prototype: { text: 'text-link', box: 'bg-accent-soft' },
  idea: { text: 'text-good', box: 'bg-good-bg' },
  research: { text: 'text-good', box: 'bg-good-bg' },
  code: { text: 'text-sky-800 dark:text-sky-300', box: 'bg-sky-100 dark:bg-sky-950/70' },
  data: { text: 'text-sky-800 dark:text-sky-300', box: 'bg-sky-100 dark:bg-sky-950/70' },
  document: { text: 'text-caution', box: 'bg-caution-bg' },
  decision: { text: 'text-caution', box: 'bg-caution-bg' },
  plan: { text: 'text-fuchsia-800 dark:text-fuchsia-300', box: 'bg-fuchsia-100 dark:bg-fuchsia-950/60' },
  image: { text: 'text-rose-800 dark:text-rose-300', box: 'bg-rose-100 dark:bg-rose-950/60' },
  diagram: { text: 'text-teal-800 dark:text-teal-300', box: 'bg-teal-100 dark:bg-teal-950/60' },
  slide: { text: 'text-amber-800 dark:text-amber-300', box: 'bg-amber-100 dark:bg-amber-950/60' },
  default: { text: 'text-link', box: 'bg-accent-soft' },
}

const filters = [
  ['active', '진행 목록', Layers],
  ['stars', '즐겨찾기', Star],
  ['archive', '보관함', Archive],
  ['trash', '휴지통', Trash2],
] as const

const formatChips = [
  ['all', '전체'],
  ['idea', '아이디어'],
  ['plan', '제품 기획'],
  ['research', '정보 조사'],
  ['prototype', '프로토타입'],
  ['document', '문서'],
  ['code', '코드'],
  ['data', '표'],
  ['decision', '의사결정'],
  ['image', '이미지'],
  ['diagram', '다이어그램'],
  ['slide', '슬라이드'],
] as const

type FormatChip = (typeof formatChips)[number][0]

const match = (p: ProjectInfo, q: string) =>
  [p.title, p.info?.caption, p.info?.next, p.info?.format && formats[p.info.format]]
    .join(' ')
    .toLowerCase()
    .includes(q.trim().toLowerCase())

export default function Library() {
  const app = useApp()
  const [query, search] = useState('')
  const [filter, choose] = useState<Bucket | 'stars'>('active')
  const [formatFilter, setFormatFilter] = useState<FormatChip>('all')
  const [sort, order] = useState('recent')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [busy, wait] = useState('')
  const [limit, more] = useState(24)

  const scope = (p: ProjectInfo) =>
    filter === 'stars' ? p.starred && p.bucket !== 'trash' : (p.bucket ?? 'active') === filter
  const formatMatch = (p: ProjectInfo) => formatFilter === 'all' || p.info?.format === formatFilter
  const items = app.projects
    .filter((p) => scope(p) && formatMatch(p) && match(p, query))
    .sort((a, b) =>
      sort === 'name'
        ? a.title.localeCompare(b.title, 'ko')
        : sort === 'size'
          ? (b.info?.candidates ?? 0) - (a.info?.candidates ?? 0)
          : b.updatedAt.localeCompare(a.updatedAt),
    )
  const active = app.projects.filter((p) => !p.bucket || p.bucket === 'active')
  const trashItems = app.projects.filter((p) => p.bucket === 'trash')
  const selectedProjects = items.filter((p) => selectedIds.has(p.id))

  useEffect(() => {
    setSelectedIds((prev) => {
      if (!prev.size) return prev
      const visible = new Set(items.map((p) => p.id))
      const next = new Set([...prev].filter((id) => visible.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [filter, formatFilter, app.projects.length])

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

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectAll() {
    const visible = items.slice(0, limit)
    const allSelected = visible.length > 0 && visible.every((p) => selectedIds.has(p.id))
    setSelectedIds(allSelected ? new Set() : new Set(visible.map((p) => p.id)))
  }

  function bulkFile(bucket: Bucket) {
    if (!selectedProjects.length || busy) return
    act('bulk', async () => {
      let moved = 0
      for (const p of selectedProjects) {
        await app.fileProject(p, { bucket, revision: p.revision })
        moved++
      }
      setSelectedIds(new Set())
      app.notify(
        bucket === 'active'
          ? `${moved}개 프로젝트를 복원했습니다.`
          : bucket === 'trash'
            ? `${moved}개 프로젝트를 휴지통으로 옮겼습니다.`
            : `${moved}개 프로젝트를 보관함으로 옮겼습니다.`,
      )
    })
  }

  async function bulkPurge(targets: ProjectInfo[], label: string) {
    if (!targets.length || busy) return
    const ok = await askConfirm({
      title: label,
      message: `선택한 프로젝트 ${targets.length}개를 모두 영구 삭제할까요?\n탐색, 저장 지점과 실행 기록이 사라지며 되돌릴 수 없습니다.`,
      confirmLabel: '모두 영구 삭제',
      danger: true,
    })
    if (!ok) return
    act('bulk-purge', async () => {
      for (const p of targets) {
        await app.purgeProject(p)
      }
      setSelectedIds(new Set())
      app.notify(`${targets.length}개 프로젝트를 영구 삭제했습니다.`)
    })
  }

  async function renameProject(p: ProjectInfo) {
    const updated = await askPrompt({
      title: '프로젝트 이름 바꾸기',
      label: '프로젝트 이름',
      defaultValue: p.title,
      maxLength: 200,
      confirmLabel: '저장',
    })
    const nextTitle = updated?.trim()
    if (!nextTitle || nextTitle === p.title) return
    act(p.id, async () => {
      const full = await apiModule.get(p.id)
      await apiModule.update(p.id, apiModule.mutation(full, { ...full, title: nextTitle }))
      await app.refreshProjects()
      app.notify('프로젝트 이름을 바꿨습니다.')
    })
  }

  function duplicateProject(p: ProjectInfo) {
    act(p.id, async () => {
      const [full, runs] = await Promise.all([apiModule.get(p.id), apiModule.jobs(p.id, 'all')])
      const clonedState = {
        ...full.state,
        unconfirmed: undefined,
        rounds: full.state.rounds.map((r) => ({
          ...r,
          chat: undefined,
          candidates: r.candidates.map((c) => {
            const artifact = contentOf(c, runs)
            return {
              ...c,
              content: artifact ?? c.content,
              ticket: undefined,
              buildTicket: undefined,
              appliedTicket: undefined,
              submitError: undefined,
            }
          }),
        })),
      }
      await apiModule.create(clean(p.title, 185) + ' (복사본)', clonedState)
      await app.refreshProjects()
      app.notify('프로젝트를 복제했습니다.')
    })
  }

  return (
    <main className="mx-auto w-[calc(100%-32px)] animate-[idk-fade_160ms_ease-out] pt-[clamp(26px,6vh,72px)] pb-16 [container-type:inline-size] min-[761px]:w-[min(1056px,calc(100%-84px))]">
      <div className="mb-6 flex items-center justify-between gap-3 @[571px]:mb-8">
        <div>
          <h1 className="text-[23px] leading-snug font-bold tracking-[-0.045em] text-ink @[571px]:text-[28px]">
            내 프로젝트
          </h1>
          <p className="mt-1.5 text-xs text-muted @[571px]:text-sm">
            {active.length
              ? '진행 목록 ' +
                active.length +
                '개 · 확정한 결과가 있는 프로젝트 ' +
                active.filter((p) => p.info?.progress === 'decided').length +
                '개'
              : '저장한 탐색과 결정에서 다시 시작하세요.'}
          </p>
        </div>
        <button
          type="button"
          className="primary shrink-0 max-sm:px-3 max-sm:text-[13px]"
          onClick={() => app.home()}
        >
          <Plus size={17} />새 탐색
        </button>
      </div>
      {!app.signed ? (
        <Empty
          title="개인 작업 공간"
          icon={<FolderGit2 />}
          description="로그인하고 저장한 프로젝트를 불러오세요."
        >
          <button type="button" className="secondary" onClick={() => app.show('login')}>
            로그인
          </button>
        </Empty>
      ) : (
        <>
          <nav
            className="flex min-w-0 items-center gap-4 overflow-x-auto border-b border-line [scrollbar-width:none] @[571px]:gap-6"
            aria-label="프로젝트 분류"
          >
            {filters.map(([id, label, Icon]) => (
              <button
                type="button"
                key={id}
                aria-pressed={filter === id}
                className="inline-flex h-11 flex-none items-center gap-1.5 border-b-2 border-transparent text-[13px] font-medium whitespace-nowrap text-muted transition-colors hover:text-ink aria-pressed:border-accent aria-pressed:font-semibold aria-pressed:text-link @[571px]:text-sm [&>svg]:hidden @[571px]:[&>svg]:block"
                onClick={() => {
                  choose(id)
                  setSelectedIds(new Set())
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
              className="ml-auto flex-none"
              disabled={!!busy}
              onClick={() => act('refresh', app.refreshProjects)}
            >
              <RefreshCw className={busy === 'refresh' ? 'spin' : ''} size={16} />
            </IconButton>
          </nav>
          <div className="mt-4 mb-3 flex items-center justify-between gap-2.5 @[571px]:mt-5">
            <div className="search-input m-0 h-10 max-w-[400px] flex-1 rounded-[11px] py-0">
              <Search size={17} />
              <input
                type="search"
                aria-label="프로젝트 검색"
                className="min-w-0 text-base sm:text-sm"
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
              className="h-10 max-w-[116px] min-w-0 cursor-pointer rounded-[11px] border border-edge bg-panel px-2 text-base text-ink transition-colors hover:border-edge-strong focus:border-accent sm:max-w-[140px] sm:px-2.5 sm:text-[13px]"
              value={sort}
              onChange={(e) => order(e.target.value)}
            >
              <option value="recent">최근 수정순</option>
              <option value="name">이름순</option>
              <option value="size">후보 많은 순</option>
            </select>
          </div>
          <div
            role="group"
            aria-label="형식 필터"
            className="mb-4 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]"
          >
            {formatChips.map(([id, label]) => (
              <button
                type="button"
                key={id}
                aria-pressed={formatFilter === id}
                className="flex-none rounded-full border border-edge bg-panel px-3 py-1 text-xs font-medium text-body transition-colors hover:border-edge-strong hover:text-ink aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:font-semibold aria-pressed:text-link"
                onClick={() => {
                  setFormatFilter(id)
                  more(24)
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {filter === 'trash' && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-soft px-3.5 py-2.5 text-[13px] text-muted">
              <span>휴지통은 자동으로 비워지지 않습니다. 영구 삭제 전까지 저장 한도에 포함됩니다.</span>
              {trashItems.length > 0 && (
                <button
                  type="button"
                  className="ghost small text-error hover:bg-error-bg"
                  disabled={!!busy}
                  onClick={() => void bulkPurge(trashItems, '휴지통 비우기')}
                >
                  <Trash2 size={14} />
                  휴지통 비우기
                </button>
              )}
            </div>
          )}
          {selectedProjects.length > 0 && (
            <div
              role="region"
              aria-label="선택한 프로젝트 일괄 작업"
              className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-edge bg-accent-soft/75 px-3.5 py-2.5 text-[13px]"
            >
              <div className="flex items-center gap-2">
                <strong className="font-semibold text-link tabular-nums">
                  {selectedProjects.length}개 선택됨
                </strong>
                <button type="button" className="textlink text-xs" onClick={toggleSelectAll}>
                  {items.slice(0, limit).every((p) => selectedIds.has(p.id)) ? '선택 해제' : '전체 선택'}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {filter === 'trash' ? (
                  <>
                    <button
                      type="button"
                      className="secondary small"
                      disabled={!!busy}
                      onClick={() => bulkFile('active')}
                    >
                      <RotateCcw size={14} />
                      복원
                    </button>
                    <button
                      type="button"
                      className="primary danger-fill small"
                      disabled={!!busy}
                      onClick={() => void bulkPurge(selectedProjects, '선택한 프로젝트 영구 삭제')}
                    >
                      <Trash2 size={14} />
                      영구 삭제
                    </button>
                  </>
                ) : (
                  <>
                    {filter === 'archive' ? (
                      <button
                        type="button"
                        className="secondary small"
                        disabled={!!busy}
                        onClick={() => bulkFile('active')}
                      >
                        <ArchiveRestore size={14} />
                        복원
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="secondary small"
                        disabled={!!busy}
                        onClick={() => bulkFile('archive')}
                      >
                        <Archive size={14} />
                        보관함으로 이동
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary small text-error"
                      disabled={!!busy}
                      onClick={() => bulkFile('trash')}
                    >
                      <Trash2 size={14} />
                      휴지통으로 이동
                    </button>
                  </>
                )}
                <IconButton label="일괄 선택 닫기" onClick={() => setSelectedIds(new Set())}>
                  <X size={15} />
                </IconButton>
              </div>
            </div>
          )}
          {busy === 'refresh' && !items.length ? (
            <LibrarySkeleton />
          ) : !items.length ? (
            <Empty
              title={
                query || formatFilter !== 'all'
                  ? '조건에 맞는 프로젝트가 없습니다.'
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
              {formatFilter !== 'all' ? (
                <button type="button" className="secondary" onClick={() => setFormatFilter('all')}>
                  전체 형식 보기
                </button>
              ) : query || filter === 'active' ? (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => (query ? app.show('search') : app.home())}
                >
                  {query ? '전체 내용 검색' : '새 탐색'}
                </button>
              ) : null}
            </Empty>
          ) : (
            <section
              aria-label="프로젝트 목록"
              className="grid grid-cols-1 gap-3 @[571px]:grid-cols-2 @[571px]:gap-4 @[831px]:grid-cols-3"
            >
              {items.slice(0, limit).map((p) => {
                const trash = p.bucket === 'trash'
                const archived = p.bucket === 'archive'
                const type = p.info?.format
                const Icon = type ? icons[type] : Folder
                const tone = typeTone[type ?? 'default']
                const isSelected = selectedIds.has(p.id)
                return (
                  <article
                    key={p.id}
                    className={classNames(
                      'library-entry relative flex flex-col overflow-hidden rounded-[18px] border bg-panel p-4 transition-[border-color,box-shadow] duration-150 focus-within:border-edge-strong focus-within:shadow-card hover:border-edge-strong hover:shadow-card @[571px]:p-[18px]',
                      isSelected ? 'border-accent ring-2 ring-accent/15' : 'border-edge',
                      trash && 'in-trash',
                    )}
                  >
                    <div className="-mt-1 -mr-1 mb-3.5 flex items-center gap-1.5">
                      <label className="relative z-1 -ml-1.5 inline-flex min-h-8 min-w-8 cursor-pointer items-center justify-center rounded-xs hover:bg-surface-hover">
                        <input
                          type="checkbox"
                          className="h-4 w-4 shrink-0 cursor-pointer accent-accent"
                          aria-label={p.title + ' 선택'}
                          checked={isSelected}
                          disabled={!!busy}
                          onChange={() => toggleSelect(p.id)}
                        />
                      </label>
                      <span
                        className={classNames(
                          'mr-auto flex items-center gap-2 text-[13px] font-semibold',
                          tone.text,
                        )}
                      >
                        <i
                          className={classNames(
                            'grid h-8.5 w-8.5 place-items-center rounded-[10px]',
                            tone.box,
                          )}
                        >
                          <Icon size={18} />
                        </i>
                        {type ? formats[type] : '프로젝트'}
                      </span>
                      {!trash && (
                        <IconButton
                          label={p.starred ? '즐겨찾기에서 제거' : '즐겨찾기에 추가'}
                          aria-pressed={!!p.starred}
                          className={classNames('relative z-1', p.starred && 'text-caution')}
                          disabled={!!busy}
                          onClick={() => act(p.id, () => app.fileProject(p, { starred: !p.starred }))}
                        >
                          <Star fill={p.starred ? 'currentColor' : 'none'} size={16} />
                        </IconButton>
                      )}
                      {trash ? (
                        <IconButton
                          label="영구 삭제"
                          className="relative z-1"
                          onClick={() => {
                            void askConfirm({
                              title: '이 프로젝트를 영구 삭제할까요?',
                              message: `‘${p.title}’의 탐색, 저장 지점과 실행 기록이 사라집니다. 첨부 보관함과 원본 소스, 이미 공개한 결과는 남습니다. 이 작업은 되돌릴 수 없습니다.`,
                              confirmLabel: '영구 삭제',
                              danger: true,
                            }).then((ok) => {
                              if (ok) act(p.id, () => app.purgeProject(p))
                            })
                          }}
                        >
                          <Trash2 size={16} />
                        </IconButton>
                      ) : (
                        <Menu
                          align="end"
                          trigger={
                            <button
                              type="button"
                              className="icon-btn relative z-1"
                              aria-label={p.title + ' 작업'}
                              disabled={!!busy}
                            >
                              <Ellipsis size={18} />
                            </button>
                          }
                          options={[
                            {
                              label: '이름 바꾸기',
                              icon: <PenLine />,
                              run: () => void renameProject(p),
                            },
                            {
                              label: '복제',
                              icon: <Copy />,
                              run: () => duplicateProject(p),
                            },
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
                    <button
                      type="button"
                      className={classNames(
                        'lib-card-title block w-full min-w-0 text-left disabled:opacity-100',
                        !trash && "after:absolute after:inset-0 after:content-['']",
                      )}
                      disabled={trash}
                      onClick={() => nav('p/' + p.id)}
                    >
                      <strong className="line-clamp-2 text-[17px] leading-snug font-bold tracking-[-0.03em] break-words text-ink">
                        {p.title}
                      </strong>
                      <span className="mt-1.5 mb-5 line-clamp-2 text-[13px] leading-relaxed break-words text-muted">
                        {p.info?.next
                          ? '다음 · ' + p.info.next
                          : p.info?.caption || '작업 공간을 열어 탐색을 이어가세요.'}
                      </span>
                    </button>
                    <div className="mt-auto flex items-center gap-3 border-t border-line pt-3 text-xs text-muted">
                      {trash ? (
                        <button
                          type="button"
                          disabled={!!busy}
                          className="textlink relative z-1 inline-flex items-center gap-1"
                          onClick={() => file(p, 'active')}
                        >
                          <RotateCcw size={14} />
                          복원
                        </button>
                      ) : (
                        <>
                          {p.info?.progress === 'decided' ? (
                            <strong className="inline-flex items-center gap-1 font-semibold text-good">
                              <CheckCheck size={15} />
                              확정
                            </strong>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <Layers size={14} />
                              후보 {p.info?.candidates ?? '–'}
                            </span>
                          )}
                          {!!p.info?.pins && (
                            <span className="inline-flex items-center gap-1">
                              <Pin size={14} />
                              고정 {p.info.pins}
                            </span>
                          )}
                        </>
                      )}
                      <time className="ml-auto" dateTime={p.updatedAt}>
                        {relative(p.updatedAt)}
                      </time>
                    </div>
                  </article>
                )
              })}
            </section>
          )}
          {(items.length > limit || app.hasMoreProjects) && (
            <button
              type="button"
              className="secondary mx-auto my-6 flex"
              disabled={!!busy}
              onClick={() => {
                if (items.length > limit) {
                  more((n) => n + 24)
                } else if (app.hasMoreProjects) {
                  act('more', async () => {
                    await app.loadMoreProjects()
                    more((n) => n + 24)
                  })
                }
              }}
            >
              프로젝트 더 보기
            </button>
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
      <div className="grid min-w-0 gap-3">
        <div className="search-input m-0 py-1.5">
          <Search size={17} />
          <input
            type="search"
            role="combobox"
            className="h-8 min-w-0 flex-1 text-base sm:text-sm"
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
        <p className="text-[13px] text-muted" aria-live="polite">
          {error ||
            (needle
              ? found
                ? '검색 결과 ' + items.length + (found.more ? '+' : '') + '개 · 최근 탐색부터 표시'
                : '최근 150회와 후보에서 찾습니다.'
              : '최근 프로젝트')}
        </p>
        <div
          id="project-hits"
          role="listbox"
          aria-label="찾은 작업"
          className="max-h-[min(50dvh,435px)] min-w-0 overflow-auto"
        >
          {items.map((hit, index) => (
            <button
              type="button"
              key={index}
              id={'project-hit-' + index}
              role="option"
              aria-selected={cursor === index}
              onMouseMove={() => focus(index)}
              onClick={() => app.openMatch(hit)}
              className="flex w-full items-center gap-3 rounded-[10px] p-3 text-left text-sm text-ink transition-colors hover:bg-surface-hover aria-selected:bg-accent-soft aria-selected:text-link"
            >
              {'roundId' in hit && hit.roundId ? (
                <ArrowUpRight size={17} className="flex-none" />
              ) : (
                <Folder size={17} className="flex-none" />
              )}
              <span className="grid min-w-0 flex-1 gap-0.5">
                <strong className="truncate font-semibold">{hit.title}</strong>
                {hit.title !== hit.label && <small className="truncate text-xs text-body">{hit.label}</small>}
              </span>
              <ArrowRight size={15} className="flex-none" />
            </button>
          ))}
        </div>
        {!app.signed ? (
          <button type="button" className="secondary" onClick={() => app.show('login')}>
            로그인 후 내 작업 찾기
          </button>
        ) : !items.length && found ? (
          <p className="text-[13px] text-muted">
            검색어를 바꿔 보세요. 휴지통에 있는 프로젝트는 검색되지 않습니다.
          </p>
        ) : null}
      </div>
    </Modal>
  )
}
