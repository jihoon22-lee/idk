import { useEffect, useId, useState, type ComponentProps, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { Check, X, ChevronRight, LoaderCircle } from 'lucide-react'
import type { Artifact, Connection, Job, Options, Route, Settings } from '@idk/contracts/lite'
import { isActive } from '@idk/contracts/lite'
import { uid } from '@idk/engine/lite'

export const noOptions: Options = {
  version: 1,
  providers: [],
  runner: { connected: false, paired: false },
  server: { local: false, cloud: false, search: false },
}
export const clean = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s)
export const classNames = (...args: (string | false | undefined | null)[]) => args.filter(Boolean).join(' ')

export function Brand({ large = false, className = '' }: { large?: boolean; className?: string }) {
  const id = useState(() => uid())[0]
  return (
    <svg
      width={large ? 55 : 27}
      height={large ? 55 : 27}
      viewBox="0 0 56 56"
      className={classNames('idk-mark overflow-visible text-accent', className)}
      role="img"
      aria-label="idk"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2=".85" y2="1">
          <stop stopColor="#b29afa" />
          <stop offset=".57" stopColor="#8964fa" />
          <stop offset="1" stopColor="#5638dc" />
        </linearGradient>
      </defs>
      <g transform="translate(28,28)" fill={large ? 'url(#' + id + ')' : 'currentColor'}>
        {Array.from({ length: 8 }, (_, i) => (
          <rect
            key={i}
            x="-4.8"
            y="-26"
            rx="4.8"
            width="9.6"
            height="26"
            transform={`rotate(${i * 45}) skewX(-14)`}
          />
        ))}
      </g>
    </svg>
  )
}

export function Modal({
  title,
  description,
  children,
  close,
  wide = false,
  footer,
  open = true,
  layer = 'modal',
  contentClassName = '',
  bodyClassName = '',
  descriptionClassName = '',
}: {
  title: string
  description?: string
  children: ReactNode
  close: () => void
  wide?: boolean
  footer?: ReactNode
  open?: boolean
  layer?: 'modal' | 'confirm'
  contentClassName?: string
  bodyClassName?: string
  descriptionClassName?: string
}) {
  const descId = useId()
  const layerCls = layer === 'confirm' && 'modal-layer-confirm'
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && open) close()
      }}
    >
      <Dialog.Portal forceMount>
        {open && <Dialog.Overlay className={classNames('modal-overlay', layerCls)} />}
        <Dialog.Content
          forceMount
          hidden={!open}
          style={open ? undefined : { display: 'none' }}
          className={classNames('modal', wide && 'wide', layerCls, contentClassName)}
          aria-describedby={description ? descId : undefined}
          onEscapeKeyDown={!open ? (e) => e.preventDefault() : undefined}
          onPointerDownOutside={!open ? (e) => e.preventDefault() : undefined}
          onInteractOutside={!open ? (e) => e.preventDefault() : undefined}
        >
          <div className="modal-head">
            <Dialog.Title className="text-lg font-bold tracking-tight text-ink">{title}</Dialog.Title>
            <Dialog.Close aria-label="닫기" className="icon-btn min-h-9 min-w-9">
              <X size={18} />
            </Dialog.Close>
          </div>
          {description && (
            <Dialog.Description id={descId} className={classNames('muted modal-desc', descriptionClassName)}>
              {description}
            </Dialog.Description>
          )}
          <div className={classNames('modal-body', bodyClassName)}>{children}</div>
          {footer}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

type Option = {
  label: string
  run: () => void
  icon?: ReactNode
  selected?: boolean
  disabled?: boolean
  detail?: string
  danger?: boolean
}

export function Menu({
  trigger,
  options,
  align = 'start',
  label,
  children,
}: {
  trigger: ReactNode
  options: Option[]
  align?: 'start' | 'center' | 'end'
  label?: string
  children?: ReactNode
}) {
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="pop" sideOffset={7} collisionPadding={10} align={align}>
          {label && <Dropdown.Label className="overline">{label}</Dropdown.Label>}
          {options.map((o, i) => (
            <Dropdown.Item
              key={i}
              className={classNames('opt', o.danger && 'danger')}
              onSelect={o.run}
              disabled={o.disabled}
            >
              {o.icon}
              <span className="min-w-0 flex-1">
                {o.label}
                {o.detail && <small>{o.detail}</small>}
              </span>
              {o.selected && <Check size={16} className="purple" />}
            </Dropdown.Item>
          ))}
          {children}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  )
}

export function IconButton({
  children,
  label,
  className = '',
  ...rest
}: ComponentProps<'button'> & { label: string }) {
  return (
    <button
      type="button"
      className={classNames('icon-btn', className)}
      aria-label={label}
      title={label}
      {...rest}
    >
      {children}
    </button>
  )
}

export function Switch({
  label,
  detail,
  onChange,
  checked,
  disabled,
}: {
  label: string
  detail?: string
  onChange: (b: boolean) => void
  checked: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className="switch-line min-h-9 rounded-sm py-1 text-ink transition-colors"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span>
        {label}
        {detail && <small>{detail}</small>}
      </span>
      <span className="switch" />
    </button>
  )
}

export function Pill({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <span className={classNames('pill', className)}>{children}</span>
}

export function Busy({ text = '불러오는 중', className = '' }: { text?: string; className?: string }) {
  return (
    <div className={classNames('busy', className)} role="status">
      <LoaderCircle className="spin" size={18} />
      {text}
    </div>
  )
}

export function Empty({
  icon,
  title,
  description,
  children,
}: {
  icon?: ReactNode
  title: string
  description?: string
  children?: ReactNode
}) {
  return (
    <div className="empty animate-[idk-fade_160ms_ease-out]">
      {icon}
      <strong className="font-semibold text-ink">{title}</strong>
      {description && <p>{description}</p>}
      {children}
    </div>
  )
}

export function useNarrow(query = '(max-width: 850px)') {
  const [state, set] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const update = () => set(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return state
}

export const statusNames: Record<Job['status'], string> = {
  queued: '대기 중',
  running: '실행 중',
  cancelled: '취소됨',
  failed: '실패',
  unknown: '확인 불가',
  succeeded: '완료',
}

export function StatusBadge({ run }: { run: Job }) {
  return (
    <Pill className={run.status}>
      {isActive(run) && <LoaderCircle size={11} className="spin" />}
      {run.cancelRequested && isActive(run) ? '취소 확인 중' : statusNames[run.status]}
    </Pill>
  )
}

export function saveFile(name: string, contents: string | Uint8Array, mime: string) {
  const u = URL.createObjectURL(
    new Blob([typeof contents === 'string' ? contents : new Uint8Array(contents)], { type: mime }),
  )
  const a = document.createElement('a')
  a.download = name.replace(/[\\/:*?"<>|]/g, '_')
  a.href = u
  a.click()
  setTimeout(() => URL.revokeObjectURL(u), 15000)
}

export function nav(hash: string) {
  if (window.location.hash !== '#' + hash) window.location.hash = hash
}

export const connectionFor = (o: Options, r?: Route): Connection | undefined =>
  r && o.providers.find((p) => p.id === r.provider && p.via === r.via && p.auth === r.auth)

export const routeName = (route: Route | undefined, opts: Options) => {
  if (!route) return '모델 연결'
  const conn = connectionFor(opts, route)
  return (
    (conn?.name ?? route.provider) +
    (route.auth === 'oauth' ? ' · 내 계정' : route.auth === 'host' ? ' · 호스트 키' : '') +
    (route.model === 'default' ? '' : ' · ' + route.model)
  )
}

export const selectDefault = (s: Settings, o: Options): Settings => {
  const provider = o.providers.find((p) => p.available && p.models.length)
  if (!provider || s.route) return s
  const via = provider.via
  return {
    ...s,
    via,
    route: { via, provider: provider.id, model: provider.models[0], auth: provider.auth },
    location: via === 'server' && !o.server.local ? 'cloud' : s.location,
  }
}

export const failText = (e: unknown) => (e instanceof Error ? e.message : '요청에 실패했습니다.')

export function relative(iso: string) {
  const since = Date.now() - Date.parse(iso)
  if (since < 60000) return '방금 전'
  if (since < 3600000) return Math.floor(since / 60000) + '분 전'
  if (since < 86400000) return Math.floor(since / 3600000) + '시간 전'
  return new Date(iso).toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' })
}

export const blankArtifact = (title = '새 결과'): Artifact => ({
  title,
  markdown: '',
  parts: [],
  files: {},
  summary: '',
  sources: [],
})

export function LinkRow({
  icon,
  label,
  sub,
  onClick,
}: {
  icon: ReactNode
  label: string
  sub?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="flex w-full min-w-0 items-center gap-3 border-b border-line px-2.5 py-3 text-left text-sm text-ink transition-colors hover:rounded-sm hover:bg-surface-hover [&>svg]:text-muted"
      onClick={onClick}
    >
      {icon}
      <span className="min-w-0 flex-1">
        {label}
        {sub && <small className="block text-xs font-normal leading-relaxed text-muted">{sub}</small>}
      </span>
      <ChevronRight size={16} />
    </button>
  )
}

// Editors keep unsaved material in memory. Warn before the page itself disappears.
export function useLeaveWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
}
