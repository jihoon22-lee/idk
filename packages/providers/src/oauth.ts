import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** Save state and verifier in a single-use, expiring, server-side login session. */
export function beginOpenRouter(callback: string) {
  const redirect = URL.parse(callback)
  if (!redirect) throw new Error('Invalid OpenRouter callback URL')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname)
  if (
    redirect.username ||
    redirect.password ||
    redirect.hash ||
    redirect.search ||
    (redirect.protocol !== 'https:' && !(local && redirect.protocol === 'http:'))
  ) {
    throw new Error('Invalid OpenRouter callback URL')
  }
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const url = new URL('https://openrouter.ai/auth')
  url.search = new URLSearchParams({
    callback_url: redirect.href,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString()
  return { url: url.toString(), state, verifier }
}

type Grant = { code: string; verifier: string; state: string; expectedState: string }

/** All failure paths suppress raw provider output and request parameters. */
export async function exchangeOpenRouter(
  { code, verifier, state, expectedState }: Grant,
  signal?: AbortSignal,
): Promise<string> {
  const valid = (value: string) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
  if (
    !valid(verifier) ||
    !valid(state) ||
    !valid(expectedState) ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(expectedState)) ||
    !code ||
    typeof code !== 'string' ||
    code.length > 4096
  ) {
    throw new Error('Invalid OpenRouter authorization')
  }
  const timeout = AbortSignal.timeout(15_000)
  try {
    const res = await fetch('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error()
    }
    const { key } = (await res.json()) as { key: unknown }
    if (typeof key !== 'string' || !/^[!-~]{8,4096}$/.test(key)) throw new Error()
    return key
  } catch {
    throw new Error('OpenRouter authorization failed')
  }
}
