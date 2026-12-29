import { useState, useEffect, useMemo } from 'react'
import { RefreshCw, CircleHelp, Cpu, Folder, Layers } from 'lucide-react'
import type { Connection, Job, ProjectInfo, Route, UsageReport } from '@idk/contracts'
import { api } from './api.ts'
import { IconButton, classNames, failText } from './common.tsx'
import { useApp } from './state.tsx'
import { Skeleton } from './ui/Skeleton.tsx'

type UsageBreakdownItem = NonNullable<UsageReport['byModel']>[number]

const num = (n: number) => n.toLocaleString('ko-KR')
function bytes(n: number) {
  if (n < 1024) return num(n) + ' B'
  const power = Math.min(3, Math.floor(Math.log(n) / Math.log(1024)))
  return (
    (n / 1024 ** power).toLocaleString('ko-KR', { maximumFractionDigits: 1 }) +
    ' ' +
    ['B', 'KiB', 'MiB', 'GiB'][power]
  )
}
const money = (n: number) =>
  n > 0 && n < 0.0001
    ? '< $0.0001'
    : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const utcDate = (date: string, offset: number) =>
  new Date(Date.parse(date + 'T00:00Z') + offset * 86400000).toISOString().slice(0, 10)
const day = (date: string) => date.slice(5).replace('-', '.')
type Day = UsageReport['recent'][number]
type BreakdownRow = UsageBreakdownItem & { label: string }

function barLabel(row: Day) {
  return (
    day(row.date) +
    ' · 실행 ' +
    num(row.total) +
    '회 · 완료 ' +
    num(row.succeeded) +
    '회 · 확인 필요 ' +
    num(row.unknown + row.failed) +
    '회'
  )
}

function providerDisplayName(id: string, providers: Connection[]): string {
  const match = providers.find((p) => p.id.toLowerCase() === id.toLowerCase())
  return match?.name ?? id
}

function inferProviderKey(modelKey: string, providers: Connection[]): string {
  const slash = modelKey.indexOf('/')
  if (slash > 0) return modelKey.slice(0, slash)
  const colon = modelKey.indexOf(':')
  if (colon > 0) return modelKey.slice(0, colon)
  const found = providers.find((p) => p.models.includes(modelKey))
  if (found) return found.id
  return '기타'
}

function accumulate(
  map: Map<string, BreakdownRow>,
  key: string,
  label: string,
  row: Omit<UsageBreakdownItem, 'key' | 'label'>,
) {
  const prev = map.get(key)
  if (prev) {
    prev.runs += row.runs
    prev.input += row.input
    prev.output += row.output
    prev.cachedInput = (prev.cachedInput ?? 0) + (row.cachedInput ?? 0)
    prev.costUsd += row.costUsd
  } else {
    map.set(key, {
      key,
      label,
      runs: row.runs,
      input: row.input,
      output: row.output,
      cachedInput: row.cachedInput ?? 0,
      costUsd: row.costUsd,
    })
  }
}

function sortBreakdown(rows: BreakdownRow[]): BreakdownRow[] {
  return rows.sort(
    (a, b) =>
      b.costUsd - a.costUsd ||
      b.input + b.output - (a.input + a.output) ||
      b.runs - a.runs ||
      a.label.localeCompare(b.label, 'ko'),
  )
}

function deriveBreakdowns(
  data: UsageReport | undefined,
  jobs: Job[],
  projects: ProjectInfo[],
  providers: Connection[],
  currentProject?: { id: string; title: string },
) {
  const projectTitle = new Map<string, string>(projects.map((p) => [p.id, p.title]))
  if (currentProject) projectTitle.set(currentProject.id, currentProject.title)

  const fromJobs = (pickKey: (j: Job, route?: Route) => { key: string; label: string }): BreakdownRow[] => {
    const map = new Map<string, BreakdownRow>()
    for (const j of jobs) {
      if (j.payload?.kind !== 'generate') continue
      const route = j.payload.route as Route | undefined
      const u = j.result?.usage
      const { key, label } = pickKey(j, route)
      accumulate(map, key, label, {
        runs: 1,
        input: u?.input ?? 0,
        output: u?.output ?? 0,
        cachedInput: u?.cachedInput ?? 0,
        costUsd: u?.costUsd ?? 0,
      })
    }
    return sortBreakdown([...map.values()])
  }

  const serverHasModels = !!data?.byModel?.length
  const serverHasProjects = !!data?.byProject?.length

  const byModel: BreakdownRow[] = serverHasModels
    ? sortBreakdown(
        data!.byModel!.map((item) => ({
          ...item,
          label: item.label || item.key,
        })),
      )
    : fromJobs((j, route) => {
        const model = j.result?.model || route?.model || '모델 미확인'
        const prov = route?.provider
        const key = prov ? `${prov}/${model}` : model
        return { key, label: model }
      })

  const byProvider: BreakdownRow[] = (() => {
    if (serverHasModels) {
      const map = new Map<string, BreakdownRow>()
      for (const item of data!.byModel!) {
        const provKey = inferProviderKey(item.key, providers)
        accumulate(map, provKey, providerDisplayName(provKey, providers), {
          runs: item.runs,
          input: item.input,
          output: item.output,
          cachedInput: item.cachedInput ?? 0,
          costUsd: item.costUsd,
        })
      }
      return sortBreakdown([...map.values()])
    }
    return fromJobs((_, route) => {
      const id = route?.provider || '공급자 미확인'
      return { key: id, label: providerDisplayName(id, providers) }
    })
  })()

  const byProject: BreakdownRow[] = serverHasProjects
    ? sortBreakdown(
        data!.byProject!.map((item) => ({
          ...item,
          label: item.label || projectTitle.get(item.key) || item.key,
        })),
      )
    : fromJobs((j) => ({
        key: j.projectId,
        label: projectTitle.get(j.projectId) ?? j.projectId,
      }))

  return {
    byProvider,
    byModel,
    byProject,
    localDerived: !serverHasModels && !serverHasProjects,
  }
}

function BreakdownList({ rows, emptyText }: { rows: BreakdownRow[]; emptyText: string }) {
  if (!rows.length) {
    return (
      <p className="rounded-md border border-line bg-soft px-3.5 py-4 text-center text-xs text-muted">
        {emptyText}
      </p>
    )
  }
  const hasCost = rows.some((r) => r.costUsd > 0)
  const hasTokens = rows.some((r) => r.input + r.output > 0)
  const metricOf = (r: BreakdownRow) => (hasCost ? r.costUsd : hasTokens ? r.input + r.output : r.runs)
  const maxVal = Math.max(1e-9, ...rows.map(metricOf))
  const totalMetric = rows.reduce((s, r) => s + metricOf(r), 0)

  return (
    <div className="space-y-2.5 rounded-[14px] border border-line bg-panel p-3.5">
      {rows.slice(0, 12).map((row) => {
        const totalTokens = row.input + row.output
        const pct = Math.max(2, (metricOf(row) / maxVal) * 100)
        const share = totalMetric > 0 ? Math.round((metricOf(row) / totalMetric) * 100) : 0
        return (
          <div key={row.key} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <div className="flex min-w-0 items-center gap-1.5">
                <strong className="truncate font-semibold text-ink" title={row.label}>
                  {row.label}
                </strong>
                <span className="shrink-0 rounded-xs bg-inset px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted">
                  {num(row.runs)}회
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2 tabular-nums">
                <span className="text-muted">
                  {totalTokens > 0 ? num(totalTokens) + ' tok' : '토큰 미확인'}
                </span>
                <strong className="min-w-14 text-right font-semibold text-ink">
                  {row.costUsd > 0 ? money(row.costUsd) : '—'}
                </strong>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-inset">
                <span
                  className="block h-full rounded-full bg-solid transition-[width] duration-200"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="w-8 text-right text-[11px] tabular-nums text-muted">{share}%</span>
            </div>
            {(row.input > 0 || row.output > 0 || (row.cachedInput ?? 0) > 0) && (
              <div className="text-[11px] tabular-nums text-muted">
                입력 {num(row.input)} · 출력 {num(row.output)}
                {(row.cachedInput ?? 0) > 0 ? ` · 캐시 ${num(row.cachedInput!)}` : ''}
              </div>
            )}
          </div>
        )
      })}
      {rows.length > 12 && <p className="text-[11px] text-muted">상위 12개 항목을 표시했습니다.</p>}
    </div>
  )
}

function Quota({ name, value, limit, unit }: { name: string; value: number; limit: number; unit?: 'bytes' }) {
  const display = unit ? bytes : num
  const percent = (100 * value) / limit
  const near = percent >= 85
  return (
    <div>
      <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
        <span className="flex flex-wrap items-center justify-between gap-1.5">
          {name}
          <b className="text-xs font-medium tabular-nums text-muted">
            {display(value)} / {display(limit)}
          </b>
        </span>
        <progress
          aria-label={name}
          aria-valuetext={display(value) + ' / ' + display(limit)}
          value={Math.min(value, limit)}
          max={limit}
          className={classNames(
            'h-[7px] w-full overflow-hidden rounded-full border-0 bg-inset [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:rounded-full [&::-moz-progress-bar]:rounded-full',
            near
              ? 'accent-error [&::-moz-progress-bar]:bg-error [&::-webkit-progress-value]:bg-error'
              : 'accent-solid [&::-moz-progress-bar]:bg-solid [&::-webkit-progress-value]:bg-solid',
          )}
        />
      </label>
      {near && (
        <small className="mt-1 block text-xs font-medium text-error">
          {percent >= 100 ? '한도 도달' : '한도에 가까워졌습니다.'}
        </small>
      )}
    </div>
  )
}

function UsageSkeleton() {
  return (
    <div className="flex flex-col gap-3.5" role="status" aria-label="내 사용량을 불러오는 중">
      <div className="flex items-center justify-between">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-8 w-28" />
      </div>
      <div className="grid grid-cols-1 gap-2 min-[581px]:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col gap-2 rounded-[14px] border border-line bg-soft p-3.5">
            <Skeleton className="h-3.5 w-16" />
            <Skeleton className="h-6 w-24" />
            <Skeleton className="h-3 w-20" />
          </div>
        ))}
      </div>
      <div className="rounded-[15px] border border-line bg-panel p-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="mt-3 h-3.5 w-48" />
      </div>
      <div className="grid grid-cols-1 gap-4 min-[581px]:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-2 w-full rounded-full" />
          </div>
        ))}
      </div>
    </div>
  )
}

export default function Usage() {
  const app = useApp()
  const [data, set] = useState<UsageReport>()
  const [changes, refresh] = useState(0)
  const [error, warn] = useState('')
  const [period, days] = useState(7)
  const [chosen, select] = useState('')
  const [breakdownTab, setBreakdownTab] = useState<'provider' | 'model' | 'project'>('provider')
  const [loading, wait] = useState(true)
  useEffect(() => {
    void changes
    const ctrl = new AbortController()
    wait(true)
    warn('')
    void api<UsageReport>(`usage?period=${period}`, 'GET', undefined, ctrl.signal)
      .then((v) => {
        if (!ctrl.signal.aborted) set(v)
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) warn(failText(e))
      })
      .finally(() => {
        if (!ctrl.signal.aborted) wait(false)
      })
    return () => ctrl.abort()
  }, [changes, period])

  const breakdowns = useMemo(
    () =>
      deriveBreakdowns(
        data,
        app.jobs,
        app.projects,
        app.options.providers,
        app.project ? { id: app.project.id, title: app.project.title } : undefined,
      ),
    [data, app.jobs, app.projects, app.options.providers, app.project],
  )

  if (!data && loading) return <UsageSkeleton />
  if (!data)
    return (
      <div className="notice" role="alert">
        {error}{' '}
        <button type="button" className="textlink" onClick={() => refresh((n) => n + 1)}>
          다시 확인
        </button>
      </div>
    )
  const dates = Array.from({ length: period }, (_, i) => utcDate(data.date, i - period + 1))
  const records = data.recent.filter((v) => v.date >= dates[0])
  const sum = (key: Exclude<keyof Day, 'date'>) => records.reduce((n, v) => n + (v[key] ?? 0), 0)
  const high = Math.max(1, ...records.map((v) => v.total))
  const selected = records.find((v) => v.date === chosen) ?? records.at(-1)
  const { limits } = data
  const generated = sum('generated'),
    cost = sum('reportedCost'),
    tokens = sum('reportedTokens')
  const activeDays = new Map(records.map((d) => [d.date, d]))

  const statCardCls =
    'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[14px] border border-line bg-soft px-3 py-2 text-[13px] font-medium break-words text-muted [word-break:keep-all] min-[581px]:block min-[581px]:p-3.5'

  const activeBreakdownRows =
    breakdownTab === 'provider'
      ? breakdowns.byProvider
      : breakdownTab === 'model'
        ? breakdowns.byModel
        : breakdowns.byProject

  return (
    <section
      className="flex animate-[idk-fade_160ms_ease-out] flex-col gap-3.5"
      aria-label="내 계정 사용량"
      aria-busy={loading}
    >
      <div className="row">
        <h3 className="text-base font-bold text-ink">계정 사용량</h3>
        <div className="inline">
          <div className="seg">
            {[7, 30].map((v) => (
              <button
                type="button"
                aria-pressed={period === v}
                key={v}
                onClick={() => {
                  select('')
                  days(v)
                }}
              >
                {v}일
              </button>
            ))}
          </div>
          <IconButton label="사용량 새로고침" disabled={loading} onClick={() => refresh((n) => n + 1)}>
            <RefreshCw className={loading ? 'spin' : ''} />
          </IconButton>
        </div>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="usage-cards grid grid-cols-1 gap-1.5 min-[581px]:grid-cols-3 min-[581px]:gap-2.5">
        <div className={statCardCls}>
          전체 실행
          <strong className="text-base font-bold tracking-[-0.04em] tabular-nums text-ink min-[581px]:my-1 min-[581px]:block min-[581px]:text-[clamp(18px,2.3vw,23px)]">
            {num(sum('total'))}회
          </strong>
          <span className="ml-auto text-xs font-normal min-[581px]:ml-0">AI 요청 {num(generated)}회</span>
        </div>
        <div className={statCardCls}>
          보고된 토큰
          <strong className="text-base font-bold tracking-[-0.04em] tabular-nums text-ink min-[581px]:my-1 min-[581px]:block min-[581px]:text-[clamp(18px,2.3vw,23px)]">
            {tokens || sum('input') || sum('output') ? num(sum('input') + sum('output')) : '미확인'}
          </strong>
          <span className="ml-auto text-xs font-normal min-[581px]:ml-0">
            입력 {num(sum('input'))} · 출력 {num(sum('output'))}
            {sum('cachedInput') > 0 ? ` · 캐시 ${num(sum('cachedInput'))}` : ''}
          </span>
        </div>
        <div className={statCardCls}>
          보고된 비용
          <strong className="text-base font-bold tracking-[-0.04em] tabular-nums text-ink min-[581px]:my-1 min-[581px]:block min-[581px]:text-[clamp(18px,2.3vw,23px)]">
            {cost ? money(sum('costUsd')) : '미확인'}
          </strong>
          <span className="ml-auto text-xs font-normal min-[581px]:ml-0">
            비용 확인 {num(cost)} / {num(generated)}회
          </span>
        </div>
      </div>
      <section
        className="rounded-[15px] border border-line bg-panel px-4 pt-3.5 pb-3 text-xs text-muted"
        aria-label="UTC 기준 일별 실행"
      >
        <div className="usage-chart flex h-[92px] gap-0.5 overflow-x-auto border-b border-line bg-[linear-gradient(var(--idk-line)_1px,transparent_1px)] bg-[length:100%_33.333%] bg-top [scrollbar-width:thin] min-[581px]:gap-[3px]">
          {dates.map((d) => {
            const row = activeDays.get(d)
            if (!row)
              return (
                <i
                  aria-hidden
                  key={d}
                  className="flex min-w-[14px] flex-1 items-end justify-center after:block after:h-[3px] after:w-[85%] after:max-w-[40px] after:rounded-t-[5px] after:bg-inset after:content-['']"
                />
              )
            return (
              <button
                type="button"
                key={d}
                className="group flex min-h-6 min-w-6 flex-1 items-end justify-center"
                aria-label={barLabel(row)}
                title={barLabel(row)}
                aria-pressed={selected?.date === d}
                onClick={() => select(d)}
              >
                <span
                  className="block w-[85%] max-w-[40px] rounded-t-[5px] bg-accent/55 transition-colors group-hover:bg-accent group-aria-pressed:bg-accent"
                  style={{ height: Math.max(8, (row.total / high) * 100) + '%' }}
                />
              </button>
            )
          })}
        </div>
        <div className="row mt-1.5 tabular-nums">
          <span>{day(dates[0])}</span>
          <span>{day(data.date)} · UTC</span>
        </div>
        <p className="mt-2 text-[13px] text-ink [word-break:keep-all]" aria-live="polite">
          {selected ? barLabel(selected) : '이 기간의 실행 이력이 없습니다.'}
        </p>
      </section>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-ink">세부 내역</h3>
          <div className="seg" role="group" aria-label="사용량 분류">
            <button
              type="button"
              aria-pressed={breakdownTab === 'provider'}
              onClick={() => setBreakdownTab('provider')}
            >
              <Cpu size={13} />
              공급자별
            </button>
            <button
              type="button"
              aria-pressed={breakdownTab === 'model'}
              onClick={() => setBreakdownTab('model')}
            >
              <Layers size={13} />
              모델별
            </button>
            <button
              type="button"
              aria-pressed={breakdownTab === 'project'}
              onClick={() => setBreakdownTab('project')}
            >
              <Folder size={13} />
              프로젝트별
            </button>
          </div>
        </div>
        <BreakdownList
          rows={activeBreakdownRows}
          emptyText={
            breakdowns.localDerived
              ? '현재 열린 프로젝트에 집계할 AI 실행 이력이 없습니다.'
              : '표시할 세부 실행 이력이 없습니다.'
          }
        />
        {breakdowns.localDerived && activeBreakdownRows.length > 0 && (
          <p className="text-[11px] text-muted">현재 열린 프로젝트의 실행 이력을 기준으로 집계했습니다.</p>
        )}
      </div>
      <p className="text-[13px] leading-relaxed text-muted [word-break:keep-all]">
        <CircleHelp size={15} className="mr-1 inline align-[-2px]" />
        보관 중인 실행 이력에서 공급자가 보고한 값만 합산합니다. 실제 청구액은 공급자에서 확인하세요.
        {tokens < generated && ' 입력·출력 중 일부가 확인되지 않은 요청이 있습니다.'}
      </p>
      <h3 className="text-base font-bold text-ink">내 한도</h3>
      <div className="grid grid-cols-1 gap-3 min-[581px]:grid-cols-2 min-[581px]:gap-x-6 min-[581px]:gap-y-4">
        <Quota name="오늘 실행" value={data.today} limit={limits.daily} />
        <Quota name="대기·실행 중" value={data.active} limit={limits.pending} />
        <Quota name="첨부 파일" value={data.uploads} limit={limits.uploads} unit="bytes" />
        <Quota name="작업 이력" value={data.history} limit={limits.history} unit="bytes" />
      </div>
      <p className="text-[13px] leading-relaxed text-muted [word-break:keep-all]">
        일일 한도는 UTC 자정에 갱신됩니다. 동시 실행은 최대 {limits.parallel}개, 한 번에 최대{' '}
        {num(limits.seconds)}초입니다. 작업 이력에는 프로젝트, 휴지통, 저장 지점과 진행 중인 요청의 예약
        공간도 포함됩니다.
      </p>
    </section>
  )
}
