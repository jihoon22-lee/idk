import { Component, useState, type ErrorInfo, type ReactNode } from 'react'
import { Check, Copy, RefreshCw, PanelsTopLeft } from 'lucide-react'
import { useApp } from './state.tsx'
import { Modal } from './common.tsx'

type RecoveryState = {
  failed: boolean
  message: string
  detail: string
  chunkError: boolean
}

const initialState: RecoveryState = {
  failed: false,
  message: '',
  detail: '',
  chunkError: false,
}

function isChunkLoadError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error ?? '')
  return (
    name === 'ChunkLoadError' ||
    /Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
      message,
    )
  )
}

/** Leave the workbench, its save queue and the rest of the page mounted on a view error.
 * A failed import may need new assets. Do not reload or re-dispatch on someone's behalf. */
export default class Recovery extends Component<
  { children: ReactNode; overlay?: boolean; onClose?: () => void; onRetry?: () => void },
  RecoveryState
> {
  state: RecoveryState = initialState

  static getDerivedStateFromError(error: unknown): RecoveryState {
    const message = error instanceof Error ? error.message : String(error ?? '')
    const stack = error instanceof Error && error.stack ? error.stack : message
    return {
      failed: true,
      message,
      detail: stack,
      chunkError: isChunkLoadError(error),
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const message = error.message || String(error)
    const detail = [error.stack || message, info.componentStack?.trim()].filter(Boolean).join('\n\n')
    const chunkError = isChunkLoadError(error)
    this.setState((prev) =>
      prev.detail === detail && prev.message === message && prev.chunkError === chunkError
        ? prev
        : { failed: true, message, detail, chunkError },
    )
  }

  render() {
    if (this.state.failed)
      return (
        <Fallback
          overlay={this.props.overlay}
          onClose={this.props.onClose}
          message={this.state.message}
          detail={this.state.detail}
          chunkError={this.state.chunkError}
          retry={() => {
            this.setState(initialState)
            this.props.onRetry?.()
          }}
        />
      )
    return this.props.children
  }
}

function ErrorDetail({ message, detail }: { message: string; detail: string }) {
  const [copied, setCopied] = useState(false)
  const text = detail || message
  if (!text) return null
  const copy = () => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 2000)
      })
      .catch(() => {})
  }
  return (
    <details className="mt-3.5 w-full rounded-md border border-line bg-soft px-3 py-2 text-left">
      <summary className="text-xs font-semibold text-muted">오류 상세 보기</summary>
      <pre className="mt-2 mb-1 max-h-[180px] overflow-auto font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-body [scrollbar-width:thin]">
        {text}
      </pre>
      <div className="row end">
        <button type="button" className="ghost small" onClick={copy}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? '복사됨' : '오류 복사'}
        </button>
      </div>
    </details>
  )
}

function Fallback({
  overlay,
  onClose,
  message,
  detail,
  chunkError,
  retry,
}: {
  overlay?: boolean
  onClose?: () => void
  message: string
  detail: string
  chunkError: boolean
  retry: () => void
}) {
  const app = useApp()
  const close = () => {
    if (onClose) onClose()
    else app.show(undefined)
  }
  const details = chunkError
    ? '새 버전이 반영되었거나 연결이 잠시 끊어져 화면 파일을 불러오지 못했습니다. 저장 중인 변경을 확인한 뒤 페이지를 새로고침하세요. 실행 요청은 다시 보내지 않습니다.'
    : '연결 상태를 확인해 주세요. 저장 중인 변경은 새로고침 전에 확인하세요. 실행 요청은 다시 보내지 않습니다.'
  const reload = (
    <button type="button" className="secondary small" onClick={() => window.location.reload()}>
      <RefreshCw size={15} />
      페이지 새로고침
    </button>
  )
  if (overlay)
    return (
      <Modal title="이 창을 불러오지 못했습니다" description={details} close={close}>
        <div className="form-stack">
          <ErrorDetail message={message} detail={detail} />
          <div className="row">
            {reload}
            <button type="button" className="primary small" onClick={close}>
              작업 계속하기
            </button>
          </div>
        </div>
      </Modal>
    )
  return (
    <section
      className="m-auto w-[min(540px,92%)] animate-[idk-slide-up_180ms_ease-out] p-6 text-center leading-relaxed"
      role="alert"
    >
      <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-lg bg-accent-soft text-accent">
        <PanelsTopLeft size={24} />
      </div>
      <h2 className="mb-2.5 text-[22px] font-bold tracking-tight text-ink">화면을 불러오지 못했습니다</h2>
      <p className="mx-auto mb-5 max-w-[360px] text-sm text-muted [word-break:keep-all]">{details}</p>
      <div className="row-center flex-wrap">
        <button type="button" className="primary small" onClick={retry}>
          화면 다시 열기
        </button>
        {reload}
        {app.project && !app.project.id.startsWith('guest/') && (
          <button type="button" className="secondary small" onClick={() => app.show('checkpoints')}>
            저장 지점
          </button>
        )}
      </div>
      <ErrorDetail message={message} detail={detail} />
    </section>
  )
}
