import Appearance from './Appearance.tsx'
import Usage from './Usage.tsx'
import { useState, useEffect } from 'react'
import {
  ArrowRight,
  Copy,
  Cpu,
  ExternalLink,
  KeyRound,
  Laptop,
  Plus,
  Trash2,
  RefreshCw,
  FileText,
} from 'lucide-react'
import {
  RELEASE,
  VERSION,
  type Settings,
  type Connection,
  type Attachment,
  type ExtendedCapability,
  type ProbeResult,
} from '@idk/contracts'
import { Brand, Modal, Pill, IconButton, Empty, selectDefault, failText } from './common.tsx'
import { askConfirm, askPrompt } from './ConfirmDialog.tsx'
import { useApp } from './state.tsx'
import * as api from './api.ts'
import { locationLabel, ModelForm } from './ModelForm.tsx'

const extendedCapabilityLabels: [ExtendedCapability, string][] = [
  ['webSearch', '웹 검색'],
  ['imageGeneration', '이미지 생성'],
  ['structuredOutput', '구조화 출력'],
  ['promptCaching', '캐싱'],
]

const pricingSourceBadgeLabels = {
  env: '환경 설정',
  catalog: '동적 카탈로그',
  builtin: '기본 기준표',
} as const

const probeStatusLabel: Record<ProbeResult['status'], { text: string; cls: string }> = {
  handshake: { text: '연결 확인됨', cls: 'succeeded' },
  configured: { text: '키·엔드포인트 설정됨', cls: 'succeeded' },
  unconfigured: { text: '미설정', cls: '' },
  error: { text: '연결 오류', cls: 'failed' },
}

function ListProvider({ p }: { p: Connection }) {
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null)
  const [probeError, setProbeError] = useState('')
  const labels = {
    images: '이미지',
    files: '파일',
    tools: '도구',
    streaming: '스트리밍',
    cancel: '중단',
    resume: '재개',
    cost: '비용',
    usage: '사용량',
    tokenLimit: '토큰 제한',
    reasoning: '추론 강도',
  }
  const extendedPills = p.available ? extendedCapabilityLabels.filter(([key]) => !!p.capabilities[key]) : []
  const pricingSources = p.pricing
    ? (['env', 'catalog', 'builtin'] as const).filter((src) =>
        Object.values(p.pricing!).some((entry) => entry?.source === src),
      )
    : []

  async function runProbe() {
    if (probing) return
    setProbing(true)
    setProbeError('')
    try {
      const res = await api.probeProvider(p.id, p.via)
      setProbeResult(res)
    } catch (err) {
      setProbeError(failText(err))
      setProbeResult(null)
    } finally {
      setProbing(false)
    }
  }

  return (
    <div className="provider flex min-w-0 items-center gap-3 border-b border-line pb-3 text-sm break-words">
      <Cpu size={18} className="text-muted shrink-0" />
      <div className="min-w-0 flex-1">
        <strong className="font-semibold text-ink">{p.name}</strong>{' '}
        <small className="inline text-xs font-normal text-muted">· {locationLabel(p.via)}</small>
        <small className="block text-xs font-normal leading-relaxed text-muted">
          {p.models.join(', ') || '등록된 모델 없음'}
        </small>
        {p.available && (
          <small className="block text-xs font-normal leading-relaxed text-muted">
            {Object.entries(labels)
              .filter(([k]) => p.capabilities[k as keyof typeof labels])
              .map(([, v]) => v)
              .join(' · ')}
          </small>
        )}
        {(extendedPills.length > 0 || pricingSources.length > 0) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {extendedPills.map(([key, label]) => (
              <span
                key={key}
                className="inline-flex items-center rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-link"
              >
                {label}
              </span>
            ))}
            {pricingSources.map((src) => (
              <span
                key={src}
                title="예상 비용 단가 출처"
                className="inline-flex items-center rounded-full bg-inset px-2 py-0.5 text-[11px] font-medium text-body"
              >
                {pricingSourceBadgeLabels[src]}
              </span>
            ))}
          </div>
        )}
        {probeResult && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
            <Pill className={probeStatusLabel[probeResult.status].cls}>
              {probeStatusLabel[probeResult.status].text}
              {probeResult.version ? ` v${probeResult.version}` : ''}
            </Pill>
            {probeResult.detail && <span className="text-muted">{probeResult.detail}</span>}
          </div>
        )}
        {probeError && <p className="mt-1 text-xs font-medium text-error">{probeError}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {p.available && (
          <button
            type="button"
            className="ghost small"
            disabled={probing}
            title="프롬프트 전송 없이 연결 상태만 확인 (무과금)"
            onClick={() => void runProbe()}
          >
            {probing ? '확인 중…' : '연결 테스트'}
          </button>
        )}
        <Pill className={p.available ? 'succeeded' : ''}>{p.available ? '설정됨' : '미연결'}</Pill>
      </div>
    </div>
  )
}

export default function SettingsModal() {
  const app = useApp()
  const isProject = app.page === 'workspace' && !!app.project
  const [tab, setTab] = useState<'연결' | '실행' | '내 선호' | '파일' | '사용량'>(
    app.overlay === 'preferences' ? '내 선호' : app.overlay === 'uploads' ? '파일' : '연결',
  )
  const initialSettings = isProject ? app.project!.state.settings : app.settings
  const [baseline, setBaseline] = useState<Settings>(initialSettings)
  const [local, setLocal] = useState<Settings>(initialSettings)
  const [pair, setPair] = useState<{ token: string; origin: string }>()
  const [pref, setPref] = useState('')
  const [files, setFiles] = useState<Attachment[]>([])
  const [filesCursor, setFilesCursor] = useState<string | undefined>(undefined)
  const [loadingMoreFiles, setLoadingMoreFiles] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const active = app.options.providers.filter((p) => p.available)

  const settingsDirty = JSON.stringify(local) !== JSON.stringify(baseline)
  const prefDirty = !!pref.trim()
  const hasUnsaved = settingsDirty || prefDirty

  function closeNow() {
    app.show(undefined)
  }

  async function requestClose() {
    if (hasUnsaved) {
      const ok = await askConfirm({
        title: '저장하지 않은 설정',
        message: '저장하지 않은 변경 사항이 있습니다. 저장하지 않고 설정을 닫을까요?',
        confirmLabel: '저장하지 않고 닫기',
        danger: true,
      })
      if (!ok) return
    }
    closeNow()
  }

  const runSafe = app.safe
  useEffect(() => {
    if (tab !== '파일') return
    runSafe(async () => {
      const res = await api.uploadsPage()
      setFiles(res.uploads)
      setFilesCursor(res.nextCursor)
    })
  }, [tab, runSafe])
  async function savePrefs(items: string[]) {
    const saved = await api.api<{ items: string[] }>('preferences', 'PUT', { items })
    app.setPreferences(saved.items)
    setPref('')
    if (isProject && app.project!.state.settings.autoPersonalize) await app.update({ context: saved.items })
  }
  async function save() {
    if (local.timeoutSec < 5 || local.timeoutSec > 1800)
      throw new Error('실행당 시간을 5초 이상 1800초 이하로 지정하세요.')
    if (isProject) {
      if (local.source?.kind === 'local' && local.via !== app.project!.state.settings.via)
        throw new Error('소스를 사용할 실행기에서 파일 범위를 다시 확인해 주세요.')
      await app.update({ settings: local, context: local.autoPersonalize ? app.preferences : [] })
    } else app.setSettings({ ...local, source: undefined })
    setBaseline(local)
    closeNow()
  }
  return (
    <Modal title="설정" close={() => void requestClose()} wide>
      <div
        role="group"
        aria-label="설정 섹션"
        className="seg full settings-views max-[580px]:[&>button]:px-1 max-[580px]:[&>button]:text-xs"
      >
        {(['연결', '실행', '내 선호', '파일', '사용량'] as const).map((t) => (
          <button
            type="button"
            key={t}
            aria-pressed={t === tab}
            onClick={() => setTab(t)}
            className={t === tab ? 'active' : ''}
          >
            {t}
            {t === '실행' && settingsDirty && (
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 rounded-full bg-accent"
                title="저장되지 않은 변경"
              />
            )}
          </button>
        ))}
      </div>
      {tab === '사용량' && <Usage />}
      {tab === '연결' && (
        <div className="form-stack">
          <div className="row">
            <strong className="font-semibold text-ink">AI 연결</strong>
            <button
              type="button"
              className="ghost small"
              onClick={() =>
                app.safe(async () => {
                  setWaiting(true)
                  try {
                    const opts = await app.connections(true)
                    const refreshed = selectDefault(local, opts)
                    setLocal(refreshed)
                    if (!settingsDirty) setBaseline(refreshed)
                    app.notify('연결 정보를 새로고침했습니다.')
                  } finally {
                    setWaiting(false)
                  }
                })
              }
            >
              <RefreshCw size={14} className={waiting ? 'spin' : ''} />
              새로고침
            </button>
          </div>
          <p className="sub">
            선택한 모델의 사용료는 내 공급자 계정에 청구됩니다. 설정 상태와 실제 호출 성공 여부는 다를 수
            있습니다.
          </p>
          {active.map((c) => (
            <ListProvider key={c.via + c.id} p={c} />
          ))}
          <div className="setting-card flex min-w-0 items-center gap-3 rounded-[13px] border border-line bg-panel p-3.5 text-sm transition-colors hover:border-edge-strong">
            <KeyRound size={18} className="text-muted" />
            <div className="min-w-0 flex-1">
              <strong className="font-semibold text-ink">OpenRouter</strong>
              <p className="text-xs text-muted">내 계정에서 모델 사용을 승인합니다.</p>
            </div>
            {app.session.openrouter ? (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  app.safe(async () => {
                    await api.api('oauth/openrouter', 'DELETE')
                    await app.connectAccount(await api.session())
                    app.notify('계정 연결을 해제했습니다.')
                  })
                }
              >
                연결 해제
              </button>
            ) : (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  app.safe(async () => {
                    // Keep the workspace and the user's unsubmitted plan intact during consent.
                    const popup = window.open('about:blank', '_blank')
                    if (!popup)
                      throw new Error('OpenRouter 승인을 위해 이 사이트의 새 창 열기를 허용해 주세요.')
                    popup.opener = null
                    try {
                      const { url } = await api.api<{ url: string }>('oauth/openrouter', 'POST')
                      if (new URL(url).origin !== 'https://openrouter.ai')
                        throw new Error('연결 주소를 확인하세요.')
                      popup.location.replace(url)
                      app.notify('새 창에서 승인을 마친 뒤 이 화면으로 돌아오세요.')
                    } catch (e) {
                      popup.close()
                      throw e
                    }
                  })
                }
              >
                연결 <ExternalLink size={13} />
              </button>
            )}
          </div>
          <div className="setting-card flex min-w-0 items-center gap-3 rounded-[13px] border border-line bg-panel p-3.5 text-sm transition-colors hover:border-edge-strong">
            <Laptop size={18} className="text-muted" />
            <div className="min-w-0 flex-1">
              <strong className="font-semibold text-ink">개인 실행기</strong>
              <p className="text-xs text-muted">
                {app.options.runner.connected
                  ? app.options.runner.label +
                    ' · 연결됨' +
                    (app.options.runner.release ? ' · v' + app.options.runner.release : '')
                  : app.options.runner.paired
                    ? '실행기를 기다리고 있습니다.'
                    : '내 PC의 실행기와 개발 도구를 사용합니다.'}
              </p>
            </div>
            {app.options.runner.paired ? (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  app.safe(async () => {
                    await api.api('runner/pair', 'DELETE')
                    setPair(undefined)
                    await app.connections()
                  })
                }
              >
                등록 해제
              </button>
            ) : (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  app.safe(async () => {
                    setPair(await api.api('runner/pair', 'POST'))
                    await app.connections()
                  })
                }
              >
                등록하기
              </button>
            )}
          </div>
          {pair && (
            <div className="notice">
              <strong className="text-ink">지금만 표시되는 개인 실행기 토큰</strong>
              <p>
                실행기 환경에 IDK_SERVER를 {pair.origin}로 설정하고 IDK_RUNNER_TOKEN에 이 값을 지정한 뒤 pnpm
                runner를 실행하세요. 이 값은 다른 사람에게 전달하지 마세요.
              </p>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  app.safe(async () => {
                    await navigator.clipboard.writeText(pair.token)
                    app.notify('토큰을 복사했습니다.')
                  })
                }
              >
                <Copy size={14} />
                토큰 복사
              </button>
            </div>
          )}
          <details className="options-detail">
            <summary>하네스와 직접 API 구성</summary>
            <p>
              개인 실행기 또는 직접 관리하는 서버에서 IDK_HARNESSES에 codex, claude, claude_sdk, opencode, pi,
              omp, acp 중 사용할 도구를 지정하세요. Claude Agent SDK는 별도 설치 경로와 전용 API 키가
              필요합니다.
            </p>
            <p>
              직접 연결은 OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY 또는 IDK_COMPATIBLE_BASE_URL과
              IDK_COMPATIBLE_MODELS를 실행 환경에 지정합니다. 변경 후 해당 실행기를 재시작하세요.
            </p>
            <a
              className="textlink"
              href="https://github.com/jihoon22-lee/idk/blob/main/docs/providers.md"
              target="_blank"
              rel="noreferrer"
            >
              연결 가이드
            </a>
            {import.meta.env.PROD && (
              <span>
                {' '}
                ·{' '}
                <a href="/licenses.txt" target="_blank" rel="noreferrer" className="textlink">
                  오픈소스 고지
                </a>
              </span>
            )}
          </details>
          <div className="row">
            <span className="sub">
              {app.session.user?.email} · {app.session.mode === 'public' ? '개인 계정' : '셀프 호스팅'}
            </span>
            <button
              type="button"
              className="ghost"
              disabled={app.saving > 0}
              onClick={() => app.safe(app.signOut)}
            >
              로그아웃
            </button>
          </div>
        </div>
      )}
      {tab === '실행' && (
        <div className="form-stack">
          <div className="flex items-center justify-between gap-2">
            <p className="sub">
              {isProject
                ? '현재 프로젝트의 설정을 저장합니다.'
                : '이 페이지에서 다음으로 시작할 탐색에 적용됩니다.'}
            </p>
            {settingsDirty && (
              <span className="shrink-0 rounded-full bg-caution-bg px-2.5 py-0.5 text-xs font-semibold text-caution">
                저장되지 않은 변경
              </span>
            )}
          </div>
          <ModelForm settings={local} change={setLocal} />
          <label className="field">
            코드 실행 위치
            <select
              value={local.via + '.' + local.location}
              onChange={(e) => {
                const [via, location] = e.target.value.split('.')
                setLocal({
                  ...local,
                  via: via as Settings['via'],
                  location: location as Settings['location'],
                })
              }}
            >
              <option value="server.local" disabled={!app.options.server.local}>
                내 서버 · 로컬
              </option>
              <option value="server.cloud" disabled={!app.options.server.cloud}>
                서버 · 클라우드
              </option>
              <option value="runner.local" disabled={!app.options.remote?.local}>
                개인 실행기 · 로컬
              </option>
              <option value="runner.cloud" disabled={!app.options.remote?.cloud}>
                개인 실행기 · 클라우드
              </option>
            </select>
          </label>
          <p className="sub">
            사용할 수 없는 위치는 선택할 수 없습니다. 외부 모델에는 요청에 포함한 자료가 전달됩니다.
          </p>
          <button type="button" className="primary" onClick={() => app.safe(save)}>
            설정 저장
          </button>
        </div>
      )}
      {tab === '내 선호' && (
        <div className="form-stack">
          <p className="muted">
            내가 직접 승인한 조건만 저장합니다. 실행 설정에서 이 목록을 사용할지 선택할 수 있습니다.
          </p>
          {app.preferences.map((prefItem, i) => (
            <div className="row border-b border-line pb-3 text-sm break-words" key={i}>
              <span>{prefItem}</span>
              <div className="inline">
                <button
                  type="button"
                  className="ghost small"
                  onClick={() =>
                    void (async () => {
                      const updated = await askPrompt({
                        title: '선호 수정',
                        label: '선호 내용',
                        defaultValue: prefItem,
                        maxLength: 500,
                        confirmLabel: '저장',
                      })
                      if (updated?.trim())
                        app.safe(() =>
                          savePrefs(app.preferences.map((t, k) => (k === i ? updated.trim() : t))),
                        )
                    })()
                  }
                >
                  수정
                </button>
                <IconButton
                  label="선호 삭제"
                  onClick={() => app.safe(() => savePrefs(app.preferences.filter((_, k) => i !== k)))}
                >
                  <Trash2 size={15} />
                </IconButton>
              </div>
            </div>
          ))}
          <form
            className="inline"
            onSubmit={(e) => {
              e.preventDefault()
              if (pref.trim()) app.safe(() => savePrefs([...new Set([...app.preferences, pref.trim()])]))
            }}
          >
            <input
              aria-label="새 선호"
              className="input flex-1"
              maxLength={500}
              placeholder="예시 · 결론을 먼저 보여주세요"
              value={pref}
              onChange={(e) => setPref(e.target.value)}
            />
            <button type="submit" className="secondary" disabled={!pref.trim()}>
              <Plus size={15} />
              추가
            </button>
          </form>
        </div>
      )}
      {tab === '파일' && (
        <div>
          {!files.length && <Empty title="저장된 첨부 파일이 없습니다." />}
          {files.map((f) => (
            <div
              className="flex w-full min-w-0 items-center gap-3 border-b border-line px-2 py-3 text-left text-sm"
              key={f.id}
            >
              <FileText size={17} className="text-muted" />
              <a
                className="min-w-0 flex-1 truncate text-ink hover:text-link"
                href={'/api/uploads/' + f.id}
                download={f.name}
              >
                {f.name}
                <small className="block text-xs font-normal leading-relaxed text-muted">
                  {Math.ceil(f.size / 1024)} KB
                </small>
              </a>
              <IconButton
                label="파일 삭제"
                onClick={() =>
                  void (async () => {
                    const ok = await askConfirm({
                      title: '파일 삭제',
                      message: '이 파일을 삭제할까요? 이전 요청에 포함된 파일은 재사용할 수 없습니다.',
                      confirmLabel: '삭제',
                      danger: true,
                    })
                    if (!ok) return
                    app.safe(async () => {
                      await api.api('uploads/' + f.id, 'DELETE')
                      setFiles((prev) => prev.filter((v) => v.id !== f.id))
                    })
                  })()
                }
              >
                <Trash2 size={15} />
              </IconButton>
            </div>
          ))}
          {filesCursor && (
            <button
              type="button"
              className="secondary small mx-auto mt-3 flex"
              disabled={loadingMoreFiles}
              onClick={() =>
                app.safe(async () => {
                  setLoadingMoreFiles(true)
                  try {
                    const next = await api.uploadsPage(filesCursor)
                    setFiles((prev) => {
                      const seen = new Set(prev.map((f) => f.id))
                      return [...prev, ...next.uploads.filter((f) => !seen.has(f.id))]
                    })
                    setFilesCursor(next.nextCursor)
                  } finally {
                    setLoadingMoreFiles(false)
                  }
                })
              }
            >
              {loadingMoreFiles ? '불러오는 중…' : '파일 더 보기'}
            </button>
          )}
        </div>
      )}
      <div className="mt-5 flex items-center justify-between gap-2 border-t border-line pt-4 text-sm font-semibold text-ink">
        <span>화면 모드</span>
        <Appearance />
      </div>
      <div className="mt-4 text-center text-xs text-muted">
        idk v{RELEASE} · 프로토콜 {VERSION}
        {app.options.release && app.options.release !== RELEASE && (
          <p className="mt-1 text-error">서버 v{app.options.release} · 저장 후 새로고침하세요.</p>
        )}
        {app.options.runner.release && app.options.runner.release !== RELEASE && (
          <p className="mt-1 text-error">개인 실행기 v{app.options.runner.release} · 설치 버전이 다릅니다.</p>
        )}
      </div>
    </Modal>
  )
}

export function Login() {
  const app = useApp()
  const [register, choose] = useState(app.session.canRegister && app.session.mode === 'self')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, error] = useState('')
  return (
    <Modal
      title={
        register ? (app.session.mode === 'self' ? '첫 관리자 계정 만들기' : '개인 계정 만들기') : '로그인'
      }
      close={app.cancelLogin}
    >
      <form
        className="form-stack auth"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          error('')
          try {
            const s = await api.authenticate(register ? 'register' : 'login', email, password)
            await app.connectAccount(s)
          } catch (e) {
            error(failText(e))
            setBusy(false)
          }
        }}
      >
        <Brand large className="mb-1 self-center" />
        <h3 className="text-center text-[22px] font-bold tracking-tight text-ink">탐색을 이어가세요.</h3>
        <p className="sub -mt-2 mb-0.5 text-center">
          {register
            ? '선택한 결과와 작업 이력을 내 공간에 저장합니다.'
            : '저장한 프로젝트와 AI 연결을 가져옵니다.'}
        </p>
        <label className="field">
          이메일
          <input
            type="email"
            required
            autoComplete="email"
            placeholder="name@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="field">
          비밀번호
          <input
            type="password"
            minLength={10}
            required
            autoComplete={register ? 'new-password' : 'current-password'}
            placeholder="10자 이상"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {err && (
          <p role="alert" className="form-error">
            {err}
          </p>
        )}
        <button type="submit" className="primary mt-1 h-11" disabled={busy}>
          {busy ? '확인 중…' : register ? '계정 만들기' : '로그인'}
          <ArrowRight size={16} />
        </button>
        {app.session.canRegister && (
          <button
            type="button"
            className="textlink p-1 text-center"
            onClick={() => {
              choose(!register)
              error('')
            }}
          >
            {register ? '이미 계정이 있어요' : '처음 오셨나요? 계정 만들기'}
          </button>
        )}
      </form>
    </Modal>
  )
}
