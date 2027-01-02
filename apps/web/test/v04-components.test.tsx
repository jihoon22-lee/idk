import { after, afterEach, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { installDom } from './dom.ts'
import type { A2UIDocument, Constraint, ElicitationForm } from '@idk/contracts/lite'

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

test('A2UIRenderer renders declarative widgets, binds dataModel, sanitizes URLs, and supports pinning', async () => {
  const { fireEvent, render, screen } = await import('@testing-library/react')
  const { A2UIRenderer, safeA2UIUrl } = await import('../src/formats/a2ui/A2UIRenderer.tsx')

  assert.equal(safeA2UIUrl('javascript:alert(1)'), undefined)
  assert.equal(safeA2UIUrl('http://insecure.example'), undefined)
  assert.equal(safeA2UIUrl('https://safe.example/docs'), 'https://safe.example/docs')
  assert.equal(safeA2UIUrl('#section-1'), '#section-1')

  const doc: A2UIDocument = {
    mode: 'a2ui',
    catalogVersion: '1.0',
    rootId: 'root',
    nodes: [
      {
        id: 'root',
        type: 'Column',
        children: [
          { id: 'name', type: 'TextField', props: { label: '제목 입력' }, bind: '/form/title' },
          { id: 'preview', type: 'Heading', bind: '/form/title' },
          { id: 'bad-link', type: 'Text', props: { text: '안전 텍스트', href: 'javascript:alert(1)' } },
          { id: 'act', type: 'Button', props: { label: '적용' }, action: { name: 'apply_filter' } },
        ],
      },
    ],
    dataModel: { form: { title: '초기 제목' } },
  }

  const pinned: Array<Omit<Constraint, 'id'>> = []
  let fired = ''
  render(
    <A2UIRenderer
      doc={doc}
      picking
      onPinNode={(p) => pinned.push(p)}
      onAction={(name) => {
        fired = name
      }}
    />,
  )

  const input = screen.getByLabelText('제목 입력') as HTMLInputElement
  assert.equal(input.value, '초기 제목')
  fireEvent.change(input, { target: { value: '변경된 제목' } })
  assert.ok(screen.getByText('변경된 제목'))

  // javascript: URL must render as plain text, not an anchor tag
  assert.equal(screen.queryByRole('link', { name: '안전 텍스트' }), null)
  assert.ok(screen.getByText('안전 텍스트'))

  fireEvent.click(screen.getByRole('button', { name: '적용' }))
  assert.equal(fired, 'apply_filter')

  fireEvent.click(screen.getByRole('button', { name: 'Heading preview 고정' }))
  assert.equal(pinned[0]?.element?.appNodeId, 'preview')
})

test('ElicitationCards allows 2-3 option selection and round-scoped submit or skip', async () => {
  const { fireEvent, render, screen } = await import('@testing-library/react')
  const { default: ElicitationCards } = await import('../src/ElicitationCards.tsx')

  const form: ElicitationForm = {
    id: 'e1',
    questions: [
      {
        id: 'density',
        prompt: '레이아웃 밀도',
        kind: 'single',
        allowOther: false,
        options: [
          { id: 'airy', title: '여유롭게', summary: '넓은 여백' },
          { id: 'dense', title: '조밀하게', summary: '많은 정보' },
        ],
      },
    ],
  }

  let submitted: Record<string, string[]> | undefined
  let skipped = false
  render(
    <ElicitationCards
      form={form}
      onSubmit={(sel) => {
        submitted = sel
      }}
      onSkip={() => {
        skipped = true
      }}
    />,
  )

  const submitBtn = screen.getByRole('button', { name: '선택 반영해 계속' }) as HTMLButtonElement
  assert.equal(submitBtn.disabled, true)
  fireEvent.click(screen.getByRole('button', { name: /여유롭게/ }))
  assert.equal(submitBtn.disabled, false)
  fireEvent.click(submitBtn)
  assert.deepEqual(submitted, { density: ['airy'] })

  fireEvent.click(screen.getByRole('button', { name: '건너뛰고 바로 생성' }))
  assert.equal(skipped, true)
})
