// Unified sensitive credential & secret redaction shared across server, runner, and portable exports.

export type RedactOptions = {
  maxInputLength?: number
  maxLength?: number
  stripControls?: boolean
  redactEmailsAndPaths?: boolean
}

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g
const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi
const PEM_LINE_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\n]*/gi
const RUNNER_TOKEN_RE = /idkr_[a-f0-9]{64}/gi
const KEY_VALUE_SECRET_RE =
  /((?:authorization|api[_-]?key|passw(?:or)?d|secret|(?:(?:access|refresh|id)[_-]?)?token|cookie|prompt)\b['"]?\s*[:=]\s*)[^\n]+/gi
const PREFIXED_SECRET_RE = /(bearer\s+|sk-|gh[pousr]_|github_pat_|AIza|vcp_|BSA)[^\s"'&,;]+/gi
const AWS_KEY_RE = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const URI_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)[^/\s@]*@/gi
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const LOCAL_PATH_RE = /(?:\/(?:home|Users|tmp|var|etc|opt|root|private)\/[^\s"'<>]+|[A-Za-z]:\\[^\s"'<>]+)/g

export function redactSensitive(raw: string, opts: RedactOptions = {}): string {
  const maxInput = opts.maxInputLength ?? 16_384
  let text = String(raw).slice(0, maxInput)
  text = text.replace(PEM_BLOCK_RE, '[redacted]')
  if (opts.stripControls !== false) {
    text = text.replace(CONTROL_CHARS_RE, ' ')
  }
  text = text
    .replace(PEM_LINE_RE, '[redacted]')
    .replace(RUNNER_TOKEN_RE, '[redacted]')
    .replace(KEY_VALUE_SECRET_RE, '$1[redacted]')
    .replace(PREFIXED_SECRET_RE, '$1[redacted]')
    .replace(AWS_KEY_RE, '[redacted]')
    .replace(JWT_RE, '[redacted]')
    .replace(URI_USERINFO_RE, '$1[redacted]@')
  if (opts.redactEmailsAndPaths) {
    text = text.replace(EMAIL_RE, '[redacted]').replace(LOCAL_PATH_RE, '[redacted]')
  }
  if (opts.maxLength !== undefined && text.length > opts.maxLength) {
    text = text.slice(0, opts.maxLength)
  }
  return text
}
