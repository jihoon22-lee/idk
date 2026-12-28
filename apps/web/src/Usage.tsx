import { useState, useEffect } from 'react'
import { RefreshCw, CircleHelp } from 'lucide-react'
import type { UsageReport } from '@idk/contracts'
import { api } from './api.ts'
import { IconButton, classNames, failText } from './common.tsx'
import { Skeleton } from './ui/Skeleton.tsx'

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
  const [data, set] = useState<UsageReport>()
  const [changes, refresh] = useState(0)
  const [error, warn] = useState('')
  const [period, days] = useState(7)
  const [chosen, select] = useState('')
  const [loading, wait] = useState(true)
  useEffect(() => {
    const ctrl = new AbortController()
    wait(true)
    warn('')
    void api<UsageReport>('usage', 'GET', undefined, ctrl.signal)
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
  }, [changes])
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
      <div
        className="rounded-[15px] border border-line bg-panel px-4 pt-3.5 pb-3 text-xs text-muted"
        aria-label="UTC 기준 일별 실행"
      >
        <div className="usage-chart flex h-[92px] gap-0.5 border-b border-line bg-[linear-gradient(var(--idk-line)_1px,transparent_1px)] bg-[length:100%_33.333%] bg-top min-[581px]:gap-[3px]">
          {dates.map((d) => {
            const row = activeDays.get(d)
            if (!row)
              return (
                <i
                  aria-hidden
                  key={d}
                  className="flex flex-1 items-end justify-center after:block after:h-[3px] after:w-[85%] after:max-w-[40px] after:rounded-t-[5px] after:bg-inset after:content-['']"
                />
              )
            return (
              <button
                type="button"
                key={d}
                className="group flex flex-1 items-end justify-center"
                aria-label={barLabel(row)}
                title={barLabel(row)}
                aria-pressed={selected?.date === d}
                onClick={() => select(d)}
              >
                <span
                  className="block w-[85%] max-w-[40px] rounded-t-[5px] bg-accent/55 transition-colors group-hover:bg-accent group-aria-pressed:bg-accent"
                  style={{ height: Math.max(5, (row.total / high) * 100) + '%' }}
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
