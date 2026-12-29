import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Artifact, Chart, Round, SlideItem, Workspace } from '@idk/contracts'
import { activeRound, empty, now, pin, uid } from '../src/index.ts'
import {
  paragraphs,
  composeDocument,
  composeCode,
  composeTable,
  extractHtmlSections,
  extractCssTokenBlock,
  composeHtml,
  composeSlides,
  requireSentences,
} from '../src/composition.ts'
import { readProjectFile, writeProjectFile } from '../src/portable.ts'

const citation = { url: 'https://example.org/survey', title: 'Survey' }
const citation2 = { url: 'https://example.org/report', title: 'Report' }
function doc(markdown: string, extra: Partial<Artifact> = {}): Artifact {
  return { markdown, title: '원문', summary: '', files: {}, parts: [], sources: [citation], ...extra }
}
function project() {
  const round: Round = {
    id: uid(),
    goal: '새 서비스 환영사',
    format: 'document',
    createdAt: now(),
    action: 'new',
    change: '',
    parents: [],
    strategy: 'varied',
    blind: true,
    pins: [],
    decisions: [],
    excluded: [],
    context: [],
    candidates: ['**안녕하세요**.', '다시 만나요.', '별도의 방향'].map((text) => ({
      id: uid(),
      angle: '문안',
      content: doc(text),
      notes: 'PRIVATE',
    })),
    uploads: [],
    urls: [],
    search: false,
  }
  const [a, b] = round.candidates
  const state: Workspace = { ...empty(), active: round.id, rounds: [round], selection: [a.id, b.id] }
  const s = pin(state, { label: '문장', value: '안녕하세요', candidateId: a.id })
  const pieces = [b, a].map((c) => ({ candidateId: c.id, text: c.content!.markdown }))
  return { a, b, s, round, pieces }
}
function makeRound(format: Round['format'], artifacts: Artifact[]): Round {
  return {
    id: uid(),
    goal: '멀티모달 테스트',
    format,
    createdAt: now(),
    action: 'new',
    change: '',
    parents: [],
    strategy: 'varied',
    blind: false,
    pins: [],
    decisions: [],
    excluded: [],
    context: [],
    candidates: artifacts.map((content, idx) => ({
      id: uid(),
      angle: `방향 ${idx + 1}`,
      content,
    })),
    uploads: [],
    urls: [],
    search: false,
  }
}

test('selectable Markdown units keep fences, quotes, lists, reference links and the end of a long document', () => {
  const units = [
    '# 제목',
    '> 참조\n>\n> 같은 문장',
    '- 하나\n- 둘',
    '```js\nconst a=1\n\n```',
    '    indented()',
  ]
  assert.deepEqual(paragraphs(doc(units.join('\n\n'))), units)
  const references = '[첫 링크][첫]\n\n다음 단락\n\n[첫]: https://example.org'
  assert.deepEqual(paragraphs(doc(references)), [references])
  const many = Array.from({ length: 203 }, (_, i) => String(i)).join('\n\n')
  const pieces = paragraphs(doc(many))
  assert.equal(pieces.length, 180)
  assert.equal(pieces.join('\n\n'), many)
})
test('a manual document is a new round with the chosen order and only contributing sources', () => {
  const { s, a, b, round, pieces } = project()
  const before = structuredClone(s)
  const next = composeDocument(s, [], round.id, '환영합니다', pieces)
  assert.deepEqual(s, before)
  const result = activeRound(next)!
  assert.deepEqual(result.parents, [b.id, a.id])
  assert.deepEqual(result.pins, s.pins)
  assert.equal(result.action, 'mix')
  assert.equal(result.candidates[0].content?.markdown, '다시 만나요.\n\n**안녕하세요**.')
  assert.deepEqual(result.candidates[0].content?.sources, [citation])
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|ticket|route/)
  const portable = readProjectFile(writeProjectFile({ state: next, title: '인사' }, 'all'))
  assert.deepEqual(activeRound(portable.state)?.parents, [b.id, a.id])
  assert.deepEqual(portable.state.rounds[0].candidates[0].content, a.content)
})
test('manual edits and combinations respect pinned sentences, stale work, excluded or unrelated drafts', () => {
  const { s, a, round, pieces } = project()
  assert.throws(
    () => composeDocument(s, [], round.id, '제목', [pieces[0], { ...pieces[1], text: '[링크](안녕하세요)' }]),
    /고정/,
  )
  assert.throws(() => composeDocument(s, [], round.id, '제목', [pieces[0], pieces[0]]), /원문/)
  assert.throws(() => composeDocument(s, [], uid(), '제목', pieces), /탐색/)
  assert.throws(
    () => composeDocument(s, [], round.id, '제목', [{ ...pieces[0], candidateId: uid() }, pieces[1]]),
    /원문/,
  )
  assert.throws(
    () => composeDocument(s, [], round.id, '제목', [{ ...pieces[0], text: 'a'.repeat(300000) }, pieces[1]]),
    /30만/,
  )
  assert.throws(() => requireSentences(s.pins, doc('<!-- 안녕하세요 -->'), a.content), /고정/)
  assert.throws(
    () => requireSentences(s.pins, { ...doc('다른 글'), summary: '안녕하세요' }, a.content),
    /고정/,
  )
  requireSentences(s.pins, doc('이웃 문서 수정'), doc('이웃 문서'))
  s.rounds[0].candidates[0].rejected = true
  assert.throws(() => composeDocument(s, [], round.id, '제목', pieces), /원문/)
})

test('composeDocument supports cross-round parents with full lineage and portable round-trip', () => {
  const r0 = makeRound('document', [doc('1라운드 핵심 문단', { sources: [citation] })])
  const r1 = makeRound('document', [doc('2라운드 보강 문단', { sources: [citation, citation2] })])
  const state: Workspace = { ...empty(), active: r1.id, rounds: [r0, r1] }
  const c0 = r0.candidates[0]
  const c1 = r1.candidates[0]
  const next = composeDocument(state, [], r1.id, '교차 라운드 조합', [
    { candidateId: c0.id, text: '1라운드 핵심 문단' },
    { candidateId: c1.id, text: '2라운드 보강 문단' },
  ])
  const mixed = activeRound(next)!
  assert.equal(mixed.action, 'mix')
  assert.equal(mixed.format, 'document')
  assert.deepEqual(mixed.parents, [c0.id, c1.id])
  assert.equal(mixed.candidates[0].content?.sources.length, 2)
  const restored = readProjectFile(writeProjectFile({ title: '교차 문서', state: next }, 'all'))
  assert.deepEqual(activeRound(restored.state)?.parents, [c0.id, c1.id])
})

test('composeCode mixes files across rounds, validates paths/limits/pins, and caps deduplicated sources', () => {
  const manySources = Array.from({ length: 40 }, (_, i) => ({
    url: `https://example.org/ref/${i}`,
    title: `Ref ${i}`,
  }))
  const moreSources = Array.from({ length: 40 }, (_, i) => ({
    url: `https://example.org/ref/${i + 25}`,
    title: `Ref ${i + 25}`,
  }))
  const r0 = makeRound('code', [
    doc('', { files: { 'src/app.ts': 'export const ok = true\n' }, sources: manySources }),
  ])
  const r1 = makeRound('code', [
    doc('', { files: { 'src/util.ts': 'export const msg = "고정 문구"\n' }, sources: moreSources }),
  ])
  let state: Workspace = { ...empty(), active: r1.id, rounds: [r0, r1] }
  state = pin(state, { label: '문장', value: '고정 문구' })
  const c0 = r0.candidates[0]
  const c1 = r1.candidates[0]

  const mixedState = composeCode(state, [], r1.id, '통합 코드', [
    { candidateId: c0.id, path: 'src/app.ts', content: 'export const ok = true\n' },
    { candidateId: c1.id, path: 'src/util.ts', content: 'export const msg = "고정 문구"\n' },
  ])
  const round = activeRound(mixedState)!
  assert.equal(round.action, 'mix')
  assert.equal(round.format, 'code')
  assert.deepEqual(round.parents, [c0.id, c1.id])
  assert.deepEqual(round.candidates[0].content?.files, {
    'src/app.ts': 'export const ok = true\n',
    'src/util.ts': 'export const msg = "고정 문구"\n',
  })
  assert.equal(round.candidates[0].content?.sources.length, 60)

  // Validation checks
  assert.throws(
    () =>
      composeCode(state, [], r1.id, 'bad path', [
        { candidateId: c0.id, path: '../escape.ts', content: '고정 문구' },
        { candidateId: c1.id, path: 'src/a.ts', content: 'x' },
      ]),
    /경로/,
  )
  assert.throws(
    () =>
      composeCode(state, [], r1.id, 'too big', [
        { candidateId: c0.id, path: 'src/big.ts', content: 'a'.repeat(1_500_001) },
        { candidateId: c1.id, path: 'src/b.ts', content: '고정 문구' },
      ]),
    /1\.5MB/,
  )
  assert.throws(
    () =>
      composeCode(state, [], r1.id, 'single parent', [
        { candidateId: c0.id, path: 'src/a.ts', content: '고정 문구' },
        { candidateId: c0.id, path: 'src/b.ts', content: 'x' },
      ]),
    /두 개 이상/,
  )
  assert.throws(
    () =>
      composeCode(state, [], r1.id, 'missing pin', [
        { candidateId: c0.id, path: 'src/a.ts', content: 'no phrase' },
        { candidateId: c1.id, path: 'src/b.ts', content: 'still missing' },
      ]),
    /고정/,
  )
  assert.throws(
    () =>
      composeCode(
        state,
        [],
        r1.id,
        'too many',
        Array.from({ length: 181 }, (_, i) => ({
          candidateId: i % 2 === 0 ? c0.id : c1.id,
          path: `src/f${i}.ts`,
          content: '고정 문구',
        })),
      ),
    /180/,
  )
})

test('composeTable produces data or decision format depending on weights and enforces schema & pins', () => {
  const r0 = makeRound('data', [
    doc('', { table: { columns: ['항목', '비용'], rows: [['A', '10']] }, sources: [citation] }),
  ])
  const r1 = makeRound('decision', [
    doc('', {
      table: { columns: ['항목', '비용'], rows: [['B', '20']], weights: [2] },
      sources: [citation2],
    }),
  ])
  let state: Workspace = { ...empty(), active: r1.id, rounds: [r0, r1] }
  state = pin(state, { label: '문장', value: '핵심 옵션' })
  const c0 = r0.candidates[0]
  const c1 = r1.candidates[0]

  const dataTable: Chart = {
    columns: ['선택지', '월 비용'],
    rows: [
      ['핵심 옵션', '10'],
      ['대안 B', '20'],
    ],
  }
  const dataState = composeTable(state, [], r1.id, '데이터 표 조합', dataTable, [c0.id, c1.id])
  const dataRound = activeRound(dataState)!
  assert.equal(dataRound.format, 'data')
  assert.equal(dataRound.action, 'mix')
  assert.deepEqual(dataRound.parents, [c0.id, c1.id])
  assert.deepEqual(dataRound.candidates[0].content?.table, dataTable)

  const decisionTable: Chart = { ...dataTable, weights: [3] }
  const decisionState = composeTable(state, [], r1.id, '의사결정 표 조합', decisionTable, [c0.id, c1.id])
  assert.equal(activeRound(decisionState)!.format, 'decision')

  assert.throws(
    () =>
      composeTable(state, [], r1.id, '잘못된 행', { columns: ['A', 'B'], rows: [['핵심 옵션']] }, [
        c0.id,
        c1.id,
      ]),
    /표 형식/,
  )
  assert.throws(() => composeTable(state, [], r1.id, '부모 하나', dataTable, [c0.id]), /두 개 이상/)
  assert.throws(
    () =>
      composeTable(state, [], r1.id, '고정 누락', { columns: ['A', 'B'], rows: [['X', '1']] }, [
        c0.id,
        c1.id,
      ]),
    /고정/,
  )
})

test('extractHtmlSections, extractCssTokenBlock and composeHtml support semantic HTML & CSS token mixing', () => {
  const htmlA = `<!doctype html>
<html>
<head>
  <style>
    /* comment with --ignored: red; */
    :root {
      --bg: #ffffff;
      --accent: #2563eb;
      color: black;
    }
    :root {
      --accent: #1d4ed8;
      --radius: 12px
    }
    body { margin: 0; }
  </style>
</head>
<body>
  <header aria-label="상단 바"><nav><a href="#">Home</a></nav></header>
  <main>
    <section data-idk="hero"><h1>새로운 시작</h1></section>
    <div data-idk="pricing"><h2>요금제</h2></div>
  </main>
  <aside id="tips">도움말</aside>
  <footer>© 2026</footer>
</body>
</html>`

  const sections = extractHtmlSections(htmlA)
  assert.deepEqual(
    sections.map((s) => ({ id: s.id, tag: s.tag, label: s.label })),
    [
      { id: 'header-1', tag: 'header', label: '상단 바' },
      { id: 'hero', tag: 'section', label: '새로운 시작' },
      { id: 'pricing', tag: 'div', label: '요금제' },
      { id: 'tips', tag: 'aside', label: 'tips' },
      { id: 'footer-5', tag: 'footer', label: 'footer' },
    ],
  )
  assert.ok(sections[0].html.startsWith('<header'))
  assert.ok(sections[0].html.includes('<nav>'))

  const simpleHtml = '<body><header>H</header><main><p>단일 본문</p></main><footer>F</footer></body>'
  assert.deepEqual(
    extractHtmlSections(simpleHtml).map((s) => s.tag),
    ['header', 'main', 'footer'],
  )

  const tokens = extractCssTokenBlock(htmlA)
  assert.equal(tokens, ':root {\n  --bg: #ffffff;\n  --accent: #1d4ed8;\n  --radius: 12px;\n}')
  assert.equal(extractCssTokenBlock('<html><body>:root { --fake: 1; }</body></html>'), undefined)

  const r0 = makeRound('prototype', [doc('', { files: { 'index.html': htmlA }, sources: [citation] })])
  const r1 = makeRound('prototype', [doc('', { files: { 'index.html': simpleHtml }, sources: [citation2] })])
  let state: Workspace = { ...empty(), active: r1.id, rounds: [r0, r1] }
  state = pin(state, {
    label: '화면 요소',
    value: '[data-idk="hero"]',
    element: {
      selector: '[data-idk="hero"]',
      html: '<section data-idk="hero"><h1>새로운 시작</h1></section>',
      file: 'index.html',
    },
  })
  const c0 = r0.candidates[0]
  const c1 = r1.candidates[0]

  const combined = `<!doctype html><html><head><style>${tokens}</style></head><body>${sections[1].html}<footer>F</footer></body></html>`
  const next = composeHtml(state, [], r1.id, '화면 조합', combined, [c0.id, c1.id])
  const round = activeRound(next)!
  assert.equal(round.format, 'prototype')
  assert.equal(round.action, 'mix')
  assert.deepEqual(round.parents, [c0.id, c1.id])
  assert.equal(round.candidates[0].content?.files['index.html'], combined)

  assert.throws(
    () =>
      composeHtml(state, [], r1.id, '요소 누락', '<html><body><footer>only</footer></body></html>', [
        c0.id,
        c1.id,
      ]),
    /고정/,
  )
  assert.throws(
    () => composeHtml(state, [], r1.id, '크기 초과', 'a'.repeat(1_500_001), [c0.id, c1.id]),
    /1\.5MB/,
  )
  assert.throws(() => composeHtml(state, [], r1.id, '부모 하나', combined, [c0.id]), /두 개 이상/)
})

test('composeSlides mixes slides across rounds, builds markdown outline, validates uniqueness/bounds/pins', () => {
  const slide1: SlideItem = { id: 's1', title: '문제 정의', body: '핵심 지표를 유지합니다.', layout: 'cover' }
  const slide2: SlideItem = { id: 's2', title: '해결 전략', body: '단계별 실행안', layout: 'content' }
  const r0 = makeRound('slide', [doc('', { slides: [slide1], sources: [citation] })])
  const r1 = makeRound('slide', [doc('', { slides: [slide2], sources: [citation2] })])
  let state: Workspace = { ...empty(), active: r1.id, rounds: [r0, r1] }
  state = pin(state, { label: '문장', value: '핵심 지표를 유지합니다.' })
  const c0 = r0.candidates[0]
  const c1 = r1.candidates[0]

  const next = composeSlides(state, [], r1.id, '발표 자료 조합', [
    { candidateId: c0.id, slide: slide1 },
    { candidateId: c1.id, slide: slide2 },
  ])
  const round = activeRound(next)!
  assert.equal(round.format, 'slide')
  assert.equal(round.action, 'mix')
  assert.deepEqual(round.parents, [c0.id, c1.id])
  assert.deepEqual(round.candidates[0].content?.slides, [slide1, slide2])
  assert.ok(round.candidates[0].content?.markdown.includes('## 1. 문제 정의'))
  assert.ok(round.candidates[0].content?.markdown.includes('## 2. 해결 전략'))

  assert.throws(
    () =>
      composeSlides(state, [], r1.id, '중복 ID', [
        { candidateId: c0.id, slide: slide1 },
        { candidateId: c1.id, slide: { ...slide2, id: 's1' } },
      ]),
    /중복/,
  )
  assert.throws(
    () =>
      composeSlides(state, [], r1.id, '고정 누락', [
        { candidateId: c0.id, slide: { id: 'x1', title: 'A', body: '다른 내용' } },
        { candidateId: c1.id, slide: slide2 },
      ]),
    /고정/,
  )
  assert.throws(
    () =>
      composeSlides(
        state,
        [],
        r1.id,
        '61장 초과',
        Array.from({ length: 61 }, (_, i) => ({
          candidateId: i % 2 === 0 ? c0.id : c1.id,
          slide: { id: `s-${i}`, title: `T${i}`, body: '핵심 지표를 유지합니다.' },
        })),
      ),
    /60장/,
  )
})
