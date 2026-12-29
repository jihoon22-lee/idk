import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  CodeXml,
  Columns2,
  Folder,
  History,
  Layers,
  LoaderCircle,
  Monitor,
  Moon,
  NotebookPen,
  Plus,
  Scale,
  Search,
  Settings,
  Sun,
  Workflow,
  X,
} from 'lucide-react'
import type { Project, ProjectMatch } from '@idk/contracts'
import { activeRound, contentOf } from '@idk/engine'
import * as api from './api.ts'
import { classNames, clean, failText, IconButton, Modal, relative } from './common.tsx'
import { useApp } from './state.tsx'

type PaletteEntry = {
  key: string
  title: string
  subtitle?: string
  badge?: string
  icon: ReactNode
  keywords?: string
  run: () => void
}

type PaletteGroup = {
  id: string
  label: string
  items: PaletteEntry[]
}

function searchLocalProjects(projects: Project[], needle: string): ProjectMatch[] {
  const q = needle.toLowerCase()
  const hits: ProjectMatch[] = []
  const seen = new Set<string>()
  for (const p of projects) {
    let addedProject = false
    for (let i = p.state.rounds.length - 1; i >= 0; i--) {
      const round = p.state.rounds[i]
      for (const c of round.candidates) {
        const title = c.content?.title ?? c.angle
        const hay = [
          title,
          c.angle,
          c.content?.summary ?? '',
          c.content?.markdown ?? '',
          round.goal,
          round.change,
        ]
          .join('\n')
          .toLowerCase()
        if (hay.includes(q)) {
          const key = `${p.id}:${round.id}:${c.id}`
          if (!seen.has(key)) {
            seen.add(key)
            hits.push({
              id: p.id,
              title: p.title,
              label: clean(title || round.change || round.goal, 80),
              roundId: round.id,
              candidateId: c.id,
            })
            addedProject = true
            if (hits.length >= 12) return hits
          }
        }
      }
    }
    if (!addedProject) {
      const projectHay = [
        p.title,
        ...p.state.decisions,
        ...p.state.pins.map((pin) => pin.label + ' ' + pin.value),
        ...p.state.excluded,
      ]
        .join('\n')
        .toLowerCase()
      if (projectHay.includes(q)) {
        hits.push({
          id: p.id,
          title: p.title,
          label: '임시 비교 · ' + relative(p.updatedAt),
        })
      }
    }
  }
  return hits
}

function setAppearance(mode: 'light' | 'dark' | 'system') {
  document.dispatchEvent(new CustomEvent('idk:appearance', { detail: mode }))
}

export default function CommandPalette() {
  const app = useApp()
  const [q, setQ] = useState('')
  const [found, setFound] = useState<{ items: ProjectMatch[]; more: boolean; nextCursor?: string }>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [cursor, setCursor] = useState(0)
  const needle = q.trim()

  useEffect(() => {
    setFound(undefined)
    setError('')
    setCursor(0)
    if (!needle || !app.signed) return
    const ctl = new AbortController()
    const timer = window.setTimeout(() => {
      void api
        .findPage(needle, undefined, ctl.signal)
        .then((data) => {
          if (!ctl.signal.aborted) setFound(data)
        })
        .catch((e) => {
          if (!ctl.signal.aborted) setError(failText(e))
        })
    }, 200)
    return () => {
      window.clearTimeout(timer)
      ctl.abort()
    }
  }, [needle, app.signed])

  async function loadMoreFind() {
    if (!needle || !found?.nextCursor || loadingMore) return
    setLoadingMore(true)
    try {
      const next = await api.findPage(needle, found.nextCursor)
      setFound((prev) => {
        if (!prev) return next
        const seen = new Set(prev.items.map((m) => `${m.id}:${m.roundId ?? ''}:${m.candidateId ?? ''}`))
        return {
          items: [
            ...prev.items,
            ...next.items.filter((m) => !seen.has(`${m.id}:${m.roundId ?? ''}:${m.candidateId ?? ''}`)),
          ],
          more: next.more,
          nextCursor: next.nextCursor,
        }
      })
    } catch (e) {
      setError(failText(e))
    } finally {
      setLoadingMore(false)
    }
  }

  const localSources = useMemo(() => {
    const map = new Map<string, Project>()
    for (const item of app.locals) map.set(item.id, item)
    if (app.project?.id.startsWith('guest/') && !map.has(app.project.id)) {
      map.set(app.project.id, app.project)
    }
    return [...map.values()]
  }, [app.locals, app.project])

  const localHits = useMemo(
    () => (needle ? searchLocalProjects(localSources, needle) : []),
    [localSources, needle],
  )

  const inWorkspace = app.page === 'workspace' && !!app.project
  const active = app.project ? activeRound(app.project.state) : undefined
  const canPair = useMemo(() => {
    if (!active) return false
    return active.candidates.filter((c) => !c.rejected && contentOf(c, app.jobs)).length >= 2
  }, [active, app.jobs])

  const commands = useMemo<PaletteEntry[]>(() => {
    const close = () => app.show(undefined)
    const scheme = document.documentElement.dataset.appearance ?? 'system'
    const list: PaletteEntry[] = [
      {
        key: 'cmd:new',
        title: '새 탐색 시작',
        subtitle: '홈으로 돌아가 새 요청을 시작합니다',
        icon: <Plus size={16} className="text-accent" />,
        keywords: 'new home 탐색 시작 홈',
        run: () => app.home(),
      },
      {
        key: 'cmd:direct',
        title: '직접 비교',
        subtitle: '글·HTML·이미지 초안을 로그인 없이 나란히 비교',
        icon: <Layers size={16} />,
        keywords: 'direct compare 직접 비교 초안',
        run: () => app.show('direct'),
      },
    ]

    if (app.project && app.project.state.rounds.length > 0) {
      list.push({
        key: 'cmd:notebook',
        title: '작업 노트',
        subtitle: '결정 사항, 확인 항목, 인쇄 요약 보기',
        icon: <NotebookPen size={16} />,
        keywords: 'notebook note 작업 노트 요약',
        run: () => app.show('notebook'),
      })
    }

    if (app.project && app.signed && !app.project.id.startsWith('guest/')) {
      list.push({
        key: 'cmd:checkpoints',
        title: '저장 지점',
        subtitle: '현재 상태 저장 또는 이전 시점 복원',
        icon: <History size={16} />,
        keywords: 'checkpoints restore 저장 지점 복원 백업',
        run: () => app.show('checkpoints'),
      })
    }

    if (inWorkspace) {
      const switchTo = (view: 'compare' | 'pairs' | 'map' | 'build') => {
        app.setWorkspaceView(view)
        close()
      }
      list.push({
        key: 'cmd:view-compare',
        title: '뷰 전환: 비교',
        subtitle: '후보를 나란히 비교',
        badge: app.workspaceView === 'compare' ? '현재' : undefined,
        icon: <Columns2 size={16} />,
        keywords: 'view compare 뷰 전환 비교',
        run: () => switchTo('compare'),
      })
      if (canPair) {
        list.push({
          key: 'cmd:view-pairs',
          title: '뷰 전환: 둘씩 고르기',
          subtitle: '모델을 가리고 1:1로 비교',
          badge: app.workspaceView === 'pairs' ? '현재' : undefined,
          icon: <Scale size={16} />,
          keywords: 'view pairs blind 뷰 전환 둘씩 고르기 블라인드',
          run: () => switchTo('pairs'),
        })
      }
      if (active) {
        list.push({
          key: 'cmd:view-map',
          title: '뷰 전환: 탐색 지도',
          subtitle: '탐색 분기와 이력 그래프 보기',
          badge: app.workspaceView === 'map' ? '현재' : undefined,
          icon: <Workflow size={16} />,
          keywords: 'view map graph 뷰 전환 탐색 지도 그래프',
          run: () => switchTo('map'),
        })
        list.push({
          key: 'cmd:view-build',
          title: '뷰 전환: 개발',
          subtitle: '코드 편집, 실시간 미리보기, 빌드·테스트',
          badge: app.workspaceView === 'build' ? '현재' : undefined,
          icon: <CodeXml size={16} />,
          keywords: 'view build code dev 뷰 전환 개발 코드',
          run: () => switchTo('build'),
        })
      }
    }

    list.push(
      {
        key: 'cmd:theme-light',
        title: '테마 전환: 밝게 (라이트)',
        subtitle: '밝은 화면 모드로 전환',
        badge: scheme === 'light' ? '적용 중' : undefined,
        icon: <Sun size={16} />,
        keywords: 'theme light appearance 테마 라이트 밝게',
        run: () => {
          setAppearance('light')
          close()
        },
      },
      {
        key: 'cmd:theme-dark',
        title: '테마 전환: 어둡게 (다크)',
        subtitle: '어두운 화면 모드로 전환',
        badge: scheme === 'dark' ? '적용 중' : undefined,
        icon: <Moon size={16} />,
        keywords: 'theme dark appearance 테마 다크 어둡게',
        run: () => {
          setAppearance('dark')
          close()
        },
      },
      {
        key: 'cmd:theme-system',
        title: '테마 전환: 기기 설정 (시스템)',
        subtitle: '운영체제 화면 설정을 따릅니다',
        badge: scheme === 'system' ? '적용 중' : undefined,
        icon: <Monitor size={16} />,
        keywords: 'theme system appearance 테마 시스템 기기 설정',
        run: () => {
          setAppearance('system')
          close()
        },
      },
      {
        key: 'cmd:settings',
        title: '실행 설정',
        subtitle: app.signed ? '모델 연결, 예산, 선호 및 사용량 설정' : '로그인 후 실행 설정 열기',
        icon: <Settings size={16} />,
        keywords: 'settings model provider 실행 설정 모델 연결',
        run: () => app.show(app.signed ? 'settings' : 'login'),
      },
    )

    if (!needle) return list
    const qLower = needle.toLowerCase()
    return list.filter((c) =>
      [c.title, c.subtitle ?? '', c.keywords ?? ''].join(' ').toLowerCase().includes(qLower),
    )
  }, [active, app, canPair, inWorkspace, needle])

  const groups = useMemo<PaletteGroup[]>(() => {
    const out: PaletteGroup[] = []

    if (needle) {
      const serverEntries: PaletteEntry[] = (found?.items ?? []).map((hit, index) => ({
        key: `server:${hit.id}:${hit.roundId ?? ''}:${hit.candidateId ?? ''}:${index}`,
        title: hit.title,
        subtitle: hit.title !== hit.label ? hit.label : undefined,
        icon: hit.roundId ? <ArrowUpRight size={16} /> : <Folder size={16} />,
        run: () => app.openMatch(hit),
      }))
      const localEntries: PaletteEntry[] = localHits.map((hit, index) => ({
        key: `local:${hit.id}:${hit.roundId ?? ''}:${hit.candidateId ?? ''}:${index}`,
        title: hit.title,
        subtitle: hit.title !== hit.label ? hit.label : undefined,
        badge: '임시',
        icon: hit.roundId ? <ArrowUpRight size={16} /> : <Folder size={16} />,
        run: () => app.openMatch(hit),
      }))
      const combined = [...serverEntries, ...localEntries]
      if (combined.length) {
        out.push({ id: 'results', label: '검색 결과', items: combined })
      }
    } else {
      const recents: PaletteEntry[] = [
        ...app.locals.slice(0, 4).map((p) => ({
          key: `recent-local:${p.id}`,
          title: p.title,
          subtitle: relative(p.updatedAt),
          badge: '임시',
          icon: <Folder size={16} />,
          run: () => app.openMatch({ id: p.id, title: p.title, label: p.title }),
        })),
        ...app.projects
          .filter((p) => p.bucket !== 'trash')
          .slice(0, 6)
          .map((p) => ({
            key: `recent:${p.id}`,
            title: p.title,
            subtitle: p.info?.caption || relative(p.updatedAt),
            icon: <Folder size={16} />,
            run: () => app.openMatch({ id: p.id, title: p.title, label: p.info?.caption || p.title }),
          })),
      ]
      if (recents.length) {
        out.push({ id: 'recent', label: '최근 작업', items: recents })
      }
    }

    if (commands.length) {
      out.push({ id: 'commands', label: '빠른 명령', items: commands })
    }

    return out
  }, [app, commands, found, localHits, needle])

  const flatItems = useMemo(() => groups.flatMap((g) => g.items), [groups])

  useEffect(() => {
    if (cursor >= flatItems.length && flatItems.length > 0) setCursor(0)
  }, [cursor, flatItems.length])

  useEffect(() => {
    document.getElementById('palette-item-' + cursor)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const searching = !!needle && !found && !error && app.signed
  const resultCount = (found?.items.length ?? 0) + localHits.length

  let runningIndex = 0

  return (
    <Modal title="명령 및 검색" close={() => app.show(undefined)} wide contentClassName="w-[min(580px,94vw)]">
      <div className="grid min-w-0 gap-3">
        <div className="search-input m-0 py-1.5">
          <Search size={17} />
          <input
            type="search"
            role="combobox"
            className="h-8 min-w-0 flex-1 text-base sm:text-sm"
            aria-label="내 작업 검색"
            aria-autocomplete="list"
            aria-expanded={flatItems.length > 0}
            aria-controls="palette-results"
            aria-activedescendant={flatItems[cursor] ? 'palette-item-' + cursor : undefined}
            value={q}
            maxLength={120}
            autoFocus
            placeholder="프로젝트, 후보, 결정 검색 또는 명령 입력…"
            onChange={(e) => {
              setQ(e.target.value)
              setFound(undefined)
              setCursor(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') {
                e.preventDefault()
                app.show(undefined)
                return
              }
              if (!flatItems.length) return
              if (e.key === 'Enter') {
                e.preventDefault()
                flatItems[cursor]?.run()
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setCursor(
                  (prev) => (prev + (e.key === 'ArrowDown' ? 1 : -1) + flatItems.length) % flatItems.length,
                )
              }
            }}
          />
          {searching ? (
            <LoaderCircle className="spin" size={16} />
          ) : q ? (
            <IconButton label="검색어 지우기" onClick={() => setQ('')}>
              <X size={16} />
            </IconButton>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-muted" aria-live="polite">
          <span>
            {error ||
              (needle
                ? searching
                  ? '작업 공간과 명령을 찾는 중…'
                  : `작업 ${resultCount}${found?.more ? '+' : ''}개 · 명령 ${commands.length}개`
                : '최근 작업과 빠른 명령')}
          </span>
          <span className="hidden sm:inline-flex items-center gap-2 text-[11px] text-muted">
            <span>↑↓ 이동</span>
            <span>Enter 실행</span>
            <span>Esc 닫기</span>
          </span>
        </div>
        <div
          id="palette-results"
          role="listbox"
          aria-label="찾은 작업 및 빠른 명령"
          className="max-h-[min(54dvh,460px)] min-w-0 space-y-2.5 overflow-auto pr-0.5 [scrollbar-width:thin]"
        >
          {groups.map((group) => (
            <div
              key={group.id}
              role="group"
              aria-labelledby={`palette-group-${group.id}`}
              className="space-y-0.5"
            >
              <div
                id={`palette-group-${group.id}`}
                role="presentation"
                className="px-2.5 py-1 text-[11px] font-semibold text-muted"
              >
                {group.label}
              </div>
              {group.items.map((item) => {
                const index = runningIndex++
                const selected = cursor === index
                return (
                  <button
                    type="button"
                    key={item.key}
                    id={'palette-item-' + index}
                    role="option"
                    aria-selected={selected}
                    onMouseMove={() => setCursor(index)}
                    onClick={item.run}
                    className={classNames(
                      'flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-sm text-ink transition-colors hover:bg-surface-hover',
                      selected && 'bg-accent-soft text-link',
                    )}
                  >
                    <span className="flex-none text-muted">{item.icon}</span>
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="flex items-center gap-2 min-w-0">
                        <strong className="truncate font-semibold">{item.title}</strong>
                        {item.badge && <span className="local-indicator shrink-0">{item.badge}</span>}
                      </span>
                      {item.subtitle && <small className="truncate text-xs text-body">{item.subtitle}</small>}
                    </span>
                    <ArrowRight size={14} className="flex-none opacity-60" />
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        {found?.more && found.nextCursor && (
          <button
            type="button"
            className="secondary small mx-auto flex"
            disabled={loadingMore}
            onClick={() => void loadMoreFind()}
          >
            {loadingMore ? '불러오는 중…' : '검색 결과 더 보기'}
          </button>
        )}
        {!flatItems.length && !searching && (
          <p className="py-3 text-center text-[13px] text-muted">
            일치하는 작업이나 명령이 없습니다. 검색어를 바꿔 보세요.
          </p>
        )}
        {!app.signed && (
          <button type="button" className="secondary small" onClick={() => app.show('login')}>
            로그인 후 저장된 내 프로젝트도 검색하기
          </button>
        )}
      </div>
    </Modal>
  )
}
