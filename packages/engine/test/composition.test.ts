import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Artifact, Round, Workspace } from '@idk/contracts'
import { activeRound, empty, now, pin, uid } from '../src/index.ts'
import { paragraphs, composeDocument, requireSentences } from '../src/composition.ts'
import { readProjectFile, writeProjectFile } from '../src/portable.ts'

const citation = { url: 'https://example.org/survey', title: 'Survey' }
function doc(markdown: string): Artifact {
  return { markdown, title: '원문', summary: '', files: {}, parts: [], sources: [citation] }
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
