import { RELEASE } from '@idk/contracts'
import type { ProcessChannel } from './child.ts'
import type { GenerationOptions } from './types.ts'
import { ProviderError, Result, obj, rows, nativePrompt, type Input, type ObjectMap } from './protocol.ts'

export const ompArgs = [
  'acp',
  '--no-tools',
  '--offline',
  '--no-prewalk',
  '--no-judge',
  '--no-spotlight',
  '--no-session',
  '--no-title',
  '--no-context-files',
  '--no-extensions',
  '--no-skills',
]

export async function acp(p: ProcessChannel, opts: GenerationOptions, req?: Input) {
  const result = new Result(opts)
  let sid: string | undefined
  let expected = 0
  const send = (id: number, method: string, params: ObjectMap) => {
    expected = id
    p.send({ jsonrpc: '2.0', id, method, params })
  }
  const prompt = () => {
    send(4, 'session/prompt', {
      sessionId: sid,
      prompt: [
        { type: 'text', text: nativePrompt(req!) },
        ...(req!.images ?? []).map((i) => ({ type: 'image', ...i })),
      ],
    })
  }
  send(1, 'initialize', {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: 'idk', version: RELEASE },
  })
  for await (const message of p.messages()) {
    const { method, id } = message
    const value = obj(message.result)
    const params = obj(message.params)
    if (message.error) throw new ProviderError('refused')
    if (method && id !== undefined) {
      // Do not expose filesystem or terminal APIs. Never implicitly grant permissions.
      if (method === 'session/request_permission')
        p.send({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } })
      else p.send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Not available' } })
      continue
    }
    if (!method && id !== expected) throw new ProviderError('protocol')
    if (id === 1) {
      if (value.protocolVersion !== 1) throw new ProviderError('protocol')
      if (!req) return { version: obj(value.agentInfo).version }
      if (req.images?.length && obj(obj(value.agentCapabilities).promptCapabilities).image !== true)
        throw new ProviderError('unsupported')
      send(2, 'session/new', { cwd: p.cwd, mcpServers: [] })
    } else if (req && id === 2) {
      if (typeof value.sessionId !== 'string' || !value.sessionId) throw new ProviderError('protocol')
      sid = value.sessionId
      if (req.model === 'default') {
        prompt()
        continue
      }
      const config = rows(value.configOptions).find((o) => o.category === 'model' || o.id === 'model')
      if (config) {
        const found = rows(config.options).some(
          (o) => o.value === req.model || rows(o.options).some((s) => s.value === req.model),
        )
        if (!found) throw new ProviderError('unsupported')
        if (config.currentValue === req.model) prompt()
        else send(3, 'session/set_config_option', { sessionId: sid, configId: config.id, value: req.model })
      } else {
        const models = obj(value.models)
        if (!rows(models.availableModels).some((m) => m.modelId === req.model))
          throw new ProviderError('unsupported')
        if (models.currentModelId === req.model) prompt()
        else send(3, 'session/set_model', { sessionId: sid, modelId: req.model })
      }
    } else if (req && sid && id === 3) {
      const selected = rows(value.configOptions).find((o) => o.category === 'model' || o.id === 'model')
      if (selected && selected.currentValue !== req.model) throw new ProviderError('unsupported')
      prompt()
    } else if (req && sid && method === 'session/update' && params.sessionId === sid) {
      const update = obj(params.update)
      if (update.sessionUpdate === 'agent_message_chunk' && obj(update.content).type === 'text') {
        result.append(obj(update.content).text)
      }
      if (update.sessionUpdate === 'agent_thought_chunk' && obj(update.content).type === 'text') {
        result.reasoning(obj(update.content).text)
      }
      if (update.sessionUpdate === 'usage_update') {
        const cost = obj(update.cost)
        if (cost.currency === 'USD') result.counts(undefined, undefined, cost.amount)
      }
    } else if (req && sid && id === 4) {
      if (value.stopReason === 'max_tokens') throw new ProviderError('truncated')
      if (value.stopReason !== 'end_turn') throw new ProviderError('incomplete')
      const usage = obj(value.usage)
      result.counts(usage.inputTokens, usage.outputTokens)
      return result.finish(req.model)
    }
  }
  throw new ProviderError('incomplete')
}
