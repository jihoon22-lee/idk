export type UsageBreakdownItem = {
  key: string
  label?: string
  runs: number
  input: number
  output: number
  cachedInput?: number
  costUsd: number
}

export type UsageReport = {
  date: string
  active: number
  running: number
  today: number
  uploads: number
  history: number
  projects: number
  checkpoints: number
  limits: {
    uploads: number
    history: number
    daily: number
    pending: number
    parallel: number
    seconds: number
  }
  recent: {
    date: string
    total: number
    generated: number
    costUsd: number
    reportedCost: number
    input: number
    output: number
    cachedInput?: number
    reportedTokens: number
    succeeded: number
    failed: number
    cancelled: number
    unknown: number
  }[]
  byModel?: UsageBreakdownItem[]
  byProject?: UsageBreakdownItem[]
}
