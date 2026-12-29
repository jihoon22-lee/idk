import { after, afterEach, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { installDom } from './dom.ts'
import type { Controller, ToastItem } from '../src/state.tsx'

const PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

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

test('ConfirmHost resolves askConfirm and askPrompt sequentially via accessible buttons', async () => {
  const { act, fireEvent, render, screen } = await import('@testing-library/react')
  const { ConfirmHost, askConfirm, askPrompt } = await import('../src/ConfirmDialog.tsx')

  render(<ConfirmHost />)

  let first!: Promise<boolean>
  let second!: Promise<string | null>
  act(() => {
    first = askConfirm({
      title: '삭제 확인',
      message: '이 초안을 삭제할까요?',
      confirmLabel: '삭제',
      cancelLabel: '유지',
      danger: true,
    })
    second = askPrompt({
      title: '이름 변경',
      label: '새 제목',
      defaultValue: '초안 1',
      confirmLabel: '저장',
    })
  })

  assert.ok(screen.getByRole('dialog'))
  assert.ok(screen.getByText('이 초안을 삭제할까요?'))
  fireEvent.click(screen.getByRole('button', { name: '삭제' }))
  assert.equal(await first, true)

  // Second queued prompt opens immediately after first closes
  const input = screen.getByLabelText('새 제목') as HTMLInputElement
  assert.equal(input.value, '초안 1')
  fireEvent.change(input, { target: { value: '최종본' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  assert.equal(await second, '최종본')
})

test('ToastStack keeps polite and assertive live regions mounted and dismisses toasts', async () => {
  const { fireEvent, render, screen } = await import('@testing-library/react')
  const { AppContext } = await import('../src/state.tsx')
  const { ToastStack } = await import('../src/ToastStack.tsx')

  const dismissed: string[] = []
  const toasts: ToastItem[] = [
    { id: 't-info', message: '저장되었습니다.', tone: 'good', duration: 60_000, createdAt: Date.now() },
    {
      id: 't-err',
      message: '네트워크 오류가 발생했습니다.',
      tone: 'error',
      duration: 60_000,
      createdAt: Date.now(),
    },
  ]
  const mockApp = {
    toasts,
    dismissToast: (id: string) => dismissed.push(id),
  } as unknown as Controller

  const { container } = render(
    <AppContext value={mockApp}>
      <ToastStack />
    </AppContext>,
  )

  assert.ok(container.querySelector('[aria-live="polite"]'))
  assert.ok(container.querySelector('[aria-live="assertive"]'))
  assert.ok(screen.getByRole('status'))
  assert.ok(screen.getByRole('alert'))
  assert.ok(screen.getByText('저장되었습니다.'))
  assert.ok(screen.getByText('네트워크 오류가 발생했습니다.'))

  const closeButtons = screen.getAllByRole('button', { name: '알림 닫기' })
  fireEvent.click(closeButtons[0]!)
  assert.deepEqual(dismissed, ['t-info'])
})

test('PinStatusBadge displays compact summary and expands detailed status popover', async () => {
  const { fireEvent, render, screen } = await import('@testing-library/react')
  const { PinStatusBadge } = await import('../src/workspace/PinStatusBadge.tsx')

  const statuses = [
    { id: 'p1', label: '톤', status: 'verified' as const, detail: '본문에서 확인됨' },
    { id: 'p2', label: '가격 문구', status: 'violated' as const, detail: '누락됨' },
  ]

  render(<PinStatusBadge statuses={statuses} compact />)
  const trigger = screen.getByRole('button', { name: '고정 1건 확인 필요' })
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')

  fireEvent.click(trigger)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  const region = screen.getByRole('region', { name: '고정 조건 검증 상세' })
  assert.ok(region.textContent?.includes('톤'))
  assert.ok(region.textContent?.includes('가격 문구'))
  assert.ok(region.textContent?.includes('확인됨'))
  assert.ok(region.textContent?.includes('누락됨'))
})

test('Prose sanitizes unsafe links/HTML and highlights pins outside code blocks', async () => {
  const { render } = await import('@testing-library/react')
  const { Prose } = await import('../src/document/Prose.tsx')

  const md = [
    '핵심 문장은 반드시 유지해야 합니다.',
    '',
    '[안전 링크](https://example.com) · [차단 링크](javascript:alert(1))',
    '',
    '<script>window.__xss = true</script>',
    '',
    '```ts',
    'const note = "핵심 문장"',
    '```',
  ].join('\n')

  const { container } = render(<Prose text={md} pins={['핵심 문장']} />)

  // Safe https link has noopener noreferrer
  const anchors = [...container.querySelectorAll('a')]
  assert.equal(anchors.length, 1)
  assert.equal(anchors[0]!.getAttribute('href'), 'https://example.com')
  assert.equal(anchors[0]!.getAttribute('rel'), 'noopener noreferrer')

  // Unsafe javascript: link is neutralized to a plain span, and <script> is absent
  assert.equal(container.querySelector('script'), null)
  assert.ok(container.textContent?.includes('차단 링크'))

  // Pin is highlighted in prose paragraph, NOT inside <code>
  const marks = [...container.querySelectorAll('mark')]
  assert.equal(marks.length, 1)
  assert.equal(marks[0]!.textContent, '핵심 문장')
  assert.equal(container.querySelector('pre mark'), null)
})

test('ImageWipeCompare moves wipe divider via keyboard and rejects unsafe non-raster URLs', async () => {
  const { fireEvent, render, screen } = await import('@testing-library/react')
  const { ImageWipeCompare } = await import('../src/formats/ImageView.tsx')

  const { unmount } = render(
    <ImageWipeCompare
      left={{ label: 'A', title: '시안 A', src: PIXEL_PNG }}
      right={{ label: 'B', title: '시안 B', src: PIXEL_PNG }}
      close={() => {}}
    />,
  )

  const slider = screen.getByRole('slider', { name: '이미지 와이프 분할 위치' })
  assert.equal(slider.getAttribute('aria-valuenow'), '50')

  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  assert.equal(slider.getAttribute('aria-valuenow'), '52')

  fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true })
  assert.equal(slider.getAttribute('aria-valuenow'), '42')

  fireEvent.keyDown(slider, { key: 'Home' })
  assert.equal(slider.getAttribute('aria-valuenow'), '0')

  fireEvent.keyDown(slider, { key: 'End' })
  assert.equal(slider.getAttribute('aria-valuenow'), '100')
  unmount()

  render(
    <ImageWipeCompare
      left={{ label: 'A', title: 'SVG', src: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }}
      right={{ label: 'B', title: '시안 B', src: PIXEL_PNG }}
      close={() => {}}
    />,
  )
  assert.ok(screen.getByRole('alert'))
})
