import type { GenerationOptions } from './types.ts'
import {
  ProviderError,
  Result,
  imageURL,
  jsonResponse,
  obj,
  parse,
  rows,
  textChunks,
  totalTokens,
} from './protocol.ts'
import type { Connection, Input, ObjectMap } from './protocol.ts'

function remote(connection: Connection, request: Input) {
  const { provider, model, system, prompt, images = [], maxTokens = 8192, reasoning } = request
  const headers = new Headers({ Accept: 'text/event-stream', 'Content-Type': 'application/json' })
  const key = connection.apiKey
  let path: string
  let payload: ObjectMap

  if (provider === 'anthropic') {
    path = '/messages'
    headers.set('x-api-key', key!)
    headers.set('anthropic-version', '2023-06-01')
    payload = {
      model,
      stream: true,
      max_tokens: maxTokens,
      system,
      messages: [
        {
          role: 'user',
          content: [
            ...images.map(({ mimeType: media_type, data }) => ({
              type: 'image',
              source: { type: 'base64', media_type, data },
            })),
            { type: 'text', text: prompt },
          ],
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
        { role: 'user', parts: [...images.map((inlineData) => ({ inlineData })), { text: prompt }] },
      ],
      generationConfig: {
        maxOutputTokens: maxTokens,
        ...(reasoning ? { thinkingConfig: { thinkingLevel: reasoning.toUpperCase() } } : {}),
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
            { type: 'input_text', text: prompt },
            ...images.map((image) => ({ type: 'input_image', image_url: imageURL(image), detail: 'auto' })),
          ],
        },
      ],
      ...(reasoning ? { reasoning: { effort: reasoning } } : {}),
    }
  } else {
    path = '/chat/completions'
    if (key) headers.set('Authorization', 'Bearer ' + key)
    const content =
      images.length === 0
        ? prompt
        : [
            { type: 'text', text: prompt },
            ...images.map((image) => ({ type: 'image_url', image_url: { url: imageURL(image) } })),
          ]
    payload = {
      model,
      stream: true,
      max_tokens: maxTokens,
      stream_options: { include_usage: true },
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content }],
      ...(provider === 'openrouter'
        ? { provider: { allow_fallbacks: false }, ...(reasoning ? { reasoning: { effort: reasoning } } : {}) }
        : {}),
    }
  }
  return { url: connection.baseURL! + path, headers, body: JSON.stringify(payload) }
}

// Preserve UTF-8, multiline data and CR/LF across arbitrary transport boundaries.
async function* events(response: Response) {
  let tail = ''
  let cursor = 0
  let data: string[] = []
  for await (const chunk of textChunks(response)) {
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
  if (tail.endsWith('\r') && tail.length === 1 && data.length) yield data.join('\n')
}

function assertStop(value: unknown, expected: string) {
  if (value !== expected) throw new ProviderError('incomplete')
}

function openaiResponse(event: ObjectMap, result: Result) {
  assertStop(event.status, 'completed')
  const usage = obj(event.usage)
  result.counts(usage.input_tokens, usage.output_tokens)
  for (const item of rows(event.output)) {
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

export async function generateHttp(connection: Connection, request: Input, opts: GenerationOptions) {
  const { url, headers, body } = remote(connection, request)
  const response = await fetch(url, { method: 'POST', headers, body, redirect: 'error', signal: opts.signal })
  const result = new Result(opts)
  const { provider, model } = request
  const streaming = response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
  const chunks = streaming ? events(response) : [JSON.stringify(await jsonResponse(response))]
  let finished = false
  let reason: unknown

  for await (const raw of chunks) {
    if (raw === '[DONE]') {
      if (provider === 'openrouter' || provider === 'compatible') {
        assertStop(reason, 'stop')
        finished = true
      }
      break
    }
    const event = parse(raw)
    if (event.error || event.type === 'error') throw new ProviderError('refused')
    if (provider === 'openai') {
      if (event.type === 'response.output_text.delta') result.append(event.delta)
      if (event.type === 'response.failed' || event.type === 'response.incomplete')
        throw new ProviderError('incomplete')
      if (!streaming || event.type === 'response.completed') {
        openaiResponse(streaming ? obj(event.response) : event, result)
        finished = true
        break
      }
    } else if (provider === 'anthropic') {
      const usage = obj(event.type === 'message_start' ? obj(event.message).usage : event.usage)
      result.counts(
        totalTokens(usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens),
        usage.output_tokens,
      )
      if (event.type === 'content_block_delta' && obj(event.delta).type === 'text_delta')
        result.append(obj(event.delta).text)
      if (event.type === 'message_delta') reason = obj(event.delta).stop_reason ?? reason
      if (!streaming) {
        reason = event.stop_reason
        for (const chunk of rows(event.content)) if (chunk.type === 'text') result.append(chunk.text)
      }
      if (!streaming || event.type === 'message_stop') {
        assertStop(reason, 'end_turn')
        finished = true
        break
      }
    } else if (provider === 'gemini') {
      const candidate = rows(event.candidates)[0]
      if (obj(event.promptFeedback).blockReason) throw new ProviderError('refused')
      const usage = obj(event.usageMetadata)
      result.counts(
        totalTokens(usage.promptTokenCount, usage.toolUsePromptTokenCount),
        totalTokens(usage.candidatesTokenCount, usage.thoughtsTokenCount),
      )
      if (candidate) {
        for (const part of rows(obj(candidate.content).parts)) if (!part.thought) result.append(part.text)
        if (candidate.finishReason) {
          assertStop(candidate.finishReason, 'STOP')
          finished = true
        }
      }
    } else {
      const usage = obj(event.usage)
      result.counts(usage.prompt_tokens, usage.completion_tokens, usage.cost)
      const choice = rows(event.choices)[0]
      if (choice) {
        if (choice.error) throw new ProviderError('refused')
        result.append(obj(streaming ? choice.delta : choice.message).content)
        if (choice.finish_reason) {
          assertStop(choice.finish_reason, 'stop')
          reason = choice.finish_reason
          if (!streaming) finished = true
        }
      }
    }
  }
  if (!finished) throw new ProviderError('incomplete')
  return result.finish(model)
}
