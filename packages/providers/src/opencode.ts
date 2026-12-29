import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { GenerationOptions } from './types.ts'
import { withChild } from './child.ts'
import {
  ProviderError,
  Result,
  jsonResponse,
  imageURL,
  nativePrompt,
  obj,
  rows,
  type Input,
  type Connection,
  type ObjectMap,
} from './protocol.ts'

const denied = { action: '*', resource: '*', effect: 'deny' }
const args = ['serve', '--hostname', '127.0.0.1', '--port', '0']

export function openCode(connection: Connection, opts: GenerationOptions, req?: Input) {
  const password = randomBytes(32).toString('base64url')
  const env = {
    OPENCODE_SERVER_PASSWORD: password,
    OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_CONFIG_PROJECT_DISABLE: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      permission: { '*': 'deny' },
      share: 'disabled',
      snapshot: false,
    }),
  }
  return withChild(connection, args, env, !req, opts.signal, async (p) => {
    let base: string | undefined
    for await (const line of p.lines()) {
      // Pin the API host: the child may only supply a loopback port number.
      const match = /^server listening on http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/.exec(line)
      if (match) {
        base = 'http://127.0.0.1:' + match[1] + '/api'
        break
      }
    }
    if (!base) throw new ProviderError('transport')
    const call = async (path: string, method = 'GET', body?: ObjectMap, overrideSignal?: AbortSignal) => {
      const res = await fetch(base + path, {
        method,
        redirect: 'error',
        signal: overrideSignal ?? opts.signal,
        headers: {
          Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64'),
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      if (res.status === 204) return undefined
      const record = await jsonResponse(res)
      return record.data ?? record
    }
    const version = obj(await call('/info')).version
    if (typeof version !== 'string' || !/^2\./.test(version)) throw new ProviderError('unsupported')
    if (!req) return { version }
    const model = req.model === 'default' ? undefined : /^([^/]+)\/(.+)$/.exec(req.model)
    if (model === null) throw new ProviderError('unsupported')
    const session = obj(
      await call('/session', 'POST', {
        title: 'idk',
        location: { directory: p.cwd },
        permissions: [denied],
        ...(model ? { model: { providerID: model[1], id: model[2] } } : {}),
      }),
    )
    if (typeof session.id !== 'string' || !/^ses_[\w-]+$/.test(session.id))
      throw new ProviderError('protocol')
    const path = '/session/' + session.id
    try {
      const rules = rows(session.permissions)
      if (
        rules.length !== 1 ||
        rules[0].effect !== 'deny' ||
        rules[0].action !== '*' ||
        rules[0].resource !== '*' ||
        obj(session.location).directory !== p.cwd
      )
        throw new ProviderError('unsupported')
      const sent = obj(
        await call(path + '/prompt', 'POST', {
          text: nativePrompt(req),
          files: req.images?.map((i) => ({ uri: imageURL(i) })),
        }),
      )
      if (!sent.id || sent.sessionID !== session.id) throw new ProviderError('protocol')
      const result = new Result(opts)
      let last = ''
      for (;;) {
        await delay(250, undefined, { signal: opts.signal })
        const state = obj(await call(path))
        if (state.outcome === 'failed' || state.outcome === 'interrupted')
          throw new ProviderError('incomplete')
        const messages = rows(await call(path + '/message'))
        const response = messages.find((m) => m.type === 'assistant')
        if (!response) continue
        if (response.finish === 'length') throw new ProviderError('truncated')
        if (response.error || (response.finish && response.finish !== 'stop'))
          throw new ProviderError('incomplete')
        const text = rows(response.content)
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('')
        if (!text.startsWith(last)) throw new ProviderError('protocol')
        result.append(text.slice(last.length))
        last = text
        if (response.finish === 'stop' && state.outcome === 'succeeded') {
          const tokens = obj(state.tokens)
          result.counts(tokens.input, tokens.output, state.cost)
          return result.finish(req.model)
        }
      }
    } finally {
      if (!opts.signal.aborted) {
        await call(path, 'DELETE', undefined, AbortSignal.timeout(3_000)).catch(() => {})
      }
    }
  })
}
