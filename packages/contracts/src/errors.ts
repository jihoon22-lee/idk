import type { Usage } from './index.ts'

/** Failure strictly before contacting any external billable provider; safe to release reservations. */
export class PreflightError extends Error {
  readonly notCharged = true as const
  constructor(message: string) {
    super(message)
    this.name = 'PreflightError'
  }
}

/** Failure after an external provider responded and incurred usage; preserves real usage for accounting. */
export class PostProviderError extends Error {
  readonly usage?: Usage
  constructor(message: string, usage?: Usage) {
    super(message)
    this.name = 'PostProviderError'
    this.usage = usage
  }
}

/** Execution outcome cannot be confirmed (e.g., mid-run runner disconnect); must record status 'unknown'. */
export class UncertainOutcomeError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'UncertainOutcomeError'
    this.code = code
  }
}
