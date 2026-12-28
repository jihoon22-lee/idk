import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  answerPair,
  createRound,
  defaultSettings,
  editVersion,
  empty,
  mark,
  newReview,
  uid,
  now,
  pin,
  recordReview,
  reject,
  confirmCandidate,
} from '../src/index.ts'
import { recordFollowUp, notebook } from '../src/notebook.ts'
import { writeProjectFile, readProjectFile } from '../src/portable.ts'
import type { Artifact, Job } from '@idk/contracts'

const content: Artifact = {
  title: '초안',
  summary: '결과를 확인합니다',
  markdown: '원고 원문',
  files: { 'a.ts': 'PRIVATE_SOURCE' },
  parts: [],
  sources: [],
}
const note = 'ONLY_FOR_ME'
const todo = '집으로 돌아와서 검토하기'
const draft = { note, items: [{ id: uid(), label: todo, done: true }] }
function sample() {
  const { state, round } = createRound(
    empty({ ...defaultSettings(), route: { provider: 'compatible', model: 'fixture', via: 'server' } }),
    {
      action: 'new',
      format: 'document',
      text: '연습',
      jobs: [],
    },
  )
  const [candidate] = round.candidates
  let s = mark(state, candidate.id, { content, buildTicket: 'build' })
  s = pin(s, { label: '지킬 것', value: '가까운 글자' })
  s = confirmCandidate(s, candidate, content, '차분한 문장')
  s = recordFollowUp(s, round.id, draft)
  return { s, round: s.rounds[0], candidate }
}
test('personal checklists stay separate from automated evidence and do not leak private logs or paths', () => {
  const { s, round } = sample()
  const job: Job = {
    id: uid(),
    projectId: uid(),
    status: 'unknown',
    logs: ['PRIVATE_LOG'],
    createdAt: now(),
    updatedAt: now(),
    cancelRequested: false,
    payload: { ticket: 'build', source: { kind: 'local', ref: 'PRIVATE_FOLDER' } },
    result: {
      build: {
        buildId: uid(),
        changedPaths: [],
        checks: [{ name: 'browser', status: 'skipped', detail: 'PRIVATE_REPORT' }],
        canApply: false,
        location: 'local',
        diff: 'PRIVATE_PATCH',
      },
    },
  }
  const result = notebook(
    { state: { ...s, context: ['PRIVATE_PREFERENCE'], hypothesis: 'PRIVATE_GUESS' }, title: '글쓰기' },
    round,
    [job],
  )
  assert.equal(result.rows[0].label, '확정')
  for (const v of ['차분한 문장', '가까운 글자', '[x] ' + todo, '빌드 · 미확인', 'browser · 건너뜀'])
    assert.ok(result.markdown.includes(v))
  assert.doesNotMatch(result.markdown, /PRIVATE_|통과/)
  const saved = readProjectFile(writeProjectFile({ state: s, title: '글쓰기' }, 'current'))
  assert.deepEqual(saved.state.rounds[0].followUp, draft)
  assert.ok(!notebook(saved, saved.state.rounds[0], []).markdown.includes('빌드 ·'))
  assert.ok(!recordFollowUp(s, round.id, { note: ' ', items: [] }).rounds[0].followUp)
})
test('saving or resetting a direction never inserts the private checklist into a model request', () => {
  const { s, candidate } = sample()
  const next = editVersion(s, candidate, content)
  assert.ok(!next.rounds[1].followUp)
  for (const action of ['branch', 'other', 'keep', 'reset', 'rethink'] as const) {
    const result = createRound(s, {
      action,
      format: 'document',
      text: '다른 글',
      parentIds: [candidate.id],
      jobs: [],
    })
    assert.equal(result.round.followUp, undefined)
    assert.deepEqual(result.state.rounds[0].followUp, draft)
    for (const value of [note, todo]) assert.ok(!JSON.stringify(result.payloads).includes(value))
  }
  assert.throws(() => recordFollowUp(s, 'missing', draft))
  assert.throws(() => recordFollowUp(s, s.active, { ...draft, note: 'b'.repeat(4001) }))
})

test('notebook drops stale pairReview when a reviewed candidate is rejected, uses latest evaluation, and escapes block tokens cleanly', () => {
  const { state, round } = createRound(
    empty({ ...defaultSettings(), route: { provider: 'compatible', model: 'fixture', via: 'server' } }),
    { action: 'new', format: 'document', text: '# 가짜 제목 목표\n- 항목 1', jobs: [] },
  )
  const [a, b, c] = round.candidates
  let s = mark(state, a.id, { content: { ...content, title: '후보 A' } })
  s = mark(s, b.id, { content: { ...content, title: '후보 B' } })
  s = mark(s, c.id, { content: { ...content, title: '후보 C' } })
  const review = answerPair(newReview([a.id, b.id, c.id]), 'left', '첫 비교')
  s = recordReview(s, s.rounds[0], review)
  s = {
    ...s,
    evaluations: [
      {
        candidateId: a.id,
        useful: false,
        unexpected: false,
        note: '오래된 평가',
        at: '2026-01-01T00:00:00.000Z',
      },
      {
        candidateId: a.id,
        useful: true,
        unexpected: true,
        note: '최신 평가\n# 내부 헤더',
        at: '2026-01-02T00:00:00.000Z',
      },
    ],
  }
  s = recordFollowUp(s, s.rounds[0].id, {
    note: '첫 줄 메모\n# 가짜 헤더\n> 가짜 인용\n- 가짜 목록\n* 가짜 별\n\n둘째 문단',
    items: [{ id: uid(), label: '# 체크 항목', done: false }],
  })
  s = mark(s, a.id, { notes: '첫째 이유\n- 둘째 이유' })

  const current = notebook({ title: '# 프로젝트 제목', state: s }, s.rounds[0], [])
  assert.ok(current.markdown.includes('## 비교 기록'))
  assert.ok(current.markdown.includes('둘씩 고르기 · 비교'))
  assert.ok(current.markdown.includes('최신 평가'))
  assert.ok(!current.markdown.includes('오래된 평가'))
  assert.equal(current.rows[0].feedback?.note, '최신 평가\n# 내부 헤더')

  // Multiline notes preserved and leading block tokens escaped
  assert.ok(current.markdown.includes('# \\# 프로젝트 제목 · 작업 노트'))
  assert.ok(current.markdown.includes('\\# 가짜 제목 목표\n\\- 항목 1'))
  assert.ok(
    current.markdown.includes(
      '첫 줄 메모\n\\# 가짜 헤더\n\\> 가짜 인용\n\\- 가짜 목록\n\\* 가짜 별\n\n둘째 문단',
    ),
  )
  assert.ok(current.markdown.includes('- [ ] \\# 체크 항목'))
  assert.ok(current.markdown.includes('이유 · 첫째 이유\n\\- 둘째 이유'))
  assert.ok(current.markdown.includes('최신 평가\n\\# 내부 헤더'))

  // Rejecting a candidate invalidates the stale pairReview so stale scores & comparison log are omitted
  const afterReject = reject(s, c.id, [], '방향 변경')
  const stale = notebook({ title: '글쓰기', state: afterReject }, afterReject.rounds[0], [])
  assert.ok(!stale.markdown.includes('## 비교 기록'))
  assert.ok(!stale.markdown.includes('둘씩 고르기'))
  assert.equal(stale.rows[0].score, undefined)
})
