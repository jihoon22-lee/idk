import { useState, useEffect } from 'react'
import { RefreshCw, CircleHelp } from 'lucide-react'
import type { UsageReport } from '@idk/contracts'
import { api } from './api.ts'
import { Busy, IconButton, failText } from './common.tsx'
import './usage.css'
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
  return (
    <div className={'quota' + (percent >= 85 ? ' near' : '')}>
      <label>
        <span>
          {name}
          <b>
            {display(value)} / {display(limit)}
          </b>
        </span>
        <progress
          aria-label={name}
          aria-valuetext={display(value) + ' / ' + display(limit)}
          value={Math.min(value, limit)}
          max={limit}
        />
      </label>
      {percent >= 85 && <small>{percent >= 100 ? '한도 도달' : '한도에 가까워졌습니다.'}</small>}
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
  if (!data && loading) return <Busy text="내 사용량을 불러오는 중…" />
  if (!data)
    return (
      <div className="notice" role="alert">
        {error}{' '}
        <button className="textlink" onClick={() => refresh((n) => n + 1)}>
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
  return (
    <section className="usage" aria-label="내 계정 사용량" aria-busy={loading}>
      <div className="row">
        <h3>계정 사용량</h3>
        <div className="inline">
          <div className="seg">
            {[7, 30].map((v) => (
              <button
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
            <RefreshCw />
          </IconButton>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="usage-cards">
        <div>
          전체 실행<strong>{num(sum('total'))}회</strong>
          <span>AI 요청 {num(generated)}회</span>
        </div>
        <div>
          보고된 토큰
          <strong>
            {tokens || sum('input') || sum('output') ? num(sum('input') + sum('output')) : '미확인'}
          </strong>
          <span>
            입력 {num(sum('input'))} · 출력 {num(sum('output'))}
          </span>
        </div>
        <div>
          보고된 비용<strong>{cost ? money(sum('costUsd')) : '미확인'}</strong>
          <span>
            비용 확인 {num(cost)} / {num(generated)}회
          </span>
        </div>
      </div>
      <div className="usage-daily" aria-label="UTC 기준 일별 실행">
        <div className="usage-chart">
          {dates.map((d) => {
            const row = activeDays.get(d)
            if (!row) return <i aria-hidden key={d} />
            return (
              <button
                key={d}
                aria-label={barLabel(row)}
                title={barLabel(row)}
                aria-pressed={selected?.date === d}
                onClick={() => select(d)}
              >
                <span style={{ height: Math.max(5, (row.total / high) * 100) + '%' }} />
              </button>
            )
          })}
        </div>
        <div className="row">
          <span>{day(dates[0])}</span>
          <span>{day(data.date)} · UTC</span>
        </div>
        <p aria-live="polite">{selected ? barLabel(selected) : '이 기간의 실행 이력이 없습니다.'}</p>
      </div>
      <p className="usage-help">
        <CircleHelp size={15} />
        보관 중인 실행 이력에서 공급자가 보고한 값만 합산합니다. 실제 청구액은 공급자에서 확인하세요.
        {tokens < generated && ' 입력·출력 중 일부가 확인되지 않은 요청이 있습니다.'}
      </p>
      <h3>내 한도</h3>
      <div className="usage-quotas">
        <Quota name="오늘 실행" value={data.today} limit={limits.daily} />
        <Quota name="대기·실행 중" value={data.active} limit={limits.pending} />
        <Quota name="첨부 파일" value={data.uploads} limit={limits.uploads} unit="bytes" />
        <Quota name="작업 이력" value={data.history} limit={limits.history} unit="bytes" />
      </div>
      <p className="usage-help">
        일일 한도는 UTC 자정에 갱신됩니다. 동시 실행은 최대 {limits.parallel}개, 한 번에 최대{' '}
        {num(limits.seconds)}초입니다. 작업 이력에는 프로젝트, 휴지통, 저장 지점과 진행 중인 요청의 예약
        공간도 포함됩니다.
      </p>
    </section>
  )
}
