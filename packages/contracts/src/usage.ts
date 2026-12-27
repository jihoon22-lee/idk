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
    reportedTokens: number
    succeeded: number
    failed: number
    cancelled: number
    unknown: number
  }[]
}
