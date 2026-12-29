import type { Settings, Route, Role } from '@idk/contracts'
import { roleNames } from '@idk/engine'
import { Switch, routeName, connectionFor } from './common.tsx'
import { useApp } from './state.tsx'

export const locationLabel = (via: string) => (via === 'runner' ? '개인 실행기' : '서버')

export function RouteSelect({
  title,
  value,
  onChange,
  inherit = false,
}: {
  title: string
  value?: Route
  onChange: (r?: Route) => void
  inherit?: boolean
}) {
  const { options } = useApp()
  const active = options.providers.filter((p) => p.available)
  const choices = active.flatMap((p) =>
    p.models.map((model) => ({ provider: p.id, via: p.via, model, auth: p.auth })),
  )
  const idx = choices.findIndex(
    (p) =>
      p.provider === value?.provider &&
      p.via === value?.via &&
      p.model === value?.model &&
      p.auth === value?.auth,
  )
  return (
    <label className="field">
      {title}
      <select aria-label={title} value={idx} onChange={(e) => onChange(choices[Number(e.target.value)])}>
        <option value={-1} disabled={!inherit}>
          {inherit ? '기본 모델 사용' : value ? '연결할 수 없는 모델' : '모델 선택'}
        </option>
        {choices.map((item, j) => (
          <option key={j} value={j}>
            {routeName(item, options)} · {locationLabel(item.via)}
          </option>
        ))}
      </select>
    </label>
  )
}

export function Numeric({
  label,
  value,
  onChange,
  min = 0.01,
  step = 1,
  max,
  placeholder = '제한 없음',
}: {
  label: string
  value?: number
  onChange: (n?: number) => void
  step?: number
  min?: number
  max?: number
  placeholder?: string
}) {
  return (
    <label className="field">
      {label}
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value ? Number(e.target.value) : undefined)}
        placeholder={placeholder}
      />
    </label>
  )
}

export function ModelForm({ settings, change }: { settings: Settings; change: (s: Settings) => void }) {
  const app = useApp()
  const opts = app.options
  const connection = connectionFor(opts, settings.route)
  const set = (patch: Partial<Settings>) => change({ ...settings, ...patch })
  const budget = settings.budget
  return (
    <div className="form-stack">
      {!opts.providers.some((p) => p.available) && (
        <p className="notice">
          연결된 AI가 없습니다.{' '}
          <button type="button" className="textlink" onClick={() => app.show('settings')}>
            연결 설정
          </button>
        </p>
      )}
      <div className="form-row">
        <RouteSelect title="기본 모델" value={settings.route} onChange={(route) => set({ route })} />
        <label className="field">
          추론 강도
          <select
            disabled={!connection?.capabilities.reasoning}
            value={settings.route?.reasoning ?? ''}
            onChange={(e) =>
              settings.route && set({ route: { ...settings.route, reasoning: e.target.value || undefined } })
            }
          >
            <option value="">기본값</option>
            <option value="low">낮게</option>
            <option value="medium">중간</option>
            <option value="high">높게</option>
          </select>
        </label>
      </div>
      <details className="options-detail">
        <summary>역할별 모델</summary>
        <div className="form-grid">
          {Object.entries(roleNames).map(([role, label]) => (
            <RouteSelect
              key={role}
              inherit
              title={label}
              value={settings.roles[role as Role]}
              onChange={(r) => set({ roles: { ...settings.roles, [role]: r } })}
            />
          ))}
        </div>
      </details>
      <Switch label="모델 이름 숨기고 비교" checked={settings.blind} onChange={(blind) => set({ blind })} />
      <Switch
        label="내가 승인한 선호 사용"
        detail="새로 시작하거나 고른 요소만 남길 때는 적용하지 않습니다."
        checked={settings.autoPersonalize}
        onChange={(autoPersonalize) => set({ autoPersonalize })}
      />
      <div className="form-row">
        <Numeric
          label="실행당 최대 시간(초)"
          value={settings.timeoutSec}
          onChange={(v) => set({ timeoutSec: v ?? 240 })}
          min={5}
          max={1800}
        />
        <Numeric
          label="실행당 토큰 상한"
          value={settings.maxTokens}
          onChange={(maxTokens) => set({ maxTokens })}
          min={256}
          max={500000}
        />
      </div>
      <Switch
        label="누적 예산 사용"
        checked={!!budget}
        onChange={(v) =>
          set({
            budget: v
              ? { scope: 'exploration', maxSeconds: settings.timeoutSec * settings.count }
              : undefined,
          })
        }
      />
      {budget && (
        <>
          <label className="field">
            적용 범위
            <select
              value={budget.scope}
              onChange={(e) =>
                set({ budget: { ...budget, scope: e.target.value as 'project' | 'exploration' } })
              }
            >
              <option value="project">프로젝트 전체</option>
              <option value="exploration">이번 탐색</option>
            </select>
          </label>
          <div className="form-row">
            <Numeric
              label="총 토큰"
              min={256}
              value={budget.maxTokens}
              onChange={(n) => set({ budget: { ...budget, maxTokens: n } })}
            />
            <Numeric
              label="총 비용(USD)"
              step={0.01}
              value={budget.maxCostUsd}
              onChange={(n) => set({ budget: { ...budget, maxCostUsd: n } })}
            />
            <Numeric
              label="누적 실행 시간(초)"
              value={budget.maxSeconds}
              onChange={(n) => set({ budget: { ...budget, maxSeconds: n } })}
            />
          </div>
          <p className="sub">
            비용 한도에는 등록된 단가가, 총 토큰 한도에는 실행당 상한이 필요합니다. 적용할 수 없는 요청은 전송
            전에 중단합니다.
          </p>
        </>
      )}
    </div>
  )
}
