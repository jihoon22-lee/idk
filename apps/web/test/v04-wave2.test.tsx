import { after, afterEach, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { installDom } from './dom.ts'
import type { PreferenceHypothesis } from '@idk/contracts/lite'

let teardownDom: (() => void) | undefined

before(() => {
  teardownDom = installDom()
})

afterEach(async () => {
  const { cleanup } = await import('@testing-library/react')
  cleanup()
  document.body.innerHTML = ''
})

after(() => {
  teardownDom?.()
  teardownDom = undefined
})

test('HypothesisCard renders traceable evidence and dispatches explicit 3-button resolution', async () => {
  const { fireEvent, render, screen } = await import('@testing-library/react')
  const { default: HypothesisCard } = await import('../src/HypothesisCard.tsx')

  const hyp: PreferenceHypothesis = {
    id: 'hyp-1',
    statement: '카드형 레이아웃을 선호하는 것으로 추정됩니다.',
    evidence: { pairAnswerIndices: [0, 2], noteQuotes: ['카드가 읽기 편함'], confidence: 'medium' },
    status: 'pending',
    createdAt: new Date().toISOString(),
  }

  const calls: Array<[string, string]> = []
  render(<HypothesisCard hypothesis={hyp} onResolve={(id, st) => calls.push([id, st])} />)

  assert.ok(screen.getByText(/사용자 확정 아님/))
  assert.ok(screen.getByText(/카드가 읽기 편함/))
  fireEvent.click(screen.getByRole('button', { name: '이 회차만 적용' }))
  fireEvent.click(screen.getByRole('button', { name: '장기 선호로 승격' }))
  fireEvent.click(screen.getByRole('button', { name: '무시' }))
  assert.deepEqual(calls, [
    ['hyp-1', 'accepted_round'],
    ['hyp-1', 'promoted_long_term'],
    ['hyp-1', 'dismissed'],
  ])
})

test('MapElitesView badges heuristic placements, masks ratings in blind mode, and drafts empty cells', async () => {
  const { fireEvent, render, screen } = await import('@testing-library/react')
  const { default: MapElitesView } = await import('../src/MapElitesView.tsx')

  let drafted = ''
  render(
    <MapElitesView
      blind
      items={[
        {
          id: 'c1',
          roundId: 'r1',
          title: '후보 하나',
          rating: 91.5,
          artifact: { title: '후보 하나', summary: '', markdown: '짧음', parts: [], files: {}, sources: [] },
        },
      ]}
      onChangeSpace={() => {}}
      onOpenCandidate={() => {}}
      onDraftEmptyCell={(prompt) => {
        drafted = prompt
      }}
    />,
  )

  assert.ok(screen.getAllByText(/자동 추정/).length >= 1)
  assert.equal(screen.queryByText('91.5'), null)
  const emptyBtn = screen.getAllByRole('button', { name: /가설 초안 작성/ })[0]!
  fireEvent.click(emptyBtn)
  assert.ok(drafted.includes('탐색 좌표 가설'))
})
