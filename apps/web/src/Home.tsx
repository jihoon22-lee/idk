import { useState } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  ChevronLeft,
  FolderGit2,
  Search,
  Plus,
  Play,
  BookOpen,
  Asterisk,
  ArrowRight,
  Check,
  Layers,
} from 'lucide-react'
import Composer from './Composer.tsx'
import { useApp } from './state.tsx'
import { samples, trend, type Sample } from './samples.ts'
import { nav, relative, IconButton, Empty } from './common.tsx'

function Cover({ id }: { id: Sample['id'] }) {
  if (id === 'trip')
    return (
      <div className="cover trip">
        <div className="demo-header">
          <i>Roam.</i>
          <span>Discover &nbsp;&nbsp; My trips</span>
        </div>
        <div className="roam-name">
          <span>SWITZERLAND</span>
          <b>Grindelwald</b>
          <div>
            <ArrowRight />
          </div>
        </div>
      </div>
    )
  if (id === 'fund')
    return (
      <div className="cover fund">
        <div className="mini-dash">
          <div className="demo-header">
            <b>
              <i /> Folio
            </b>
            <span>•••</span>
          </div>
          <small>Total balance</small>
          <div className="fund-sum">
            ₩24,860,000 <em>↗ 8.4%</em>
          </div>
          <svg viewBox="0 0 300 165" preserveAspectRatio="none" aria-hidden>
            <defs>
              <linearGradient id="chart" x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="#b4f593" stopOpacity=".4" />
                <stop offset="1" stopColor="#b4f593" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path fill="url(#chart)" d={trend + ' V165 H0 Z'} />
            <path
              vectorEffect="non-scaling-stroke"
              d={trend}
              strokeWidth="1.6"
              fill="none"
              stroke="#c7f9a5"
            />
          </svg>
          <div className="mini-foot">
            <span>1D</span>
            <span>1W</span>
            <b>1M</b>
            <span>1Y</span>
            <span>All</span>
          </div>
        </div>
      </div>
    )
  if (id === 'sound')
    return (
      <div className="cover sound">
        <div className="demo-header">
          <b>sonō</b>
        </div>
        <div className="sound-name">
          Sound
          <br /> in color.
        </div>
        <small>
          Discover <ArrowUpRight />
        </small>
      </div>
    )
  if (id === 'brief')
    return (
      <div className="cover library-cover">
        <div className="book">
          <span>Book Club</span>
          <b>
            한 달에
            <br />한 권.
          </b>
          <BookOpen size={22} />
        </div>
        <Asterisk size={86} />
      </div>
    )
  if (id === 'essay')
    return (
      <div className="cover essay">
        <span>THE EVENING WALK</span>
        <strong>
          집으로
          <br />
          돌아가는 길
        </strong>
        <i />
      </div>
    )
  return (
    <div className="cover choices">
      <span>Workspace finder</span>
      {['이동 시간', '집중 환경', '고정 비용'].map((label, i) => (
        <div key={label}>
          <b>{label}</b>
          <i style={{ width: [60, 45, 35][i] + '%' }} />
          <Check size={13} />
        </div>
      ))}
    </div>
  )
}
function Gallery({ all = false }: { all?: boolean }) {
  const app = useApp()
  const [start, page] = useState(0)
  const shown = all ? samples : Array.from({ length: 3 }, (_, i) => samples[(start + i) % samples.length])
  return (
    <section className="gallery">
      {!all && (
        <div className="gallery-title">
          <h2>예시로 시작하기</h2>
          <div className="inline">
            <button onClick={() => nav('examples')} className="view-all">
              전체 보기
            </button>
            <IconButton label="이전 예시" onClick={() => page((start + samples.length - 1) % samples.length)}>
              <ChevronLeft />
            </IconButton>
            <IconButton label="다음 예시" onClick={() => page((start + 1) % samples.length)}>
              <ChevronRight />
            </IconButton>
          </div>
        </div>
      )}
      <div className={'cards' + (all ? ' all' : '')}>
        {shown.map((s) => (
          <button className="example-card" onClick={() => app.safe(() => app.openExample(s))} key={s.id}>
            <div className="cover-box">
              <Cover id={s.id} />
              <span className="hover-demo">
                <Play size={12} fill="currentColor" />
                열어보기
              </span>
            </div>
            <div className="card-label">
              <h3>{s.title}</h3>
              <ArrowUpRight size={16} />
            </div>
            <p>
              {s.type}
              <i />
              후보 3개
            </p>
          </button>
        ))}
      </div>
    </section>
  )
}
export function Home() {
  const app = useApp()
  const [query, search] = useState('')
  const isBrowse = app.page === 'projects'
  if (app.page !== 'home') {
    const projects = app.projects.filter((p) => p.title.toLowerCase().includes(query.toLowerCase()))
    return (
      <main className="browse page-max">
        <div className="row title-row">
          <div>
            <h1>{isBrowse ? '내 프로젝트' : '예시 둘러보기'}</h1>
            <p>
              {isBrowse
                ? '저장한 결과와 결정에서 탐색을 이어가세요.'
                : '모델을 연결하기 전에 직접 비교하고 조작해 보세요.'}
            </p>
          </div>
          <button className="primary" onClick={() => app.home()}>
            <Plus size={16} />새 탐색
          </button>
        </div>
        {isBrowse ? (
          <>
            {!app.signed ? (
              <Empty
                icon={<FolderGit2 />}
                title="개인 작업 공간"
                description="로그인하고 저장한 프로젝트를 불러오세요."
              >
                <button className="secondary" onClick={() => app.show('login')}>
                  로그인
                </button>
              </Empty>
            ) : (
              <>
                <div className="search-input">
                  <Search />
                  <input
                    type="search"
                    aria-label="프로젝트 검색"
                    placeholder="프로젝트 제목으로 검색"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                </div>
                {!projects.length ? (
                  <Empty
                    icon={<Layers />}
                    title={query ? '검색 결과가 없습니다.' : '첫 탐색을 시작해 보세요.'}
                    description="아이디어 한 줄에서 결과물을 만들 수 있어요."
                  />
                ) : (
                  <div className="project-list">
                    {projects.map((p) => (
                      <button className="list-row" key={p.id} onClick={() => nav('p/' + p.id)}>
                        <Layers size={16} />
                        <span className="flex-1 truncate">{p.title}</span>
                        <small>{relative(p.updatedAt)}</small>
                        <ChevronRight size={16} />
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <Gallery all />
        )}
      </main>
    )
  }
  return (
    <main className="home page-max">
      <section className="hero">
        <h1>
          어떤{' '}
          <span>
            생각
            <svg viewBox="0 0 115 13" preserveAspectRatio="none" aria-hidden>
              <path
                d="M3 10Q47 -1 112 6"
                fill="none"
                stroke="currentColor"
                strokeWidth="4.6"
                strokeLinecap="round"
              />
            </svg>
          </span>
          을 탐색해 볼까요?
        </h1>
        <p>한 줄에서 시작해, 여러 방향을 비교하고 원하는 결과를 만들어 보세요.</p>
      </section>
      <div className="prompt-max">
        <Composer />
      </div>
      <div className="starters">
        {[
          {
            name: '아이디어 찾기',
            prompt: '새로운 아이디어를 찾고 있어요. 해결하고 싶은 문제는 ',
            icon: <LightbulbIcon />,
          },
          {
            name: '제품 기획',
            prompt: '다음 제품의 첫 사용 경험과 핵심 기능을 기획해 줘. ',
            icon: <FileOutline />,
          },
          {
            name: 'UI·UX 디자인',
            prompt: '직접 조작해 볼 수 있는 화면을 디자인해 줘. ',
            icon: <LayoutIcon />,
          },
          { name: '글쓰기', prompt: '같은 내용으로 서로 다른 분위기의 글을 써 줘. ', icon: <PenOutline /> },
        ].map((item) => (
          <button
            key={item.name}
            onClick={() => {
              app.setDraft(item.prompt + app.draft)
              document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
            }}
          >
            {item.icon}
            {item.name}
          </button>
        ))}
      </div>
      <Gallery />
    </main>
  )
}
import {
  Lightbulb as LightbulbIcon,
  FileText as FileOutline,
  PanelsTopLeft as LayoutIcon,
  PenLine as PenOutline,
} from 'lucide-react'
