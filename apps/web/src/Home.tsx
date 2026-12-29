import { useState } from 'react'
import {
  ArrowUpRight,
  Columns2,
  ChevronRight,
  ChevronLeft,
  Plus,
  Play,
  BookOpen,
  Asterisk,
  Check,
  Lightbulb as LightbulbIcon,
  FileText as FileOutline,
  PanelsTopLeft as LayoutIcon,
  PenLine as PenOutline,
} from 'lucide-react'
import Composer from './Composer.tsx'
import { useApp } from './state.tsx'
import { samples, trend, type Sample } from './sample-catalog.ts'
import { nav, IconButton, classNames } from './common.tsx'

const coverBase =
  'relative aspect-[1.76] overflow-hidden font-sans transition-transform duration-300 ease-out group-hover:scale-[1.037]'

function Cover({ id }: { id: Sample['id'] }) {
  if (id === 'trip')
    return (
      <div
        className={classNames(
          coverBase,
          "bg-[linear-gradient(18deg,#09292399,#103f3500_63%),url('/art/alps.webp')] bg-[center_46%] bg-cover text-white",
        )}
      >
        <div className="flex items-center justify-between px-[6cqw] py-[5cqw] text-[4.8cqw] font-bold tracking-[-0.08em]">
          <i className="font-serif text-[5.3cqw] leading-none font-bold italic tracking-[-0.07em]">Roam.</i>
          <span className="text-[2.5cqw] font-medium not-italic tracking-[-0.025em]">
            Discover &nbsp;&nbsp; My trips
          </span>
        </div>
        <div className="absolute bottom-[7cqw] left-[6cqw] leading-[1.04]">
          <span className="text-[2.4cqw] font-semibold tracking-[0.16em]">SWITZERLAND</span>
          <b className="block font-serif text-[9.8cqw] leading-[1.2] font-normal tracking-[-0.06em]">
            Grindelwald
          </b>
        </div>
      </div>
    )
  if (id === 'fund')
    return (
      <div className={classNames(coverBase, 'grid place-items-center bg-[#dce8d8]')}>
        <div className="relative mt-[1cqw] w-[77%] rounded-[3.2cqw] border border-white/15 bg-[linear-gradient(130deg,#203b31,#10231c)] px-[5cqw] pt-[3.4cqw] pb-[2.5cqw] text-white shadow-[0_2cqw_5cqw_#0e322d37]">
          <div className="mb-[3.3cqw] flex items-center justify-between text-[3.7cqw] leading-none font-bold tracking-[-0.04em]">
            <b>
              <i className="inline-block h-[2.4cqw] w-[2.4cqw] rounded-[50%_0_50%_50%] bg-[#c5f995]" /> Folio
            </b>
            <span className="text-[2.5cqw] font-medium">•••</span>
          </div>
          <small className="block text-[2.2cqw] text-[#c0d1c8]">Total balance</small>
          <div className="text-[5.5cqw] font-semibold tracking-[-0.04em]">
            ₩24,860,000{' '}
            <em className="align-middle text-[2.6cqw] not-italic tracking-normal text-[#c0f6ab]">↗ 8.4%</em>
          </div>
          <svg
            viewBox="0 0 300 165"
            preserveAspectRatio="none"
            aria-hidden
            className="mt-[2.8cqw] mb-[1.7cqw] block h-[13cqw] w-full"
          >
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
          <div className="flex items-center justify-between text-[2cqw] text-[#cdd6d1]">
            <span>1D</span>
            <span>1W</span>
            <b className="rounded-[3cqw] bg-[#c8f695] px-[2cqw] py-[0.2cqw] text-[#0c2d1b]">1M</b>
            <span>1Y</span>
            <span>All</span>
          </div>
        </div>
      </div>
    )
  if (id === 'sound')
    return (
      <div
        className={classNames(
          coverBase,
          "bg-[#ffd2b0] bg-[url('/art/audio.webp')] bg-[55%_50%] bg-cover text-[#321d18]",
        )}
      >
        <div className="flex items-center justify-between px-[6cqw] py-[4cqw] text-[4.6cqw] font-bold tracking-[-0.08em]">
          <b>sonō</b>
        </div>
        <div className="mt-[2.5cqw] ml-[6cqw] text-[9.4cqw] leading-[0.97] font-bold tracking-[-0.075em]">
          Sound
          <br /> in color.
        </div>
        <small className="mt-[4cqw] ml-[6cqw] inline-flex items-center gap-[2cqw] rounded-[6cqw] bg-[#2b1b16] px-[3cqw] py-[1.4cqw] text-[2.4cqw] text-white">
          Discover <ArrowUpRight className="h-[3cqw] w-[3cqw]" />
        </small>
      </div>
    )
  if (id === 'brief')
    return (
      <div className={classNames(coverBase, 'flex items-center justify-center bg-[#fee6a3] text-[#fe834c]')}>
        <div className="flex h-[78%] w-[35%] -rotate-9 flex-col justify-between bg-[#2d487f] p-[4cqw] text-[#fff8db] shadow-[1cqw_1cqw_#e9ecdc,1cqw_2cqw_5cqw_#2e151735]">
          <span className="text-[2.8cqw]">Book Club</span>
          <b className="text-[6.2cqw] leading-[1.12]">
            한 달에
            <br />한 권.
          </b>
          <BookOpen className="h-[6cqw] w-[6cqw]" />
        </div>
        <Asterisk className="h-[26cqw] w-[26cqw]" />
      </div>
    )
  if (id === 'essay')
    return (
      <div className={classNames(coverBase, 'bg-[#eae2d1] p-[7cqw] font-serif text-[#492718]')}>
        <span className="text-[3.1cqw] tracking-[0.12em]">THE EVENING WALK</span>
        <strong className="mt-[5cqw] block font-serif text-[7cqw] leading-[1.25]">
          집으로
          <br />
          돌아가는 길
        </strong>
        <i className="absolute right-[10%] -bottom-[15%] h-[88%] w-[37%] rounded-[70%_20%_60%_25%] bg-[repeating-linear-gradient(60deg,#ed653c_0_1px,transparent_1px_5px)]" />
      </div>
    )
  if (id === 'arch')
    return (
      <div
        className={classNames(
          coverBase,
          'flex flex-col justify-between bg-[#e9f1ff] p-[6cqw] text-[#17305c]',
        )}
      >
        <span className="text-[2.8cqw] font-semibold tracking-[0.12em]">ORDER ARCHITECTURE</span>
        <div className="my-auto flex items-center justify-between gap-[2cqw]">
          {['API', 'Outbox', 'Worker'].map((node, i) => (
            <div key={node} className="flex items-center gap-[2cqw]">
              <span className="rounded-[2cqw] border border-[#17305c]/20 bg-white px-[3.2cqw] py-[2.2cqw] text-[3.1cqw] font-bold shadow-xs">
                {node}
              </span>
              {i < 2 && <span className="text-[3.4cqw] text-[#3f6ad8]">→</span>}
            </div>
          ))}
        </div>
        <span className="text-[2.4cqw] text-[#35528a]">Mermaid · 3가지 장애 복구 구조</span>
      </div>
    )
  if (id === 'deck')
    return (
      <div
        className={classNames(coverBase, 'flex flex-col justify-between bg-[#1c1b29] p-[6cqw] text-white')}
      >
        <div className="flex items-center justify-between text-[2.4cqw] text-[#b4aee0]">
          <span>Q3 PRODUCT REVIEW</span>
          <span>01 / 04</span>
        </div>
        <strong className="text-[6.8cqw] leading-[1.12] font-bold tracking-[-0.04em]">
          주간 활성 +34%
          <br />
          <span className="text-[#b8a5ff]">다음 분기 우선순위</span>
        </strong>
        <div className="flex items-end gap-[1.5cqw]">
          {[32, 48, 66, 88].map((h, i) => (
            <i
              key={i}
              className="inline-block w-[6cqw] rounded-t-[1cqw] bg-[#8f72ff]"
              style={{ height: `${h * 0.18}cqw`, opacity: 0.45 + i * 0.18 }}
            />
          ))}
        </div>
      </div>
    )
  if (id === 'poster')
    return (
      <div
        className={classNames(
          coverBase,
          'flex items-center justify-between bg-[linear-gradient(135deg,#3a2118,#6d3a28)] p-[6.5cqw] text-[#fbeee0]',
        )}
      >
        <div>
          <span className="text-[2.4cqw] tracking-[0.16em] text-[#f2be9a]">SEASON ROAST</span>
          <strong className="mt-[2cqw] block font-serif text-[7.2cqw] leading-[1.08]">
            Single
            <br />
            Origin.
          </strong>
        </div>
        <span className="h-[22cqw] w-[22cqw] rounded-full bg-[#e07246] ring-[2cqw] ring-[#fbeee0]/20" />
      </div>
    )
  if (id === 'hook')
    return (
      <div
        className={classNames(
          coverBase,
          'flex flex-col justify-between bg-[#141720] p-[6cqw] font-mono text-[#d8e2ff]',
        )}
      >
        <span className="text-[2.6cqw] text-[#7c93c9]">src/retry.ts</span>
        <div className="space-y-[1.2cqw] text-[2.9cqw] leading-[1.35]">
          <div>
            <span className="text-[#c099ff]">async function</span> fetchWithRetry()
          </div>
          <div className="pl-[3cqw] text-[#86e1fc]">backoff = base * 2 ** attempt</div>
          <div className="pl-[3cqw] text-[#a6e3a1]">signal.throwIfAborted()</div>
        </div>
        <span className="text-[2.3cqw] text-[#8d96b0]">TypeScript · 단위 테스트 포함</span>
      </div>
    )
  return (
    <div className={classNames(coverBase, 'bg-[#e0dafb] px-[8cqw] py-[5cqw] text-[#3c2d7b]')}>
      <span className="text-[4cqw] font-bold">Workspace finder</span>
      {['이동 시간', '집중 환경', '고정 비용'].map((label, i) => (
        <div
          key={label}
          className="mt-[2cqw] flex items-center gap-[4cqw] rounded-[2cqw] bg-white/75 p-[2.7cqw] text-[3cqw]"
        >
          <b>{label}</b>
          <i className="h-[2cqw] rounded-full bg-[#967bf9]" style={{ width: [60, 45, 35][i] + '%' }} />
          <Check className="h-[3.5cqw] w-[3.5cqw]" />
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
    <section
      className={
        all
          ? ''
          : 'mt-12 sm:mt-16 min-[1101px]:mt-[clamp(62px,10vh,114px)] [@media(min-width:851px)_and_(max-height:815px)]:mt-[clamp(41px,7vh,73px)]'
      }
    >
      {!all && (
        <div className="gallery-title mb-3 flex items-center justify-between sm:mb-4">
          <h2 className="text-base font-bold tracking-[-0.025em] text-ink sm:text-[17px]">예시로 시작하기</h2>
          <div className="inline gap-1">
            <button
              type="button"
              onClick={() => nav('examples')}
              className="view-all mr-0.5 min-h-8 text-[13px] font-medium text-muted"
            >
              전체 보기
            </button>
            <IconButton
              label="이전 예시"
              className="h-8 w-8 rounded-sm border border-line text-muted"
              onClick={() => page((start + samples.length - 1) % samples.length)}
            >
              <ChevronLeft size={15} />
            </IconButton>
            <IconButton
              label="다음 예시"
              className="h-8 w-8 rounded-sm border border-line text-muted"
              onClick={() => page((start + 1) % samples.length)}
            >
              <ChevronRight size={15} />
            </IconButton>
          </div>
        </div>
      )}
      <div
        className={classNames(
          all
            ? 'grid grid-cols-1 gap-5 sm:grid-cols-3 sm:gap-x-5 sm:gap-y-7'
            : '-mx-[18px] flex snap-x snap-mandatory scroll-px-[18px] gap-4 overflow-x-auto px-[18px] py-px [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-3 sm:gap-x-5 sm:gap-y-7 sm:overflow-visible sm:px-0',
        )}
      >
        {shown.map((s) => (
          <button
            type="button"
            className={classNames(
              'example-card group block w-full min-w-0 text-left',
              !all && 'w-[min(76vw,320px)] flex-none snap-start sm:w-full',
            )}
            onClick={() => app.safe(() => app.openExample(s))}
            key={s.id}
          >
            <div
              aria-hidden="true"
              className="cover-box relative isolate overflow-hidden rounded-[15px] [container-type:inline-size] [forced-color-adjust:none] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-black/5 after:ring-inset"
            >
              <Cover id={s.id} />
              <span className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1.5 rounded-full bg-panel px-2.5 py-1.5 text-[11px] font-semibold text-ink opacity-0 shadow-pop transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100">
                <Play size={12} fill="currentColor" />
                열어보기
              </span>
            </div>
            <div className="mt-2.5 mx-0.5 mb-0.5 flex items-center gap-1.5 text-ink sm:mt-3">
              <h3 className="truncate text-[15px] font-semibold tracking-[-0.025em]">{s.title}</h3>
              <ArrowUpRight
                size={16}
                className="text-muted opacity-0 transition-opacity duration-200 group-hover:opacity-100"
              />
            </div>
            <p className="mx-0.5 flex items-center gap-1.5 text-[12.5px] text-muted">
              {s.type}
              <i className="h-[3px] w-[3px] rounded-full bg-edge-strong" />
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
  if (app.page === 'examples')
    return (
      <main className="mx-auto w-[calc(100%-36px)] animate-[idk-fade_160ms_ease-out] pt-6 pb-12 sm:w-[calc(100%-48px)] sm:pt-12 sm:pb-16 min-[1101px]:w-[min(932px,calc(100%-88px))]">
        <div className="row mb-7 sm:mb-10">
          <div>
            <h1 className="text-[23px] font-bold tracking-[-0.04em] text-ink sm:text-[28px]">
              예시 둘러보기
            </h1>
            <p className="mt-1.5 text-[13px] text-muted sm:text-sm">
              모델을 연결하기 전에 직접 비교하고 조작해 보세요.
            </p>
          </div>
          <button
            type="button"
            className="primary max-sm:px-2.5 max-sm:text-[13px]"
            onClick={() => app.home()}
          >
            <Plus size={16} />새 탐색
          </button>
        </div>
        <Gallery all />
      </main>
    )
  return (
    <main className="home mx-auto w-[calc(100%-36px)] animate-[idk-fade_160ms_ease-out] pt-[clamp(48px,9vh,118px)] pb-11 sm:w-[calc(100%-48px)] sm:pt-[clamp(64px,11vh,152px)] sm:pb-16 min-[1101px]:w-[min(932px,calc(100%-88px))] [@media(min-width:851px)_and_(max-height:815px)]:pt-[clamp(40px,8vh,78px)] [@media(min-width:851px)_and_(max-height:815px)]:pb-9">
      <section className="text-center">
        <h1 className="text-[clamp(24px,7.5vw,34px)] leading-[1.38] font-bold tracking-[-0.048em] text-ink sm:text-[clamp(33px,3.1vw,48px)] sm:leading-[1.28] sm:tracking-[-0.05em]">
          어떤{' '}
          <span className="relative text-accent">
            생각
            <svg
              viewBox="0 0 115 13"
              preserveAspectRatio="none"
              aria-hidden
              className="absolute -bottom-0.5 -left-[6%] -z-10 h-2 w-[112%] text-accent-edge sm:-bottom-[3px] sm:h-3"
            >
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
        <p className="mx-auto mt-2.5 mb-6 max-w-[260px] text-sm leading-relaxed font-normal tracking-[-0.02em] text-muted sm:mt-4 sm:mb-8 sm:max-w-none sm:text-base">
          한 줄에서 시작해, 여러 방향을 비교하고 원하는 결과를 만들어 보세요.
        </p>
      </section>
      <div className="prompt-max mx-auto max-w-[790px]">
        <Composer />
      </div>
      <div className="starters mx-auto mt-5 grid max-w-[300px] grid-cols-2 gap-2 min-[521px]:flex min-[521px]:max-w-none min-[521px]:flex-wrap min-[521px]:items-center min-[521px]:justify-center min-[521px]:gap-2.5">
        {(() => {
          const starterItems = [
            {
              name: '아이디어 찾기',
              prompt: '새로운 아이디어를 찾고 있어요. 해결하고 싶은 문제는 ',
              icon: <LightbulbIcon size={15} />,
            },
            {
              name: '제품 기획',
              prompt: '다음 제품의 첫 사용 경험과 핵심 기능을 기획해 줘. ',
              icon: <FileOutline size={15} />,
            },
            {
              name: 'UI·UX 디자인',
              prompt: '직접 조작해 볼 수 있는 화면을 디자인해 줘. ',
              icon: <LayoutIcon size={15} />,
            },
            {
              name: '글쓰기',
              prompt: '같은 내용으로 서로 다른 분위기의 글을 써 줘. ',
              icon: <PenOutline size={15} />,
            },
          ]
          return starterItems.map((item) => {
            const active = app.draft.startsWith(item.prompt)
            return (
              <button
                type="button"
                key={item.name}
                aria-pressed={active}
                className={classNames(
                  'flex min-h-9 items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors sm:px-3.5 sm:py-2 sm:text-[13px]',
                  active
                    ? 'border-accent bg-accent-soft text-link font-semibold'
                    : 'border-edge bg-panel text-body hover:border-accent-edge hover:bg-accent-soft hover:text-link',
                )}
                onClick={() => {
                  const matched = starterItems.find((s) => app.draft.startsWith(s.prompt))
                  const body = matched ? app.draft.slice(matched.prompt.length) : app.draft
                  app.setDraft(active ? body : item.prompt + body)
                  document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
                }}
              >
                {item.icon}
                {item.name}
              </button>
            )
          })
        })()}
        <button
          type="button"
          className="col-span-2 flex min-h-9 items-center justify-center gap-1.5 rounded-full border border-accent-edge/60 bg-accent-soft px-3.5 py-2 text-xs font-semibold text-link transition-colors hover:border-accent-edge hover:bg-accent-soft/80 sm:text-[13px] min-[521px]:col-span-1"
          onClick={() => app.show('direct')}
        >
          <Columns2 size={15} />
          직접 비교
        </button>
      </div>
      <Gallery />
    </main>
  )
}
