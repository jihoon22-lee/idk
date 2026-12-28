import { RELEASE } from '@idk/contracts'
import type { ProcessChannel } from './child.ts'
import type { GenerationOptions } from './types.ts'
import {
  ProviderError,
  Result,
  combinedPrompt,
  obj,
  rows,
  imageURL,
  nativePrompt,
  totalTokens,
  type Input,
} from './protocol.ts'

const clientInfo = { name: 'idk', title: 'idk', version: RELEASE }

export const codexArgs = [
  'app-server',
  '--listen',
  'stdio://',
  ...['shell_tool', 'unified_exec', 'shell_snapshot', 'hooks', 'apps', 'plugins'].flatMap((v) => [
    '--disable',
    v,
  ]),
  '-c',
  'web_search="disabled"',
]

export async function codex(p: ProcessChannel, opts: GenerationOptions, req?: Input) {
  const output = new Result(opts)
  let thread: string | undefined, turn: string | undefined, lastMessage: string | undefined
  let version: string | undefined
  let expected = 1
  p.send({ id: 1, method: 'initialize', params: { clientInfo } })
  for await (const event of p.messages()) {
    const { id, method } = event
    const result = obj(event.result)
    const params = obj(event.params)
    if (event.error) throw new ProviderError('refused')
    if (id != null && method) {
      // No RPC from the model has authority to approve an action.
      p.send({ id, error: { code: -32601, message: 'Not available' } })
      throw new ProviderError('refused')
    }
    if (id != null && id !== expected) throw new ProviderError('protocol')
    if (id === 1 && typeof result.userAgent === 'string') {
      version = result.userAgent.match(/\/(\d+\.\d+\.\d+)/)?.[1]
      p.send({ method: 'initialized' })
      if (!req) return { version }
      expected = 2
      p.send({
        id: 2,
        method: 'thread/start',
        params: {
          cwd: p.cwd,
          ephemeral: true,
          approvalPolicy: 'never',
          sandbox: 'read-only',
          ...(req.model !== 'default' ? { model: req.model } : {}),
          developerInstructions: req.system,
          config: { mcp_servers: {}, 'features.shell_tool': false, 'features.unified_exec': false },
        },
      })
    } else if (req && id === 2) {
      const t = obj(result.thread)
      if (!t.id || typeof t.id !== 'string') throw new ProviderError('protocol')
      thread = t.id
      expected = 3
      p.send({
        id: 3,
        method: 'turn/start',
        params: {
          threadId: thread,
          effort: req.reasoning,
          input: [
            { type: 'text', text: combinedPrompt(req) },
            ...(req.images ?? []).map((img) => ({ type: 'image', url: imageURL(img) })),
          ],
        },
      })
    } else if (req && id === 3) {
      const started = obj(result.turn)
      if (typeof started.id !== 'string') throw new ProviderError('protocol')
      turn = started.id
      expected = 0
    } else if (req && thread && params.threadId === thread) {
      if (method === 'turn/started' && !turn && typeof obj(params.turn).id === 'string')
        turn = String(obj(params.turn).id)
      if (!turn || (params.turnId && params.turnId !== turn)) continue
      if (method === 'item/agentMessage/delta') output.append(params.delta)
      if (method === 'item/completed') {
        const item = obj(params.item)
        if (item.type === 'agentMessage' && typeof item.text === 'string') lastMessage = item.text
      }
      if (method === 'thread/tokenUsage/updated') {
        const total = obj(obj(params.tokenUsage).total)
        output.counts(total.inputTokens, total.outputTokens)
      }
      if (method === 'turn/completed' && obj(params.turn).id === turn) {
        if (obj(params.turn).status !== 'completed' || obj(params.turn).error)
          throw new ProviderError('incomplete')
        output.fallback(lastMessage)
        // Codex can send preliminary commentary as separate agent messages.
        return output.finish(req.model, lastMessage)
      }
    }
  }
  throw new ProviderError('incomplete')
}

export function claudeArgs(req?: Input) {
  return [
    '-p',
    '--verbose',
    '--no-session-persistence',
    '--tools',
    '',
    '--strict-mcp-config',
    '--restricted',
    '--safe-mode',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    ...(req?.model && req.model !== 'default' ? ['--model', req.model] : []),
    ...(req?.reasoning ? ['--effort', req.reasoning] : []),
  ]
}

export async function claude(p: ProcessChannel, opts: GenerationOptions, req?: Input) {
  const output = new Result(opts)
  p.send({
    type: 'control_request',
    request_id: '1',
    request: { subtype: 'initialize', hooks: {}, agents: {} },
  })
  let started = false
  for await (const event of p.messages()) {
    if (event.type === 'control_response' && obj(event.response).request_id === '1' && !started) {
      if (obj(event.response).subtype !== 'success') throw new ProviderError('refused')
      if (!req) return { version: obj(event.response).version }
      started = true
      p.send({
        type: 'user',
        message: {
          role: 'user',
          content: [
            ...(req.images ?? []).map(({ data, mimeType }) => ({
              type: 'image',
              source: { type: 'base64', media_type: mimeType, data },
            })),
            { type: 'text', text: nativePrompt(req) },
          ],
        },
        parent_tool_use_id: null,
      })
    }
    if (!req || !started) continue
    if (event.type === 'control_request') throw new ProviderError('refused')
    if (event.type === 'stream_event') {
      const delta = obj(obj(event.event).delta)
      if (delta.type === 'text_delta') output.append(delta.text)
      else if (delta.type === 'thinking_delta') output.reasoning(delta.thinking)
    }
    if (event.type === 'result') {
      if (event.stop_reason === 'max_tokens') throw new ProviderError('truncated')
      if (
        event.is_error ||
        event.subtype !== 'success' ||
        (event.stop_reason && event.stop_reason !== 'end_turn')
      )
        throw new ProviderError('incomplete')
      const usage = obj(event.usage)
      output.counts(
        totalTokens(usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens),
        usage.output_tokens,
        event.total_cost_usd,
        { cachedInput: usage.cache_read_input_tokens },
      )
      output.fallback(event.result)
      return output.finish(req.model, event.result)
    }
  }
  throw new ProviderError('incomplete')
}

export function piArgs(req?: Input) {
  return [
    '--mode',
    'rpc',
    '--no-session',
    '--no-tools',
    '--no-extensions',
    '--no-mcp',
    '--no-context-files',
    '--no-prompt-templates',
    '--no-skills',
    '--offline',
    ...(req?.model && req.model !== 'default' ? ['--model', req.model] : []),
    ...(req?.reasoning ? ['--thinking', req.reasoning] : []),
  ]
}

export async function pi(p: ProcessChannel, opts: GenerationOptions, req?: Input) {
  const result = new Result(opts)
  let started = false,
    finished = false
  p.send({ id: '1', type: 'get_state' })
  for await (const event of p.messages()) {
    if (event.type === 'response' && event.success !== true) throw new ProviderError('refused')
    if (event.type === 'response' && event.id === '1' && event.command === 'get_state' && !started) {
      if (!req) return {}
      const selected = obj(obj(event.data).model)
      if (!selected.id || selected.id === 'unknown') throw new ProviderError('auth')
      if (req.images?.length && Array.isArray(selected.input) && !selected.input.includes('image'))
        throw new ProviderError('unsupported')
      if (
        req.model !== 'default' &&
        req.model !== selected.id &&
        req.model !== selected.provider + '/' + String(selected.id)
      )
        throw new ProviderError('unsupported')
      started = true
      p.send({
        id: '2',
        type: 'prompt',
        message: nativePrompt(req),
        images: req.images?.map((img) => ({ type: 'image', ...img })),
      })
    }
    if (!started || !req) continue
    if (event.type === 'message_update') {
      const part = obj(event.assistantMessageEvent)
      if (part.type === 'text_delta') result.append(part.delta)
      else if (part.type === 'thinking_delta') result.reasoning(part.delta)
    }
    if (event.type === 'message_end') {
      const msg = obj(event.message)
      if (
        msg.role === 'user' &&
        req.images?.length &&
        rows(msg.content).filter((c) => c.type === 'image').length !== req.images.length
      )
        throw new ProviderError('unsupported')
      if (msg.role === 'assistant') {
        if (msg.stopReason === 'length') throw new ProviderError('truncated')
        if (msg.stopReason !== 'stop') throw new ProviderError('incomplete')
        const usage = obj(msg.usage)
        result.fallback(
          rows(msg.content)
            .filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join(''),
        )
        result.counts(
          totalTokens(usage.input, usage.cacheRead, usage.cacheWrite),
          usage.output,
          obj(usage.cost).total,
          { cachedInput: usage.cacheRead },
        )
        finished = true
      }
    }
    if (event.type === 'agent_end') {
      if (!finished || event.error) throw new ProviderError('incomplete')
      return result.finish(req.model)
    }
  }
  throw new ProviderError('incomplete')
}
