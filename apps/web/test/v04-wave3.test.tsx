import { after, afterEach, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { installDom } from './dom.ts'
import type { ReplayStep } from '@idk/contracts/lite'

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

test('ActionReplayBar renders step count, status dots, password notice, and triggers actions', async () => {
  const { fireEvent, render, screen } = await import('@testing-library/react')
  const { default: ActionReplayBar } = await import('../src/ActionReplayBar.tsx')

  const steps: ReplayStep[] = [
    { id: 's1', atMs: 10, kind: 'click', selector: '#go' },
    { id: 's2', atMs: 30, kind: 'input', selector: '#name', value: 'kim' },
  ]
  let toggled = 0
  let replayed = 0
  let cleared = 0
  const { rerender } = render(
    <ActionReplayBar
      recording={false}
      steps={steps}
      results={[
        { id: 's1', ok: true },
        { id: 's2', ok: false },
      ]}
      onToggleRecord={() => {
        toggled++
      }}
      onReplay={() => {
        replayed++
      }}
      onClear={() => {
        cleared++
      }}
    />,
  )

  assert.ok(screen.getByText('2 / 100 스텝'))
  assert.ok(screen.getByText(/비밀번호·결제 필드는 기록하지 않습니다/))
  fireEvent.click(screen.getByRole('button', { name: '조작 녹화' }))
  fireEvent.click(screen.getByRole('button', { name: '다른 후보에도 재생' }))
  fireEvent.click(screen.getByRole('button', { name: '녹화 초기화' }))
  assert.equal(toggled, 1)
  assert.equal(replayed, 1)
  assert.equal(cleared, 1)

  rerender(
    <ActionReplayBar recording steps={[]} onToggleRecord={() => {}} onReplay={() => {}} onClear={() => {}} />,
  )
  assert.ok(screen.getByRole('button', { name: '녹화 중지' }))
  assert.equal(
    (screen.getByRole('button', { name: '다른 후보에도 재생' }) as HTMLButtonElement).disabled,
    true,
  )
})

test('WebContainerPreview defaults collapsed, enforces safePath filtering, and tears down prior instance', async () => {
  const { act, fireEvent, render, screen } = await import('@testing-library/react')
  const { default: WebContainerPreview } = await import('../src/WebContainerPreview.tsx')

  render(
    <>
      <WebContainerPreview
        files={{
          'package.json': '{"name":"demo"}',
          'src/index.ts': 'console.log(1)',
          '.env.local': 'SECRET=1',
          '../escape.txt': 'bad',
          '/abs.txt': 'bad',
        }}
      />
      <WebContainerPreview files={{ 'package.json': '{"name":"second"}' }} />
    </>,
  )

  assert.equal(screen.queryAllByTitle('WebContainers 격리 미리보기').length, 0)
  const openButtons = screen.getAllByRole('button', { name: '격리 셸 열기' })
  fireEvent.click(openButtons[0]!)
  assert.equal(screen.getAllByTitle('WebContainers 격리 미리보기').length, 1)

  const iframe = screen.getByTitle('WebContainers 격리 미리보기') as HTMLIFrameElement
  assert.equal(iframe.getAttribute('src'), '/api/webcontainer-shell')

  const posted: unknown[] = []
  const mockWin = { postMessage: (msg: unknown) => posted.push(msg) } as unknown as Window
  Object.defineProperty(iframe, 'contentWindow', {
    configurable: true,
    value: mockWin,
  })
  const ev = new window.MessageEvent('message', { data: { type: 'wc:shell-ready' } })
  Object.defineProperty(ev, 'source', { value: mockWin })
  act(() => {
    window.dispatchEvent(ev)
  })
  assert.equal(posted.length, 1)
  const payload = posted[0] as { type: string; files: Record<string, string> }
  assert.equal(payload.type, 'wc:mount')
  assert.deepEqual(Object.keys(payload.files).sort(), ['package.json', 'src/index.ts'])

  // Opening second instance automatically tears down the first (max 1 active)
  fireEvent.click(openButtons[1]!)
  assert.equal(screen.getAllByTitle('WebContainers 격리 미리보기').length, 1)
})
