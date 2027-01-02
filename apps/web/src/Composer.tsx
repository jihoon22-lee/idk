import { lazy, Suspense, useCallback, useState, useRef, useEffect } from 'react'
import {
  ArrowUp,
  ChevronDown,
  Plus,
  Link2,
  X,
  Paperclip,
  FolderGit2,
  Layers,
  SlidersHorizontal,
  Compass,
  Lightbulb,
  FileText,
  LayoutTemplate,
  PenLine,
  Search,
  Scale,
  ChartNoAxesCombined,
  CodeXml,
  Image as ImageIcon,
  Network,
  Presentation,
  LoaderCircle,
  MessageCircle,
} from 'lucide-react'
import {
  formats,
  type Action,
  type Proposal,
  type Attachment,
  type Format,
  type Settings,
} from '@idk/contracts/lite'
import { activeRound, forgets, suggestFormat } from '@idk/engine/lite'
import { useApp } from './state.tsx'
import { clean, classNames, Modal, Menu, routeName, selectDefault } from './common.tsx'
import Recovery from './Recovery.tsx'
import * as api from './api.ts'
const Plan = lazy(() => import('./Plan.tsx'))

export type Request = {
  action: Action
  text?: string
  format?: Format
  parentIds?: string[]
  proposal?: Proposal
}
type PendingUpload = {
  tempId: string
  name: string
  previewUrl?: string
}
export const formatIcon: Record<Format, typeof Lightbulb> = {
  idea: Lightbulb,
  plan: FileText,
  prototype: LayoutTemplate,
  document: PenLine,
  research: Search,
  decision: Scale,
  data: ChartNoAxesCombined,
  code: CodeXml,
  image: ImageIcon,
  diagram: Network,
  slide: Presentation,
  app: LayoutTemplate,
}
const supported =
  'image/png,image/jpeg,image/webp,image/gif,.txt,.md,.json,.csv,.tsv,.xlsx,.ods,.pptx,.pdf,.docx,.log,.xml,.ts,.tsx,.js,.jsx,.go,.py,.java,.c,.cpp,.rs,.css,.html,.sql,.yaml'

// Keep unsubmitted input in the originating exploration. A late attachment upload
// closes over its original key even after navigating to another round.
function useRoundField<T>(key: string, initial: T) {
  const [values, store] = useState(() => new Map<string, T>())
  const initialRef = useRef(initial)
  initialRef.current = initial
  const get = (map: Map<string, T>) => (map.has(key) ? map.get(key)! : initial)
  const set = useCallback(
    (change: T | ((previous: T) => T)) => {
      store((old) => {
        const cur = old.has(key) ? old.get(key)! : initialRef.current
        const next = typeof change === 'function' ? (change as (v: T) => T)(cur) : change
        const map = new Map(old)
        if (next === initialRef.current || (Array.isArray(next) && !next.length)) map.delete(key)
        else map.set(key, next)
        return map
      })
    },
    [key],
  )
  return [get(values), set] as const
}

export default function Composer({
  nested = false,
  request,
  onStarted,
  onDiscuss,
  openSource,
  dialogue = false,
  focus,
}: {
  nested?: boolean
  dialogue?: boolean
  focus?: string
  request?: Request
  onStarted?: () => void
  onDiscuss?: () => void
  openSource?: () => void
}) {
  const app = useApp()
  const state = nested ? app.project?.state : undefined
  const current = state && activeRound(state)
  const scope = current?.id ?? ''
  const [text, change] = useRoundField(scope, '')
  const value = nested ? text : app.draft
  function set(v: string) {
    if (nested) change(v)
    else app.setDraft(v)
  }
  const [kind, setKind] = useRoundField<Format | undefined>(scope, undefined)
  const KindIcon = kind ? formatIcon[kind] : Compass
  const [files, setFiles] = useRoundField<Attachment[]>(scope, [])
  const [pendingUploads, setPendingUploads] = useRoundField<PendingUpload[]>(scope, [])
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const thumbUrlsRef = useRef(new Set<string>())
  const [urls, setUrls] = useRoundField<string[]>(scope, [])
  const [urlForm, editUrl] = useState(false)
  const [url, setUrl] = useRoundField(scope, '')
  const [uploading, spin] = useRoundField(scope, false)
  const [settings, custom] = useRoundField<Pick<Settings, 'strategy' | 'count'> | undefined>(scope, undefined)
  const prefs = selectDefault({ ...(state?.settings ?? app.settings), ...settings }, app.options)
  const [plan, showPlan] = useState<Request>()
  const input = useRef<HTMLInputElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const [drop, dropping] = useState(false)

  useEffect(() => {
    const urlsSet = thumbUrlsRef.current
    return () => {
      for (const u of urlsSet) URL.revokeObjectURL(u)
      urlsSet.clear()
    }
  }, [])

  useEffect(() => {
    void value
    const el = area.current
    if (!el) return
    const minHeight = nested ? 78 : 92
    const maxHeight = 240
    el.style.height = 'auto'
    const next = Math.min(maxHeight, Math.max(minHeight, el.scrollHeight))
    el.style.height = next + 'px'
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [value, nested])

  function revokeThumb(id: string) {
    setThumbs((prev) => {
      const url = prev[id]
      if (!url) return prev
      URL.revokeObjectURL(url)
      thumbUrlsRef.current.delete(url)
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  useEffect(() => {
    if (request) {
      showPlan(request)
    }
  }, [request])
  const lastPulseRef = useRef(app.homePulse)
  useEffect(() => {
    if (!nested && app.homePulse && app.homePulse !== lastPulseRef.current) {
      lastPulseRef.current = app.homePulse
      area.current?.focus()
      setKind(undefined)
      for (const u of thumbUrlsRef.current) URL.revokeObjectURL(u)
      thumbUrlsRef.current.clear()
      setThumbs({})
      setFiles([])
      setPendingUploads([])
      setUrls([])
      custom(undefined)
      showPlan(undefined)
    }
  }, [nested, app.homePulse, setKind, setFiles, setPendingUploads, setUrls, custom])
  const suggested = kind ?? (nested && current ? current.format : suggestFormat(value))
  function addFiles(items: File[]) {
    if (!items.length) return
    if (!app.signed) {
      app.show('login')
      return
    }
    if (
      files.length + pendingUploads.length + items.length > 10 ||
      files.reduce((sum, f) => sum + f.size, 0) + items.reduce((sum, f) => sum + f.size, 0) >
        12 * 1024 * 1024 ||
      items.some((f) => f.size > 6 * 1024 * 1024)
    ) {
      app.notify('첨부는 최대 10개, 각 6MB, 합계 12MB입니다.')
      return
    }
    app.safe(async () => {
      spin(true)
      try {
        for (const f of items) {
          const tempId = crypto.randomUUID()
          const previewUrl = f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined
          if (previewUrl) thumbUrlsRef.current.add(previewUrl)
          setPendingUploads((old) => [...old, { tempId, name: f.name, previewUrl }])
          try {
            const u = await api.upload(f)
            if (previewUrl) {
              setThumbs((prev) => ({ ...prev, [u.id]: previewUrl }))
            }
            setFiles((old) => [...old, u])
          } catch (err) {
            if (previewUrl) {
              URL.revokeObjectURL(previewUrl)
              thumbUrlsRef.current.delete(previewUrl)
            }
            throw err
          } finally {
            setPendingUploads((old) => old.filter((p) => p.tempId !== tempId))
          }
        }
      } finally {
        spin(false)
      }
    })
  }
  function submit() {
    if (uploading) return
    if (!value.trim() && !files.length && !urls.length) {
      area.current?.focus()
      return
    }
    const action = nested && current ? (dialogue ? 'discuss' : 'refine') : 'new'
    showPlan({
      action,
      parentIds: !state?.selection.length && focus ? [focus] : undefined,
      format: dialogue ? 'document' : suggested,
      text: value.trim() || '첨부한 자료를 분석하고 새로운 방향을 제안해 줘.',
    })
  }
  function submitDiscuss() {
    if (uploading || !nested || !current) return
    if (!value.trim()) {
      area.current?.focus()
      return
    }
    showPlan({
      action: 'discuss',
      parentIds: !state?.selection.length && focus ? [focus] : undefined,
      format: 'document',
      text: value.trim(),
    })
  }
  const formatsMenu = Object.entries(formats).map(([k, label]) => {
    const Icon = formatIcon[k as Format]
    return { label, icon: <Icon size={15} />, selected: k === kind, run: () => setKind(k as Format) }
  })
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: dropzone container handles file drag-and-drop around the interactive composer */}
      <div
        className={classNames('composer', nested && 'mini', drop && 'dropping')}
        onDragOver={(e) => {
          e.preventDefault()
          dropping(true)
        }}
        onDragLeave={() => dropping(false)}
        onDrop={(e) => {
          e.preventDefault()
          dropping(false)
          addFiles(Array.from(e.dataTransfer.files))
        }}
      >
        {(files.length > 0 || pendingUploads.length > 0 || urls.length > 0 || uploading) && (
          <div className="attachment-strip">
            {files.map((f) => {
              const thumb = thumbs[f.id]
              return (
                <span
                  key={f.id}
                  className="inline-flex max-w-full items-center gap-1 rounded-[7px] bg-accent-soft py-0.5 pr-1 pl-2 text-xs font-medium text-link"
                >
                  {thumb ? (
                    <img
                      src={thumb}
                      alt=""
                      className="h-5 w-5 shrink-0 rounded-[4px] border border-edge object-cover"
                    />
                  ) : (
                    <Paperclip size={13} className="shrink-0" />
                  )}
                  <span className="truncate">{clean(f.name, 23)}</span>
                  <button
                    type="button"
                    className="inline-grid h-6 w-6 min-h-6 min-w-6 shrink-0 place-items-center rounded-xs bg-transparent p-0 text-link hover:bg-accent/15"
                    aria-label={`${f.name} 첨부 제거`}
                    title="첨부 제거"
                    onClick={() => {
                      revokeThumb(f.id)
                      setFiles((old) => old.filter((v) => v.id !== f.id))
                    }}
                  >
                    <X size={13} />
                  </button>
                </span>
              )
            })}
            {pendingUploads.map((p) => (
              <span
                key={p.tempId}
                className="inline-flex items-center gap-1.5 rounded-[7px] bg-soft px-2 py-1 text-xs font-medium text-muted border border-line"
              >
                {p.previewUrl ? (
                  <img
                    src={p.previewUrl}
                    alt=""
                    className="h-5 w-5 shrink-0 rounded-[4px] border border-edge object-cover opacity-75"
                  />
                ) : null}
                <LoaderCircle size={13} className="spin text-accent" />
                {clean(p.name, 20)}
              </span>
            ))}
            {urls.map((u) => (
              <span
                key={u}
                className="inline-flex max-w-full items-center gap-1 rounded-[7px] bg-accent-soft py-0.5 pr-1 pl-2 text-xs font-medium text-link"
              >
                <Link2 size={13} className="shrink-0" />
                <span className="truncate">{new URL(u).hostname}</span>
                <button
                  type="button"
                  className="inline-grid h-6 w-6 min-h-6 min-w-6 shrink-0 place-items-center rounded-xs bg-transparent p-0 text-link hover:bg-accent/15"
                  aria-label={`${new URL(u).hostname} URL 제거`}
                  title="URL 제거"
                  onClick={() => setUrls((old) => old.filter((v) => v !== u))}
                >
                  <X size={13} />
                </button>
              </span>
            ))}
            {uploading && !pendingUploads.length && <LoaderCircle size={17} className="spin text-accent" />}
          </div>
        )}
        <textarea
          ref={area}
          rows={nested ? 3 : 2}
          aria-label={nested ? '의견과 다음 요청' : '새 탐색 요청'}
          placeholder={
            drop
              ? '여기에 놓으세요'
              : dialogue
                ? '결과에 관해 AI에게 질문하세요'
                : nested
                  ? '마음에 드는 부분이나 바꿀 점을 적어주세요'
                  : '막연한 아이디어나 고민을 자유롭게 적어보세요…'
          }
          maxLength={32000}
          value={value}
          onChange={(e) => set(e.target.value)}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault()
              addFiles(Array.from(e.clipboardData.files))
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              if (e.altKey && nested && current && !dialogue) {
                e.preventDefault()
                submitDiscuss()
                return
              }
              if (!e.altKey && !e.ctrlKey && !e.metaKey) {
                e.preventDefault()
                submit()
              }
            }
          }}
        />
        <div className="compose-foot">
          <input
            type="file"
            hidden
            multiple
            accept={supported}
            aria-label="파일 선택"
            ref={input}
            onChange={(e) => {
              addFiles(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />
          <Menu
            trigger={
              <button className="add-attach" aria-label="자료 추가" type="button">
                <Plus size={19} />
              </button>
            }
            options={[
              {
                label: '파일 또는 이미지',
                icon: <Paperclip />,
                run: () => (app.signed ? input.current?.click() : app.show('login')),
              },
              { label: '참고 URL', icon: <Link2 />, run: () => editUrl(true) },
              {
                label: '기존 프로젝트 연결',
                icon: <FolderGit2 />,
                run: () => (openSource ? openSource() : app.signed ? app.show('project') : app.show('login')),
              },
            ]}
          />
          {dialogue ? (
            <small className="dialogue-label">AI에게 질문</small>
          ) : (
            <>
              <Menu
                trigger={
                  <button className="tool-btn" type="button">
                    <KindIcon />
                    {kind ? formats[kind] : nested && current ? formats[current.format] : '자동 탐색'}
                    <ChevronDown size={13} />
                  </button>
                }
                label="결과물 형식"
                options={[
                  { label: '자동 탐색', icon: <Compass />, selected: !kind, run: () => setKind(undefined) },
                  ...formatsMenu,
                ]}
              />
              <Menu
                trigger={
                  <button
                    className="tool-btn count-btn"
                    type="button"
                    aria-label={'후보 ' + (prefs.strategy === 'single' ? 1 : prefs.count) + '개'}
                  >
                    <Layers />
                    {nested ? '' : '후보 '}
                    {prefs.strategy === 'single' ? 1 : prefs.count}개<ChevronDown size={13} />
                  </button>
                }
                label="동시에 탐색할 후보"
                options={[1, 2, 3, 4, 5, 6].map((n) => ({
                  label: n + '개',
                  selected: n === (prefs.strategy === 'single' ? 1 : prefs.count),
                  run: () =>
                    custom({
                      count: n,
                      strategy: n === 1 ? 'single' : prefs.strategy === 'single' ? 'varied' : prefs.strategy,
                    }),
                }))}
              />
            </>
          )}
          <span className="grow" />
          {!nested && app.signed && (
            <button type="button" className="model-tag" onClick={() => app.show('settings')}>
              <SlidersHorizontal size={14} />
              {clean(routeName(prefs.route, app.options), 26)}
            </button>
          )}
          {nested && current && !dialogue && (
            <button
              type="button"
              className="tool-btn shrink-0 px-2 text-xs text-muted hover:text-link"
              aria-label="대화 질문하기"
              title="결과에 대해 바로 질문하기 (Alt+Enter)"
              disabled={uploading || !value.trim()}
              onClick={submitDiscuss}
            >
              <MessageCircle size={14} />
              <span className="max-[340px]:hidden">대화</span>
            </button>
          )}
          <button
            className="go"
            type="button"
            aria-label="탐색 계획 열기"
            title="탐색 계획 열기 (Enter · 줄바꿈 Shift+Enter)"
            disabled={uploading}
            onClick={submit}
          >
            <ArrowUp size={21} />
          </button>
        </div>
      </div>
      {urlForm && (
        <Modal
          title="참고할 웹페이지"
          close={() => editUrl(false)}
          description="접근 가능한 공개 HTTPS 페이지를 최대 6개까지 참조할 수 있습니다."
        >
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault()
              try {
                const u = new URL(url)
                if (u.protocol !== 'https:' || u.username || u.password || urls.length >= 6) throw new Error()
                setUrls((prev) => [...new Set([...prev, u.href])])
                setUrl('')
                editUrl(false)
              } catch {
                app.notify('공개 HTTPS URL과 개수를 확인해 주세요.')
              }
            }}
          >
            <input
              className="input"
              type="url"
              required
              maxLength={2048}
              placeholder="https://"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <button type="submit" className="primary">
              URL 추가
            </button>
          </form>
        </Modal>
      )}
      {plan && (
        <Recovery overlay onClose={() => showPlan(undefined)}>
          <Suspense fallback={<span role="status">탐색 계획을 여는 중…</span>}>
            <Plan
              request={plan}
              state={state}
              settings={prefs}
              files={forgets(plan.action) ? [] : files}
              urls={forgets(plan.action) ? [] : urls}
              close={() => showPlan(undefined)}
              onStarted={() => {
                if (!nested || plan !== request) {
                  for (const f of files) revokeThumb(f.id)
                  set('')
                  setKind(undefined)
                  setFiles([])
                  setPendingUploads([])
                  setUrls([])
                  custom(undefined)
                }
                showPlan(undefined)
                if (plan.action === 'discuss') onDiscuss?.()
                else onStarted?.()
              }}
            />
          </Suspense>
        </Recovery>
      )}
    </>
  )
}
