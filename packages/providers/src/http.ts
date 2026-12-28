import type { Generation, GenerationOptions } from './types.ts'
import { DEFAULT_IDLE_TIMEOUT_MS, DEFAULT_TTFB_TIMEOUT_MS, capabilitiesFor } from './config.ts'
import {
  ProviderError,
  Result,
  combinedPrompt,
  httpError,
  imageURL,
  jsonResponse,
  jsonResponseList,
  obj,
  parse,
  readErrorBody,
  rows,
  structuredErrorCode,
  textChunks,
  totalTokens,
} from './protocol.ts'
import type { Connection, Input, ObjectMap } from './protocol.ts'

export interface HttpTimeouts {
  ttfbTimeoutMs?: number
  idleTimeoutMs?: number
}

const GEMINI_SCHEMA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object'])

function resolveLocalRef(ref: string, root: Record<string, unknown>): Record<string, unknown> | undefined {
  const match = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(ref)
  if (!match) return undefined
  const defs = root[match[1]]
  if (!defs || typeof defs !== 'object' || Array.isArray(defs)) return undefined
  const target = (defs as Record<string, unknown>)[match[2]]
  return target && typeof target === 'object' && !Array.isArray(target)
    ? (target as Record<string, unknown>)
    : undefined
}

/**
 * Sanitize a standard JSON Schema into the OpenAPI 3.0 Schema subset accepted by
 * Gemini's `generationConfig.responseSchema` (strips `additionalProperties`, `$schema`,
 * `$defs`, unsupported validation keywords, and converts nullable/oneOf/const cleanly).
 */
export function sanitizeGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const visit = (
    node: Record<string, unknown>,
    depth: number,
    seenRefs: Set<string>,
  ): Record<string, unknown> => {
    if (depth > 32) return {}
    if (typeof node.$ref === 'string') {
      if (seenRefs.has(node.$ref)) return {}
      const resolved = resolveLocalRef(node.$ref, schema)
      if (resolved) {
        const nextSeen = new Set(seenRefs)
        nextSeen.add(node.$ref)
        return visit(resolved, depth + 1, nextSeen)
      }
    }

    const out: Record<string, unknown> = {}

    if (typeof node.type === 'string') {
      if (GEMINI_SCHEMA_TYPES.has(node.type)) out.type = node.type
    } else if (Array.isArray(node.type)) {
      const types = node.type.filter((t): t is string => typeof t === 'string')
      if (types.includes('null')) out.nullable = true
      const nonNull = types.filter((t) => t !== 'null' && GEMINI_SCHEMA_TYPES.has(t))
      if (nonNull.length === 1) out.type = nonNull[0]
      else if (nonNull.length > 1) out.anyOf = nonNull.map((t) => ({ type: t }))
    }

    if (typeof node.const === 'string') {
      if (!out.type) out.type = 'string'
      out.enum = [node.const]
    }

    for (const key of ['format', 'title', 'description', 'pattern'] as const) {
      if (typeof node[key] === 'string') out[key] = node[key]
    }
    if (typeof node.nullable === 'boolean') out.nullable = node.nullable
    if (Array.isArray(node.enum)) {
      const vals = node.enum.filter((v): v is string => typeof v === 'string')
      if (vals.length) {
        out.enum = vals
        if (!out.type) out.type = 'string'
      }
    }
    for (const key of [
      'minItems',
      'maxItems',
      'minLength',
      'maxLength',
      'minProperties',
      'maxProperties',
      'minimum',
      'maximum',
    ] as const) {
      if (typeof node[key] === 'number' && Number.isFinite(node[key])) out[key] = node[key]
    }
    if (Array.isArray(node.propertyOrdering)) {
      const ordering = node.propertyOrdering.filter((v): v is string => typeof v === 'string')
      if (ordering.length) out.propertyOrdering = ordering
    }

    const union = Array.isArray(node.anyOf) ? node.anyOf : Array.isArray(node.oneOf) ? node.oneOf : undefined
    if (union) {
      let hasNull = false
      const branches: Record<string, unknown>[] = []
      for (const entry of union) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
        const branch = entry as Record<string, unknown>
        if (branch.type === 'null') {
          hasNull = true
          continue
        }
        const sanitized = visit(branch, depth + 1, seenRefs)
        if (Object.keys(sanitized).length) branches.push(sanitized)
      }
      if (hasNull) out.nullable = true
      if (branches.length === 1 && !out.type && !out.anyOf) {
        Object.assign(out, branches[0], hasNull ? { nullable: true } : {})
      } else if (branches.length > 0 && !out.anyOf) {
        out.anyOf = branches
      }
    }

    if (node.items && typeof node.items === 'object' && !Array.isArray(node.items)) {
      out.items = visit(node.items as Record<string, unknown>, depth + 1, seenRefs)
    }

    if (node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties)) {
      const props: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(node.properties as Record<string, unknown>)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          props[k] = visit(v as Record<string, unknown>, depth + 1, seenRefs)
        }
      }
      if (Object.keys(props).length > 0) {
        out.properties = props
        if (Array.isArray(node.required)) {
          const req = node.required.filter(
            (r): r is string => typeof r === 'string' && Object.hasOwn(props, r),
          )
          if (req.length) out.required = req
        }
      }
    }

    return out
  }
  return visit(schema, 0, new Set())
}

function remote(connection: Connection, request: Input, includeStreamOptions: boolean) {
  const {
    provider,
    model,
    system,
    prompt,
    cachePrefix,
    cacheKey,
    schema,
    images = [],
    maxTokens = 8192,
    reasoning,
  } = request
  const caps = capabilitiesFor(provider)
  const userPrompt = combinedPrompt(request)
  const headers = new Headers({ Accept: 'text/event-stream', 'Content-Type': 'application/json' })
  const key = connection.apiKey
  let path: string
  let payload: ObjectMap

  if (provider === 'anthropic') {
    path = '/messages'
    headers.set('x-api-key', key!)
    headers.set('anthropic-version', '2023-06-01')
    const imageBlocks = images.map(({ mimeType: media_type, data }) => ({
      type: 'image',
      source: { type: 'base64', media_type, data },
    }))
    const userContent = cachePrefix
      ? [
          { type: 'text', text: cachePrefix, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: prompt },
          ...imageBlocks,
        ]
      : [...imageBlocks, { type: 'text', text: prompt }]
    payload = {
      model,
      stream: true,
      max_tokens: maxTokens,
      ...(system ? { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] } : {}),
      messages: [
        {
          role: 'user',
          content: userContent,
        },
      ],
      ...(reasoning ? { output_config: { effort: reasoning } } : {}),
    }
  } else if (provider === 'gemini') {
    path = '/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse'
    headers.set('x-goog-api-key', key!)
    payload = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: [
        { role: 'user', parts: [...images.map((inlineData) => ({ inlineData })), { text: userPrompt }] },
      ],
      generationConfig: {
        maxOutputTokens: maxTokens,
        ...(reasoning ? { thinkingConfig: { thinkingLevel: reasoning.toUpperCase() } } : {}),
        ...(schema && caps.structuredOutput
          ? {
              responseMimeType: 'application/json',
              responseSchema: sanitizeGeminiSchema(schema.schema),
            }
          : {}),
      },
    }
  } else if (provider === 'openai') {
    path = '/responses'
    headers.set('Authorization', 'Bearer ' + key!)
    payload = {
      model,
      stream: true,
      store: false,
      max_output_tokens: maxTokens,
      instructions: system,
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: userPrompt },
            ...images.map((image) => ({ type: 'input_image', image_url: imageURL(image), detail: 'auto' })),
          ],
        },
      ],
      ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
      ...(schema && caps.structuredOutput
        ? {
            text: {
              format: {
                type: 'json_schema',
                name: schema.name,
                schema: schema.schema,
                strict: false,
              },
            },
          }
        : {}),
      ...(reasoning ? { reasoning: { effort: reasoning } } : {}),
    }
  } else {
    path = '/chat/completions'
    if (key) headers.set('Authorization', 'Bearer ' + key)
    const content =
      images.length === 0
        ? userPrompt
        : [
            { type: 'text', text: userPrompt },
            ...images.map((image) => ({ type: 'image_url', image_url: { url: imageURL(image) } })),
          ]
    payload = {
      model,
      stream: true,
      max_tokens: maxTokens,
      ...(provider === 'openrouter' || includeStreamOptions
        ? { stream_options: { include_usage: true } }
        : {}),
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content }],
      ...(provider === 'openrouter'
        ? {
            provider: { allow_fallbacks: false },
            ...(reasoning ? { reasoning: { effort: reasoning } } : {}),
            ...(schema && caps.structuredOutput
              ? {
                  response_format: {
                    type: 'json_schema',
                    json_schema: { name: schema.name, schema: schema.schema },
                  },
                }
              : {}),
          }
        : {}),
    }
  }
  return { url: connection.baseURL! + path, headers, body: JSON.stringify(payload) }
}

// Preserve UTF-8, multiline data and CR/LF across arbitrary transport boundaries.
async function* events(response: Response, onChunk?: () => void) {
  let tail = ''
  let cursor = 0
  let data: string[] = []
  for await (const chunk of textChunks(response, undefined, onChunk)) {
    tail += chunk
    let start = 0
    for (let index = cursor; index < tail.length; index++) {
      if (tail[index] !== '\n' && tail[index] !== '\r') continue
      if (tail[index] === '\r' && index + 1 === tail.length) break
      const line = tail.slice(start, index)
      if (tail[index] === '\r' && tail[index + 1] === '\n') index++
      start = index + 1
      if (!line && data.length) {
        yield data.join('\n')
        data = []
      } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    tail = tail.slice(start)
    // Revisit a trailing CR once the next chunk can complete its CRLF pair.
    cursor = tail.length - (tail.endsWith('\r') ? 1 : 0)
    if (tail.length > 8 * 1024 * 1024) throw new ProviderError('limit')
  }
  if (tail) {
    const line = tail.endsWith('\r') ? tail.slice(0, -1) : tail
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (data.length) yield data.join('\n')
}

function assertStop(value: unknown, expected: string) {
  if (value !== expected) throw new ProviderError('incomplete')
}

function openaiResponse(event: ObjectMap, result: Result, emitReasoning: boolean) {
  if (event.status === 'incomplete') {
    const incompleteReason = obj(event.incomplete_details).reason
    if (incompleteReason === 'max_output_tokens') throw new ProviderError('truncated')
    if (incompleteReason === 'content_filter') throw new ProviderError('refused')
    throw new ProviderError('incomplete')
  }
  assertStop(event.status, 'completed')
  const usage = obj(event.usage)
  const inputDetails = obj(usage.input_tokens_details)
  const outputDetails = obj(usage.output_tokens_details)
  result.counts(usage.input_tokens, usage.output_tokens, undefined, {
    cachedInput: inputDetails.cached_tokens,
    reasoningTokens: outputDetails.reasoning_tokens,
  })
  for (const item of rows(event.output)) {
    if (emitReasoning && item.type === 'reasoning') {
      for (const part of rows(item.summary)) if (part.type === 'summary_text') result.reasoning(part.text)
      for (const part of rows(item.content)) if (part.type === 'reasoning_text') result.reasoning(part.text)
    }
    if (item.type !== 'message') continue
    const parts = rows(item.content)
    if (parts.some((part) => part.type === 'refusal')) throw new ProviderError('refused')
    result.fallback(
      parts
        .filter((part) => part.type === 'output_text')
        .map((part) => part.text)
        .join(''),
    )
  }
}

async function attemptHttp(
  connection: Connection,
  request: Input,
  opts: GenerationOptions,
  timeouts: { ttfbTimeoutMs: number; idleTimeoutMs: number },
  includeStreamOptions: boolean,
): Promise<Generation | { retryWithoutStreamOptions: true }> {
  const { url, headers, body } = remote(connection, request, includeStreamOptions)
  const phase = new AbortController()
  let timedOut = false
  let ttfbTimer: NodeJS.Timeout | undefined
  let idleTimer: NodeJS.Timeout | undefined

  const triggerTimeout = () => {
    timedOut = true
    phase.abort()
  }
  const clearTimers = () => {
    clearTimeout(ttfbTimer)
    clearTimeout(idleTimer)
    ttfbTimer = undefined
    idleTimer = undefined
  }
  const armIdle = () => {
    clearTimeout(ttfbTimer)
    ttfbTimer = undefined
    clearTimeout(idleTimer)
    idleTimer = setTimeout(triggerTimeout, timeouts.idleTimeoutMs)
    idleTimer.unref()
  }

  ttfbTimer = setTimeout(triggerTimeout, timeouts.ttfbTimeoutMs)
  ttfbTimer.unref()

  const requestSignal = AbortSignal.any([opts.signal, phase.signal])

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: requestSignal,
    })

    if (!response.ok) {
      const errBody = await readErrorBody(response)
      if (
        request.provider === 'compatible' &&
        includeStreamOptions &&
        response.status === 400 &&
        !structuredErrorCode(errBody)
      ) {
        return { retryWithoutStreamOptions: true }
      }
      throw httpError(response.status, response.headers, errBody)
    }

    const result = new Result(opts)
    const { provider, model } = request
    const streaming = !!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
    let finished = false
    let reason: unknown
    let anthropicInput = 0

    const processEvent = (event: ObjectMap): boolean => {
      if (event.error || event.type === 'error') {
        throw new ProviderError(structuredErrorCode(event) ?? 'refused')
      }
      if (provider === 'openai') {
        if (event.type === 'response.output_text.delta') result.append(event.delta)
        if (
          event.type === 'response.reasoning_summary_text.delta' ||
          event.type === 'response.reasoning_text.delta'
        )
          result.reasoning(event.delta)
        if (event.type === 'response.incomplete') {
          const incompleteReason =
            obj(obj(event.response).incomplete_details).reason ?? obj(event.incomplete_details).reason
          if (incompleteReason === 'max_output_tokens') throw new ProviderError('truncated')
          if (incompleteReason === 'content_filter') throw new ProviderError('refused')
          throw new ProviderError('incomplete')
        }
        if (event.type === 'response.failed') {
          throw new ProviderError(structuredErrorCode(obj(event.response)) ?? 'incomplete')
        }
        if (!streaming || event.type === 'response.completed') {
          openaiResponse(streaming ? obj(event.response) : event, result, !streaming)
          finished = true
          return true
        }
      } else if (provider === 'anthropic') {
        const usage = obj(event.type === 'message_start' ? obj(event.message).usage : event.usage)
        const input = totalTokens(
          usage.input_tokens,
          usage.cache_read_input_tokens,
          usage.cache_creation_input_tokens,
        )
        if (event.type === 'message_delta') {
          result.counts(
            typeof input === 'number' && input > anthropicInput ? input : undefined,
            usage.output_tokens,
            undefined,
            { cachedInput: usage.cache_read_input_tokens },
          )
          if (typeof input === 'number' && input > anthropicInput) anthropicInput = input
          reason = obj(event.delta).stop_reason ?? reason
          if (reason === 'max_tokens') throw new ProviderError('truncated')
          if (reason === 'refusal') throw new ProviderError('refused')
        } else {
          if (typeof input === 'number' && input > anthropicInput) anthropicInput = input
          result.counts(input, usage.output_tokens, undefined, {
            cachedInput: usage.cache_read_input_tokens,
          })
        }
        if (event.type === 'content_block_delta') {
          const delta = obj(event.delta)
          if (delta.type === 'text_delta') result.append(delta.text)
          else if (delta.type === 'thinking_delta') result.reasoning(delta.thinking)
        }
        if (!streaming) {
          reason = event.stop_reason
          for (const chunk of rows(event.content)) {
            if (chunk.type === 'text') result.append(chunk.text)
            else if (chunk.type === 'thinking') result.reasoning(chunk.thinking)
          }
        }
        if (!streaming || event.type === 'message_stop') {
          if (reason === 'max_tokens') throw new ProviderError('truncated')
          if (reason === 'refusal') throw new ProviderError('refused')
          assertStop(reason, 'end_turn')
          finished = true
          return true
        }
      } else if (provider === 'gemini') {
        const candidate = rows(event.candidates)[0]
        if (obj(event.promptFeedback).blockReason) throw new ProviderError('refused')
        const usage = obj(event.usageMetadata)
        result.counts(
          totalTokens(usage.promptTokenCount, usage.toolUsePromptTokenCount),
          totalTokens(usage.candidatesTokenCount, usage.thoughtsTokenCount),
          undefined,
          {
            cachedInput: usage.cachedContentTokenCount,
            reasoningTokens: usage.thoughtsTokenCount,
          },
        )
        if (candidate) {
          for (const part of rows(obj(candidate.content).parts)) {
            if (part.thought) result.reasoning(part.text)
            else result.append(part.text)
          }
          if (candidate.finishReason) {
            if (candidate.finishReason === 'MAX_TOKENS') throw new ProviderError('truncated')
            if (
              typeof candidate.finishReason === 'string' &&
              ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(
                candidate.finishReason,
              )
            )
              throw new ProviderError('refused')
            assertStop(candidate.finishReason, 'STOP')
            finished = true
          }
        }
      } else {
        const usage = obj(event.usage)
        const promptDetails = obj(usage.prompt_tokens_details)
        const completionDetails = obj(usage.completion_tokens_details)
        result.counts(usage.prompt_tokens, usage.completion_tokens, usage.cost, {
          cachedInput: promptDetails.cached_tokens,
          reasoningTokens: completionDetails.reasoning_tokens,
        })
        const choice = rows(event.choices)[0]
        if (choice) {
          if (choice.error) throw new ProviderError(structuredErrorCode(choice) ?? 'refused')
          const msg = obj(streaming ? choice.delta : choice.message)
          result.append(msg.content)
          result.reasoning(msg.reasoning_content ?? msg.reasoning)
          if (choice.finish_reason) {
            if (choice.finish_reason === 'length') throw new ProviderError('truncated')
            if (choice.finish_reason === 'content_filter') throw new ProviderError('refused')
            assertStop(choice.finish_reason, 'stop')
            reason = choice.finish_reason
            finished = true
          }
        }
      }
      return false
    }

    if (streaming) {
      for await (const raw of events(response, armIdle)) {
        if (raw === '[DONE]') {
          if (provider === 'openrouter' || provider === 'compatible') {
            assertStop(reason, 'stop')
            finished = true
          }
          break
        }
        if (processEvent(parse(raw))) break
      }
    } else {
      const items =
        provider === 'gemini'
          ? await jsonResponseList(response, armIdle)
          : [await jsonResponse(response, armIdle)]
      for (const event of items) {
        if (processEvent(event)) break
      }
    }

    if (!finished) throw new ProviderError('incomplete')
    return result.finish(model)
  } catch (e) {
    if (timedOut && !opts.signal.aborted) throw new ProviderError('timeout')
    throw e
  } finally {
    clearTimers()
  }
}

export async function generateHttp(
  connection: Connection,
  request: Input,
  opts: GenerationOptions,
  timeouts?: HttpTimeouts,
): Promise<Generation> {
  const effectiveTimeouts = {
    ttfbTimeoutMs:
      Number.isSafeInteger(timeouts?.ttfbTimeoutMs) && timeouts!.ttfbTimeoutMs! > 0
        ? timeouts!.ttfbTimeoutMs!
        : DEFAULT_TTFB_TIMEOUT_MS,
    idleTimeoutMs:
      Number.isSafeInteger(timeouts?.idleTimeoutMs) && timeouts!.idleTimeoutMs! > 0
        ? timeouts!.idleTimeoutMs!
        : DEFAULT_IDLE_TIMEOUT_MS,
  }
  const includeStreamOptions = connection.streamOptions !== false
  const first = await attemptHttp(connection, request, opts, effectiveTimeouts, includeStreamOptions)
  if ('text' in first) return first
  opts.signal.throwIfAborted()
  const second = await attemptHttp(connection, request, opts, effectiveTimeouts, false)
  if ('text' in second) return second
  throw new ProviderError('refused', 400)
}
