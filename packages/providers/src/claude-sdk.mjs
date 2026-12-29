// Invoked only as an owned child by @idk/providers. Resolve the user's SDK here
// so its code cannot inherit idk's server configuration or the runner connection.
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [directory, binary, model, effort] = process.argv.slice(2)
const stream = createInterface({ input: process.stdin, crlfDelay: Infinity })
const input = stream[Symbol.asyncIterator]()
/** @param {unknown} event */
const write = (event) => process.stdout.write(JSON.stringify(event) + '\n')
const controller = new AbortController()
process.once('SIGTERM', () => controller.abort())
let run
try {
  const home = process.cwd()
  Object.assign(process.env, {
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    XDG_CACHE_HOME: join(home, 'cache'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  })
  const initLine = await input.next()
  if (initLine.done || typeof initLine.value !== 'string') throw Error()
  const init = JSON.parse(initLine.value)
  const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  if (
    pkg.name !== '@anthropic-ai/claude-agent-sdk' ||
    init.type !== 'control_request' ||
    init.request?.subtype !== 'initialize'
  )
    throw Error()
  const sdk = await import(pathToFileURL(join(directory, 'sdk.mjs')).href)
  async function* prompt() {
    const line = await input.next()
    if (line.done || !model || !process.env.ANTHROPIC_API_KEY) return
    const message = JSON.parse(line.value)
    if (message.type !== 'user' || message.message?.role !== 'user') throw Error()
    yield { ...message, session_id: '' }
  }
  run = sdk.query({
    prompt: prompt(),
    options: {
      abortController: controller,
      cwd: home,
      env: { ...process.env },
      pathToClaudeCodeExecutable: binary,
      ...(model && model !== 'default' ? { model } : {}),
      ...(effort ? { effort } : {}),
      persistSession: false,
      settingSources: [],
      plugins: [],
      tools: [],
      mcpServers: {},
      strictMcpConfig: true,
      maxTurns: 1,
      permissionMode: 'dontAsk',
      includePartialMessages: true,
      extraArgs: { restricted: null, 'safe-mode': null },
      canUseTool: async () => ({ behavior: 'deny', message: 'Tools disabled' }),
    },
  })
  await run.initializationResult()
  write({
    type: 'control_response',
    response: { request_id: init.request_id, subtype: 'success', version: pkg.version },
  })
  if (model) {
    for await (const event of run) {
      if (event.type === 'stream_event' && event.event?.delta?.type === 'text_delta') {
        write({ type: event.type, event: { delta: { type: 'text_delta', text: event.event.delta.text } } })
      }
      if (event.type === 'result') {
        const { type, is_error, subtype, stop_reason, usage, total_cost_usd, result } = event
        write({ type, is_error, subtype, stop_reason, usage, total_cost_usd, result })
        break
      }
    }
  }
} catch {
  // Never forward SDK error bodies, which can contain the user's request or account information.
  write({ type: 'result', subtype: 'error', is_error: true })
  process.exitCode = 1
} finally {
  stream.close()
  run?.close()
  process.stdin.pause()
}
