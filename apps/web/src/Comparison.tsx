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
import './build/build.css'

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
  if (!chosen) return <p className="notice">문서 본문과 파일이 같습니다.</p>
  return (
    <div className="version-diff">
      <select
        className="flat-select"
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
      <DiffPane text={patch} title={names.length + '개 변경'} />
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
      <section key={v.c.id} className="version-artifact" aria-label={side}>
        <strong className="truncate">{v.label}</strong>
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
      <div className="compare-revisions">
        {before && after ? (
          <>
            <div className="version-pair">
              <select
                aria-label="기준 결과"
                className="flat-select"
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
                className="icon-btn"
                aria-label="비교 순서 바꾸기"
                onClick={() => {
                  left(after.c.id)
                  right(before.c.id)
                }}
              >
                <ArrowLeftRight />
              </button>
              <select
                aria-label="비교할 결과"
                className="flat-select"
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
            <div className="row flex-wrap">
              <div className="seg">
                <button aria-pressed={view === 'results'} onClick={() => show('results')}>
                  <Eye size={14} />
                  결과
                </button>
                <button aria-pressed={view === 'docs'} onClick={() => show('docs')}>
                  <FileText size={14} />
                  문서
                </button>
                <button aria-pressed={view === 'diff'} onClick={() => show('diff')}>
                  <CodeXml size={14} />
                  차이
                </button>
              </div>
              {view === 'results' && before.a.files['index.html'] && after.a.files['index.html'] && (
                <div className="inline">
                  <select
                    className="flat-select"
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
                    className="flat-select"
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
                className="primary small"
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
              <div className="version-results">
                {render(before, '기준')}
                {render(after, '비교')}
              </div>
            )}
          </>
        ) : first && second ? (
          error ? (
            <div className="notice" role="alert">
              {error}
              <button className="textlink" onClick={() => retry((v) => v + 1)}>
                다시 불러오기
              </button>
            </div>
          ) : (
            <Busy />
          )
        ) : (
          <div className="notice">
            비교할 수 있는 다른 후보가 없습니다. 현재 결과를 분기하거나 새 버전을 저장해 보세요.
          </div>
        )}
      </div>
    </Modal>
  )
}
