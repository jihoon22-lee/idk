import { useEffect, useMemo, useState } from 'react'
import { createTwoFilesPatch } from 'diff'
import { CodeXml, Eye, FileText, Merge, ArrowLeftRight } from 'lucide-react'
import { type Candidate, type Artifact } from '@idk/contracts'
import { activeRound, contentOf, titleOf, markdownFor, pin } from '@idk/engine'
import { useApp } from './state.tsx'
import { Modal, clean, Busy, failText } from './common.tsx'
import { PreviewFrame } from './Preview.tsx'
import DocumentView from './Document.tsx'
import DiffPane from './build/DiffPane.tsx'
import { btn, ui } from './ui/primitives.tsx'

type Version = { c: Candidate; a: Artifact; label: string; format: string }
const files = (v: Version) => ({ ...v.a.files, '(문서)': markdownFor(v.a) }) as Record<string, string>
function Changes({ left, right }: { left: Version; right: Version }) {
  const [path, pick] = useState('')
  const before = files(left),
    after = files(right)
  const names = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).filter(
    (f) => before[f] !== after[f],
  )
  const chosen = names.includes(path) ? path : names[0]
  const prev = before[chosen],
    next = after[chosen]
  const patch = useMemo(() => {
    if (!chosen) return ''
    const path = chosen
    const clean = (text: string) =>
      text.replace(
        /data:image\/[^;]+;base64,[\w+/=]{70,}/g,
        (uri) => '[이미지 데이터 · ' + uri.length + '자]',
      )
    const a = clean(prev ?? ''),
      b = clean(next ?? '')
    if (a === b) return '표시하지 않는 이미지 데이터가 다릅니다.'
    if (a.length + b.length > 640000) return '큰 파일의 비교는 코드를 내보내서 확인하세요.'
    return (
      createTwoFilesPatch(
        prev === undefined ? '/dev/null' : 'a/' + path,
        next === undefined ? '/dev/null' : 'b/' + path,
        a,
        b,
        undefined,
        undefined,
        { context: 3, timeout: 350, maxEditLength: 10000 },
      ) ?? '차이가 큽니다. 전체 파일을 코드 편집기에서 확인하세요.'
    )
  }, [chosen, prev, next])
  if (!chosen) return <p className={ui.notice}>문서 본문과 파일이 같습니다.</p>
  return (
    <div className="flex flex-col min-h-0 flex-1 gap-2">
      <select
        className={ui.select + ' shrink-0 w-full'}
        value={chosen}
        onChange={(e) => pick(e.target.value)}
        aria-label="차이를 확인할 파일"
      >
        {names.map((f) => (
          <option key={f} value={f}>
            {f}　{before[f] === undefined ? '추가' : after[f] === undefined ? '삭제' : '수정'}
          </option>
        ))}
      </select>
      <div className="flex flex-col flex-1 min-h-0 rounded-md border border-line overflow-hidden">
        <DiffPane text={patch} title={names.length + '개 변경'} />
      </div>
    </div>
  )
}
export default function Comparison({
  base,
  close,
  mix,
}: {
  base: Candidate
  close: () => void
  mix: (ids: string[]) => void
}) {
  const app = useApp(),
    s = app.project!.state
  const entries = s.rounds.flatMap((r, i) =>
    r.candidates.flatMap((c, j) => {
      const a = contentOf(c, app.jobs)
      const caption = titleOf(c, app.jobs)
      if (caption === undefined || c.rejected) return []
      return [
        {
          c,
          a,
          label: i + 1 + '차 ' + String.fromCharCode(65 + j) + ' · ' + clean(caption, 45),
          format: r.format,
        },
      ]
    }),
  )
  const [a, left] = useState(base.id)
  const [b, right] = useState(() =>
    [...s.selection, ...(activeRound(s)?.parents ?? []), ...entries.map((v) => v.c.id)].find(
      (id) => id !== a && entries.some((v) => v.c.id === id),
    ),
  )
  const [view, show] = useState<'results' | 'diff' | 'docs'>('results')
  const [width, setWidth] = useState(0)
  const [stage, setStage] = useState('default')
  const first = entries.find((v) => v.c.id === a)
  const second = entries.find((v) => v.c.id === b)
  const before = first?.a ? { ...first, a: first.a } : undefined
  const after = second?.a ? { ...second, a: second.a } : undefined
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let pending = true
    fail('')
    if (first && second && (!first.a || !second.a)) {
      void app.hydrate([first.c.ticket, second.c.ticket]).catch((err) => {
        if (pending) fail(failText(err))
      })
    }
    return () => {
      pending = false
    }
  }, [a, b, attempt])

  const render = (v: Version, side: string) => {
    const html = v.a.files['index.html']
    return (
      <section
        key={v.c.id}
        className="version-artifact @container flex flex-col min-w-0 min-h-0 border border-line bg-panel rounded-lg overflow-hidden max-[680px]:flex-[0_0_97%] max-[680px]:snap-center"
        aria-label={side}
      >
        <strong className="flex-none truncate text-[13px] font-semibold text-ink px-3.5 py-2.5 border-b border-line bg-soft/60">
          {v.label}
        </strong>
        {html && view === 'results' ? (
          <PreviewFrame html={html} width={width} state={stage} />
        ) : (
          <DocumentView
            artifact={v.a}
            state={s}
            pin={(p) => app.safe(() => app.update((state) => pin(state, { ...p, candidateId: v.c.id })))}
          />
        )}
      </section>
    )
  }
  return (
    <Modal wide title="버전 비교" close={close}>
      <div className="compare-revisions flex flex-col gap-3 h-[min(72dvh,820px)] min-h-[360px]">
        {before && after ? (
          <>
            <div className="flex items-center gap-1.5 min-w-0">
              <select
                aria-label="기준 결과"
                className={ui.select + ' flex-1 min-w-0 truncate'}
                value={a}
                onChange={(e) => left(e.target.value)}
              >
                {entries.map((v) => (
                  <option key={v.c.id} value={v.c.id} disabled={v.c.id === b}>
                    {v.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={ui.iconBtnSm}
                aria-label="비교 순서 바꾸기"
                title="비교 순서 바꾸기"
                onClick={() => {
                  left(after.c.id)
                  right(before.c.id)
                }}
              >
                <ArrowLeftRight size={16} />
              </button>
              <select
                aria-label="비교할 결과"
                className={ui.select + ' flex-1 min-w-0 truncate'}
                value={b}
                onChange={(e) => right(e.target.value)}
              >
                {entries.map((v) => (
                  <option key={v.c.id} value={v.c.id} disabled={v.c.id === a}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between flex-wrap gap-2 max-[680px]:gap-1.5">
              <div className={ui.segTrack}>
                <button
                  type="button"
                  className={ui.segItem + ' max-[680px]:text-xs max-[680px]:px-2'}
                  aria-pressed={view === 'results'}
                  onClick={() => show('results')}
                >
                  <Eye size={14} />
                  결과
                </button>
                <button
                  type="button"
                  className={ui.segItem + ' max-[680px]:text-xs max-[680px]:px-2'}
                  aria-pressed={view === 'docs'}
                  onClick={() => show('docs')}
                >
                  <FileText size={14} />
                  문서
                </button>
                <button
                  type="button"
                  className={ui.segItem + ' max-[680px]:text-xs max-[680px]:px-2'}
                  aria-pressed={view === 'diff'}
                  onClick={() => show('diff')}
                >
                  <CodeXml size={14} />
                  차이
                </button>
              </div>
              {view === 'results' && before.a.files['index.html'] && after.a.files['index.html'] && (
                <div className="flex items-center gap-2 max-[680px]:order-3 max-[680px]:w-full">
                  <select
                    className={ui.select + ' flex-1 sm:flex-none'}
                    value={width}
                    aria-label="공통 화면 크기"
                    onChange={(e) => setWidth(Number(e.target.value))}
                  >
                    <option value={0}>맞춤</option>
                    <option value={1440}>데스크톱</option>
                    <option value={768}>태블릿</option>
                    <option value={390}>모바일</option>
                  </select>
                  <select
                    className={ui.select + ' flex-1 sm:flex-none'}
                    value={stage}
                    aria-label="공통 상태"
                    onChange={(e) => setStage(e.target.value)}
                  >
                    <option value="default">기본</option>
                    <option value="loading">로딩</option>
                    <option value="empty">빈 상태</option>
                    <option value="error">오류</option>
                    <option value="long">긴 글</option>
                  </select>
                </div>
              )}
              <button
                type="button"
                className={btn('primary', 'sm', 'primary max-[680px]:text-xs')}
                onClick={() => {
                  close()
                  mix([before.c.id, after.c.id])
                }}
              >
                <Merge size={14} />두 결과 조합
              </button>
            </div>
            {view === 'diff' ? (
              <Changes left={before} right={after} />
            ) : (
              <div className="grid grid-cols-2 gap-3 min-h-0 flex-1 max-[680px]:flex max-[680px]:overflow-x-auto max-[680px]:snap-x max-[680px]:snap-mandatory">
                {render(before, '기준')}
                {render(after, '비교')}
              </div>
            )}
          </>
        ) : first && second ? (
          error ? (
            <div className={ui.noticeError} role="alert">
              <span className="flex-1">{error}</span>
              <button
                type="button"
                className="text-xs font-semibold underline shrink-0"
                onClick={() => retry((v) => v + 1)}
              >
                다시 불러오기
              </button>
            </div>
          ) : (
            <Busy />
          )
        ) : (
          <div className={ui.notice}>
            비교할 수 있는 다른 후보가 없습니다. 현재 결과를 분기하거나 새 버전을 저장해 보세요.
          </div>
        )}
      </div>
    </Modal>
  )
}
