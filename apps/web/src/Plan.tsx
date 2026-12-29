import { useState, useRef, useEffect, useMemo } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  ChevronDown,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Pencil,
  Trash2,
} from 'lucide-react'
import {
  actions,
  formats,
  strategies,
  supportsImageModel,
  type Attachment,
  type ExplorationPreset,
  type Format,
  type Settings,
  type Workspace,
} from '@idk/contracts'
import { activeRound, createRound, directions, empty, forgets } from '@idk/engine'
import { createPreset, deletePreset, listPresets } from './api.ts'
import { useApp } from './state.tsx'
import { clean, connectionFor, failText, Modal, routeName, Switch } from './common.tsx'
import { ModelForm, RouteSelect } from './ModelForm.tsx'
import type { Request } from './Composer.tsx'

const emptyAngles: string[] = []

const pricingSourceLabels = {
  env: '직접 단가',
  catalog: '카탈로그 단가',
  builtin: '기본 기준표',
} as const

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

export default function Plan({
  request,
  state,
  settings,
  files,
  urls,
  close,
  onStarted,
}: {
  request: Request
  state?: Workspace
  settings: Settings
  files: Attachment[]
  urls: string[]
  close: () => void
  onStarted: () => void
}) {
  const app = useApp()
  const prev = state && activeRound(state)
  const [proposing, recommend] = useState(false)
  const [angles, replace] = useState<string[]>(request.proposal?.angles ?? [])
  const [editAngles, edit] = useState(!!request.proposal)
  const [reuse, allowReuse] = useState(false)
  const action = proposing ? 'propose' : request.action
  const fresh = forgets(action)
  const [text, set] = useState(request.text ?? '')
  const [preferredFormat, fmt] = useState<Format>(request.format ?? prev?.format ?? 'idea')
  const [personal, custom] = useState<Settings>(() =>
    request.proposal
      ? { ...settings, strategy: request.proposal.strategy, count: request.proposal.angles.length }
      : ['implement', 'repair', 'mix', 'branch', 'discuss'].includes(action)
        ? { ...settings, strategy: 'single', count: 1, blind: false }
        : settings,
  )
  const format = proposing ? 'idea' : preferredFormat
  const prefs = useMemo(
    () => (proposing ? { ...personal, strategy: 'single' as const, count: 1, blind: false } : personal),
    [proposing, personal],
  )
  const same = prev && !fresh && (prev.uploads?.length ?? 0) + (prev.urls?.length ?? 0) > 0 ? prev : undefined
  const uploads = useMemo(
    () =>
      Array.from(new Map([...(reuse && same ? same.uploads : []), ...files].map((f) => [f.id, f])).values()),
    [reuse, same, files],
  )
  const addresses = useMemo(
    () => Array.from(new Set([...(reuse && same ? same.urls : []), ...urls])),
    [reuse, same, urls],
  )
  const [advanced, expand] = useState(false)
  const [pending, wait] = useState(false)
  const [presets, setPresets] = useState<ExplorationPreset[]>([])
  const [savingPreset, setSavingPreset] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [presetBusy, setPresetBusy] = useState(false)
  const [presetError, setPresetError] = useState('')
  const source = !fresh && state?.sourceContext?.paths?.length ? state.sourceContext : undefined
  const [includeSource, consent] = useState(false)
  const [useSearch, setSearch] = useState(false)
  const [keep, keepSet] = useState<string[]>(action === 'keep' ? (state?.pins.map((p) => p.id) ?? []) : [])
  const nextAlt = fresh ? 0 : (prev?.nextAlternative ?? 0)
  const ds = useMemo(() => directions(prefs, format, action, nextAlt), [prefs, format, action, nextAlt])
  const effectiveRequest = useMemo(() => ({ ...request, action }), [request, action])
  const shown = useRef(false)
  useEffect(() => {
    if (app.overlay) shown.current = true
    if (!app.overlay && shown.current) {
      shown.current = false
      custom((p) => ({
        ...p,
        route: settings.route,
        roles: settings.roles,
        via: settings.via,
        location: settings.location,
      }))
    }
  }, [app.overlay, settings.route, settings.roles, settings.via, settings.location])
  const canRun = ds.every(
    (d) =>
      d.route &&
      connectionFor(app.options, d.route)?.available &&
      connectionFor(app.options, d.route)?.models.includes(d.route.model),
  )
  const isSample = !!state && app.project?.id.startsWith('guest/')
  const freshState = state ?? empty(prefs)
  function update(patch: Partial<Settings>) {
    if (patch.strategy && patch.strategy !== prefs.strategy) replace([])
    custom({ ...personal, ...patch })
  }
  async function start() {
    if (!app.signed) {
      app.show('login')
      return
    }
    if (!canRun) {
      if (prefs.strategy === 'models' && app.options.providers.some((c) => c.available)) {
        app.notify('각 후보에 사용할 모델을 선택하세요.')
        return
      }
      app.show('settings')
      return
    }
    if (includeSource && ds.some((d) => d.route?.via !== prefs.via))
      throw new Error('소스가 있는 위치와 모델 실행기가 다릅니다. 같은 위치의 모델을 선택하세요.')
    if (
      prefs.strategy === 'models' &&
      new Set(ds.map((d) => [d.route?.via, d.route?.provider, d.route?.model].join('/'))).size !== ds.length
    )
      throw new Error('모델 비교에는 서로 다른 모델을 선택하세요.')
    if (
      uploads.some((f) => f.mimeType.startsWith('image/')) &&
      ds.some((d) => !connectionFor(app.options, d.route)?.capabilities.images)
    )
      throw new Error('이미지 입력을 지원하는 모델만 선택해 주세요.')
    if (
      uploads.length > 10 ||
      uploads.reduce((s, f) => s + f.size, 0) > 12 * 1024 * 1024 ||
      addresses.length > 6
    )
      throw new Error('자료를 줄여 주세요. 첨부는 10개, 총 12MB, URL은 6개까지 허용합니다.')
    if (
      (prefs.maxTokens || prefs.budget?.maxCostUsd) &&
      ds.some((d) => !connectionFor(app.options, d.route)?.capabilities.tokenLimit)
    )
      throw new Error('선택한 모델 중 토큰 한도를 지원하지 않는 모델이 있습니다. 모델과 예산을 확인하세요.')
    if (uploads.some((f) => f.mimeType.startsWith('image/')) && (prefs.budget?.maxCostUsd || prefs.maxTokens))
      throw new Error('이미지를 첨부하면 토큰과 비용의 상한을 보장할 수 없습니다.')
    if (prefs.budget?.maxTokens && !prefs.maxTokens) throw new Error('실행당 토큰 상한도 지정하세요.')
    if (!Number.isInteger(prefs.timeoutSec) || prefs.timeoutSec < 5 || prefs.timeoutSec > 1800)
      throw new Error('5~1800초 사이의 정수를 입력하세요.')
    wait(true)
    try {
      const result = createRound(freshState, {
        action,
        text,
        format,
        jobs: app.jobs,
        settings: prefs,
        keepIds: keep,
        preferences: app.preferences,
        parentIds: request.parentIds,
        angles: proposing ? undefined : angles,
        uploads,
        urls: addresses,
        search: useSearch,
        sourceConsent: includeSource,
      })
      let target = app.project?.id
      if (!state || isSample) {
        const title = clean(
          (isSample ? app.project?.title : text.trim().split('\n')[0]) || formats[format],
          55,
        )
        const p = await app.persist(title, result.state)
        target = p.id
      } else await app.update(() => result.state)
      if (!target) return
      await app.launch(result.payloads, target)
      onStarted()
    } finally {
      wait(false)
    }
  }
  const title = action === 'new' ? '탐색 계획' : actions[action]
  const searchReady = ds.every(
    (d) =>
      d.route &&
      (connectionFor(app.options, d.route)?.capabilities.webSearch ||
        (d.route.via === 'server' ? app.options.server.search : app.options.remote?.search)),
  )
  const imageGenSupported = ds.some((d) => {
    const conn = connectionFor(app.options, d.route)
    if (!conn?.capabilities.imageGeneration || !d.route) return false
    return (
      conn.modelCapabilities?.[d.route.model]?.imageGeneration ??
      supportsImageModel(d.route.provider, d.route.model)
    )
  })
  useEffect(() => {
    if (!searchReady && useSearch) setSearch(false)
  }, [searchReady, useSearch])
  useEffect(() => {
    if (!app.signed) {
      setPresets([])
      return
    }
    const ctrl = new AbortController()
    void listPresets(ctrl.signal)
      .then((res) => setPresets(res.presets))
      .catch(() => {})
    return () => ctrl.abort()
  }, [app.signed])

  function applyPreset(preset: ExplorationPreset) {
    const cfg = preset.config
    if (cfg.format) fmt(cfg.format)
    custom((prev) => ({
      ...prev,
      ...(cfg.strategy ? { strategy: cfg.strategy } : {}),
      ...(cfg.count ? { count: cfg.count } : {}),
    }))
    if (cfg.angles?.length) {
      replace(cfg.angles)
      edit(true)
    } else {
      replace([])
    }
    app.notify(`프리셋 “${preset.name}” 구성을 불러왔습니다.`)
  }

  async function handleSavePreset() {
    const trimmed = presetName.trim()
    if (!trimmed || presetBusy || !app.signed) return
    setPresetBusy(true)
    setPresetError('')
    try {
      const cleanedAngles = angles.map((a) => a.trim()).filter(Boolean)
      const created = await createPreset(trimmed, {
        format,
        strategy: prefs.strategy,
        count: ds.length,
        ...(cleanedAngles.length ? { angles: cleanedAngles.slice(0, 6) } : {}),
      })
      setPresets((prev) => [created, ...prev])
      setPresetName('')
      setSavingPreset(false)
      app.notify(`탐색 프리셋 “${created.name}”을 저장했습니다.`)
    } catch (e) {
      setPresetError(failText(e))
    } finally {
      setPresetBusy(false)
    }
  }

  async function handleDeletePreset(id: string) {
    if (presetBusy || !app.signed) return
    setPresetBusy(true)
    setPresetError('')
    try {
      await deletePreset(id)
      setPresets((prev) => prev.filter((p) => p.id !== id))
      app.notify('프리셋을 삭제했습니다.')
    } catch (e) {
      setPresetError(failText(e))
    } finally {
      setPresetBusy(false)
    }
  }
  if (app.overlay) return null
  return (
    <Modal
      title={title}
      wide
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="form-stack">
        {fresh && (
          <div className="notice">
            이전 후보·의견·첨부·선호·연결 소스를 제외합니다. 여기서 직접 고른 요소만 다음 탐색으로 이어집니다.
            {state?.pins.map((p) => (
              <label className="check-row" key={p.id}>
                <input
                  type="checkbox"
                  checked={keep.includes(p.id)}
                  onChange={(e) =>
                    keepSet(e.target.checked ? [...keep, p.id] : keep.filter((id) => id !== p.id))
                  }
                />
                {clean(p.label + ' · ' + p.value, 80)}
              </label>
            ))}
          </div>
        )}
        {prev && !fresh && <p className="sub">목표 · {clean(prev.goal, 130)}</p>}
        <textarea
          rows={3}
          className="input"
          aria-label="탐색할 내용"
          maxLength={32000}
          placeholder={fresh ? '새로운 목표를 적어주세요.' : '추가로 원하는 조건이 있다면 적어주세요.'}
          value={text}
          onChange={(e) => set(e.target.value)}
        />
        {request.action === 'new' && (
          <Switch
            label="AI에게 방향만 먼저 제안받기"
            detail="한 번만 호출합니다. 제안을 검토한 뒤 별도로 후보를 만들 수 있습니다."
            checked={proposing}
            onChange={recommend}
          />
        )}
        {proposing ? (
          <div className="notice">
            <span className="inline">
              <Sparkles size={16} className="text-accent" />
              {routeName(ds[0].route, app.options)} · 요청 분석과 방향 추천 1회
            </span>
          </div>
        ) : action === 'discuss' ? (
          <p className="notice">
            현재 후보는 그대로 유지됩니다. 선택한 결과와 이번 탐색의 최근 대화 최대 4건을 함께 보냅니다.
          </p>
        ) : (
          <>
            {app.signed && (
              <div className="rounded-md border border-line bg-soft px-3 py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                    <Bookmark size={13} className="text-accent" />
                    탐색 프리셋
                    <span className="font-normal text-muted">(선택 시에만 적용)</span>
                  </span>
                  <button
                    type="button"
                    className="ghost small min-h-7 px-2 text-xs text-link"
                    disabled={presetBusy || presets.length >= 32}
                    onClick={() => {
                      setSavingPreset((v) => !v)
                      setPresetError('')
                    }}
                  >
                    <Plus size={13} />
                    현재 구성 저장
                  </button>
                </div>
                {savingPreset && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      className="input flex-1 min-w-[160px] !min-h-8 !py-1 text-xs"
                      maxLength={80}
                      placeholder="예: 경쟁 서비스 비교 3안"
                      aria-label="새 프리셋 이름"
                      value={presetName}
                      disabled={presetBusy}
                      onChange={(e) => setPresetName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          void handleSavePreset()
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="primary small min-h-8 text-xs"
                      disabled={presetBusy || !presetName.trim()}
                      onClick={() => void handleSavePreset()}
                    >
                      저장
                    </button>
                  </div>
                )}
                {presetError && (
                  <p role="alert" className="mt-1.5 mb-0 text-xs font-medium text-error">
                    {presetError}
                  </p>
                )}
                {presets.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {presets.map((preset) => (
                      <span
                        key={preset.id}
                        className="inline-flex items-center gap-1 rounded-full border border-edge bg-panel pl-2.5 pr-1 py-0.5 text-xs text-ink"
                      >
                        <button
                          type="button"
                          className="font-medium hover:text-link transition-colors"
                          disabled={presetBusy}
                          onClick={() => applyPreset(preset)}
                          title={[
                            preset.config.format ? formats[preset.config.format] : '',
                            preset.config.strategy ? strategies[preset.config.strategy] : '',
                            preset.config.count ? `${preset.config.count}개` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        >
                          {preset.name}
                        </button>
                        <button
                          type="button"
                          className="inline-grid h-5 w-5 place-items-center rounded-full text-muted hover:bg-error-bg hover:text-error"
                          aria-label={`${preset.name} 프리셋 삭제`}
                          disabled={presetBusy}
                          onClick={() => void handleDeletePreset(preset.id)}
                        >
                          <Trash2 size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="form-row">
              <label className="field">
                결과물
                <select
                  value={format}
                  onChange={(e) => {
                    fmt(e.target.value as Format)
                    replace([])
                  }}
                >
                  {Object.entries(formats).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                방식
                <select
                  value={prefs.strategy}
                  onChange={(e) => {
                    const strategy = e.target.value as Settings['strategy']
                    update({
                      strategy,
                      count:
                        strategy === 'single'
                          ? 1
                          : strategy === 'team'
                            ? 4
                            : strategy === 'models'
                              ? 2
                              : Math.max(2, prefs.count),
                    })
                  }}
                >
                  {Object.entries(strategies).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                후보 수
                <select
                  value={ds.length}
                  onChange={(e) => {
                    const count = Number(e.target.value)
                    update({
                      count,
                      strategy:
                        count === 1 ? 'single' : prefs.strategy === 'single' ? 'varied' : prefs.strategy,
                    })
                  }}
                >
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n}>
                      {n}개
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row -mb-2.5">
              <small className="text-[13px] font-semibold text-body">후보별로 살펴볼 방향</small>
              <button
                type="button"
                className="ghost small min-h-8 text-xs aria-pressed:text-link"
                aria-pressed={editAngles}
                onClick={() => edit(!editAngles)}
              >
                <Pencil size={13} />
                {editAngles ? '수정 마침' : '직접 수정'}
              </button>
            </div>
            <div className="divide-y divide-line rounded-md border border-line bg-panel px-3.5">
              {ds.map(({ route, angle }, i) => (
                <div key={i} className="direction flex min-w-0 items-center gap-3 py-3 text-sm">
                  <b className="grid h-7 w-7 shrink-0 place-items-center rounded-sm bg-accent-soft text-[13px] font-bold text-link">
                    {String.fromCharCode(65 + i)}
                  </b>
                  <div className="min-w-0 flex-1 font-medium text-ink">
                    {editAngles ? (
                      <textarea
                        className="input mb-1 resize-y px-2.5 py-2 text-base leading-normal sm:text-[13px]"
                        rows={2}
                        maxLength={1000}
                        aria-label={String.fromCharCode(65 + i) + ' 탐색 방향'}
                        placeholder={angle}
                        value={angles[i] ?? angle}
                        onChange={(e) => {
                          const copy = [...angles]
                          copy[i] = e.target.value
                          replace(copy)
                        }}
                      />
                    ) : (
                      angles[i]?.trim() || angle
                    )}
                    {prefs.strategy === 'models' ? (
                      <div className="mt-1.5">
                        <RouteSelect
                          title={'후보 ' + (i + 1) + ' 모델'}
                          value={route}
                          onChange={(r) => {
                            if (i === 0) update({ route: r })
                            else if (r) {
                              const list = [...prefs.alternatives]
                              list[i - 1] = r
                              update({ alternatives: list })
                            }
                          }}
                        />
                      </div>
                    ) : (
                      app.signed && (
                        <small className="block text-xs font-normal leading-relaxed text-muted">
                          {routeName(route, app.options)}{' '}
                          {route && '· ' + (route.via === 'server' ? '서버' : '개인 실행기')}
                        </small>
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
        {action === 'discuss' && <p className="sub">{routeName(ds[0].route, app.options)}</p>}
        {app.signed && (
          <>
            {same && (
              <Switch
                label="이 탐색의 첨부와 URL을 다시 사용"
                detail={[...same.uploads.map((f) => f.name), ...same.urls].join(' · ')}
                checked={reuse}
                onChange={allowReuse}
              />
            )}
            {source && (
              <Switch
                label={'선택한 소스 ' + source.paths.length + '개를 모델에 전송'}
                detail={source.paths.slice(0, 6).join(' · ')}
                checked={includeSource}
                onChange={consent}
              />
            )}
            {(format === 'research' || searchReady) && (
              <Switch
                label="웹 검색 자료 추가"
                detail={
                  searchReady
                    ? '목표를 검색 제공자에게 전달합니다. 모델 예산과 별도로 검색 비용이 발생할 수 있습니다.'
                    : '실행기에서 IDK_BRAVE_SEARCH_KEY를 설정하거나 참고 URL을 추가하세요.'
                }
                disabled={!searchReady}
                checked={useSearch}
                onChange={setSearch}
              />
            )}
            {!proposing && (format === 'image' || useSearch) && (
              <div
                role="note"
                className="flex items-start gap-2 rounded-md border border-caution/30 bg-caution-bg px-3.5 py-2.5 text-[13px] leading-relaxed text-caution"
              >
                <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1 space-y-1">
                  <strong className="block font-semibold">
                    {format === 'image' && useSearch
                      ? '이미지 생성 및 웹 검색 요청 안내'
                      : format === 'image'
                        ? '이미지 생성 요청 안내'
                        : '웹 검색 요청 안내'}
                  </strong>
                  <p className="m-0 text-xs leading-relaxed">
                    {format === 'image' && useSearch
                      ? '이미지 생성과 웹 검색 요청이 선택한 공급자 계정으로 전송되며, 일반 텍스트 토큰 외에 별도 공급자 요금이 발생할 수 있습니다.'
                      : format === 'image'
                        ? imageGenSupported
                          ? '이미지 생성 요청이 선택한 공급자 계정으로 전송되며, 이미지 생성 단가에 따라 공급자 요금이 발생할 수 있습니다.'
                          : '선택한 모델은 직접 이미지 생성을 지원하지 않아 이미지 시안과 프롬프트 문서로 생성됩니다. 이미지 생성이 가능한 모델(OpenAI·Gemini·OpenRouter)을 고르면 실제 이미지가 생성됩니다.'
                        : '웹 검색 요청이 선택한 공급자 또는 검색 서비스로 전송되며, 별도의 검색 비용이 발생할 수 있습니다.'}
                  </p>
                </div>
              </div>
            )}
            <button type="button" className="ghost justify-start" onClick={() => expand(!advanced)}>
              <SlidersHorizontal size={15} />
              모델 및 예산 설정{' '}
              <ChevronDown
                size={14}
                className={advanced ? 'rotate-180 transition-transform' : 'transition-transform'}
              />
            </button>
            {advanced && <ModelForm settings={prefs} change={custom} />}
            <Estimate
              directions={ds}
              text={text}
              state={state}
              request={effectiveRequest}
              format={format}
              prefs={prefs}
              files={uploads}
              urls={addresses}
              angles={proposing ? emptyAngles : angles}
              keep={keep}
              includeSource={includeSource}
              useSearch={useSearch}
            />
          </>
        )}
        {action === 'mix' && (
          <p className="sub">
            여러 후보의 고정한 부분을 우선 적용합니다. 함께 이을 요소가 충돌하면 결과의 설명을 검토하세요.
          </p>
        )}
        {!app.signed && (
          <p className="notice">방향을 먼저 살펴보세요. 실제 생성은 로그인 후 내 AI 계정으로 진행됩니다.</p>
        )}
        {app.signed && !canRun && (
          <p className="notice">
            선택한 AI가 연결되지 않았습니다. 개인 실행기 또는 내 API 계정을 연결하세요.
          </p>
        )}
        <div className="row end">
          <button type="button" className="ghost" disabled={pending} onClick={close}>
            닫기
          </button>
          <button
            type="button"
            className="primary"
            disabled={pending || (!text.trim() && ((fresh && !keep.length) || action === 'new' || proposing))}
            onClick={() => app.safe(start)}
          >
            {pending
              ? '준비 중…'
              : !app.signed
                ? '로그인하고 계속'
                : !canRun
                  ? '모델 연결하기'
                  : proposing
                    ? '탐색 방향 추천받기'
                    : isSample
                      ? '내 공간에 저장하고 탐색'
                      : action === 'discuss'
                        ? '질문 보내기'
                        : ds.length + '개 후보 생성'}
            <ArrowRight size={16} />
          </button>
        </div>
      </div>
    </Modal>
  )
}

function Estimate({
  directions: ds,
  text,
  state,
  request,
  format,
  prefs,
  files,
  urls,
  angles,
  keep,
  includeSource,
  useSearch,
}: {
  angles: string[]
  keep: string[]
  includeSource: boolean
  useSearch: boolean
  directions: ReturnType<typeof directions>
  text: string
  state?: Workspace
  request: Request
  format: Format
  prefs: Settings
  files: Attachment[]
  urls: string[]
}) {
  const app = useApp()
  const debouncedText = useDebouncedValue(text, 150)
  const debouncedAngles = useDebouncedValue(angles, 150)
  const { scope, warning, tin, tout, cost, pricingSources } = useMemo(() => {
    let inputChars = debouncedText.length
    const scopeItems: string[] = []
    let warn = ''
    try {
      const plan = createRound(state ?? empty(prefs), {
        action: request.action,
        text: debouncedText,
        format,
        jobs: app.jobs,
        settings: prefs,
        parentIds: request.parentIds,
        angles: debouncedAngles,
        keepIds: keep,
        preferences: app.preferences,
        sourceConsent: includeSource,
        search: useSearch,
        uploads: files,
        urls,
      })
      const one = plan.payloads[0]
      scopeItems.push(
        ...one.parents.map(
          (p) => p.title + (Object.keys(p.files).length ? ' · ' + Object.keys(p.files).join(', ') : ''),
        ),
      )
      scopeItems.push(...one.pins.map((p) => p.label + ' · ' + clean(p.value, 120)))
      if (one.decisions.length) scopeItems.push('확정된 결정 ' + one.decisions.length + '건')
      if (one.excluded.length) scopeItems.push('제외한 방향 ' + one.excluded.length + '개')
      if (one.context.length) scopeItems.push('개인 선호 ' + one.context.length + '건')
      if (one.conversation?.length) scopeItems.push('이전 대화 ' + one.conversation.length + '건')
      if (one.projectFiles) scopeItems.push('소스 파일 · ' + one.projectFiles.paths.join(', '))
      scopeItems.push(...files.map((f) => f.name), ...urls)
      inputChars = JSON.stringify(plan.payloads[0], (k, v) =>
        typeof v === 'string' && k === 'index.html'
          ? v.replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, '')
          : v,
      ).length
    } catch (e) {
      if (ds.every((d) => !!d.route)) warn = e instanceof Error ? e.message : '입력 확인 필요'
    }
    const tokensIn = Math.ceil((1300 + inputChars) * 0.65)
    const tokensOut = ['code', 'prototype'].includes(format) ? 5000 : 1500
    const prices = ds.map((d) => d.route && connectionFor(app.options, d.route)?.pricing?.[d.route.model])
    const hasAllPrices = prices.length > 0 && prices.every(Boolean)
    const estimatedCost = hasAllPrices
      ? prices.reduce((sum, p) => sum + (p!.input * tokensIn + p!.output * tokensOut) / 1e6, 0)
      : undefined
    const sources = hasAllPrices
      ? Array.from(
          new Set(
            prices
              .map((p) => p?.source)
              .filter((s): s is keyof typeof pricingSourceLabels => !!s && s in pricingSourceLabels),
          ),
        )
      : []
    return {
      scope: scopeItems,
      warning: warn,
      tin: tokensIn,
      tout: tokensOut,
      cost: estimatedCost,
      pricingSources: sources,
    }
  }, [
    state,
    prefs,
    request.action,
    request.parentIds,
    debouncedText,
    format,
    app.jobs,
    debouncedAngles,
    keep,
    app.preferences,
    includeSource,
    useSearch,
    files,
    urls,
    ds,
    app.options,
  ])
  return (
    <div className="notice">
      {!!warning && <p className="error font-medium">{warning}</p>}
      <b className="inline-flex flex-wrap items-center gap-1.5 text-ink">
        <span>
          {ds.length}회 생성 · 약 {((tin + tout) * ds.length).toLocaleString()} 토큰 ·{' '}
          {cost == null ? '비용 미확인' : '예상 $' + cost.toFixed(4)}
        </span>
        {cost != null &&
          pricingSources.map((src) => (
            <span
              key={src}
              className="inline-flex items-center rounded-full bg-inset px-2 py-0.5 text-[11px] font-semibold text-body"
            >
              {pricingSourceLabels[src]}
            </span>
          ))}
      </b>
      <small>
        텍스트 기준 추정치입니다. 첨부·검색·실행기 내부 사용량은 달라질 수 있습니다. 선택한 모델에 요청과 참고
        자료, 이어갈 후보가 전달됩니다.
      </small>
      {!!scope.length && (
        <details className="mt-2 max-h-[148px] overflow-auto">
          <summary className="text-xs font-semibold text-ink">함께 전송할 내용 확인</summary>
          {scope.map((v, i) => (
            <p key={i} className="my-1.5 border-l-2 border-accent-edge pl-2 text-xs leading-normal text-body">
              {v}
            </p>
          ))}
        </details>
      )}
    </div>
  )
}
