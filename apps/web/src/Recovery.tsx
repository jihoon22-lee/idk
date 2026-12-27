import { Component, type ReactNode } from 'react'
import { RefreshCw, PanelsTopLeft } from 'lucide-react'
import { useApp } from './state.tsx'
import { Modal } from './common.tsx'

/** Leave the workbench, its save queue and the rest of the page mounted on a view error.
 * A failed import may need new assets. Do not reload or re-dispatch on someone's behalf. */
export default class Recovery extends Component<
  { children: ReactNode; overlay?: boolean },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (this.state.failed)
      return <Fallback overlay={this.props.overlay} retry={() => this.setState({ failed: false })} />
    return this.props.children
  }
}
function Fallback({ overlay, retry }: { overlay?: boolean; retry: () => void }) {
  const app = useApp()
  const details =
    '연결 상태를 확인해 주세요. 저장 중인 변경은 새로고침 전에 확인하세요. 실행 요청은 다시 보내지 않습니다.'
  const reload = (
    <button className="secondary small" onClick={() => window.location.reload()}>
      <RefreshCw size={15} />
      페이지 새로고침
    </button>
  )
  if (overlay)
    return (
      <Modal title="이 창을 불러오지 못했습니다" description={details} close={() => app.show(undefined)}>
        <div className="row">
          {reload}
          <button className="primary small" onClick={() => app.show(undefined)}>
            작업 계속하기
          </button>
        </div>
      </Modal>
    )
  return (
    <section className="recovery-view" role="alert">
      <PanelsTopLeft size={25} />
      <h2>화면을 불러오지 못했습니다</h2>
      <p>{details}</p>
      <div className="row-center flex-wrap">
        <button className="primary small" onClick={retry}>
          화면 다시 열기
        </button>
        {reload}
        {app.project && !app.project.id.startsWith('guest/') && (
          <button className="secondary small" onClick={() => app.show('checkpoints')}>
            저장 지점
          </button>
        )}
      </div>
    </section>
  )
}
