import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RELEASE } from '@idk/contracts'
import {
  configFromEnv,
  generate,
  listProviders,
  probe,
  type ProviderConfig,
  type ProviderId,
} from '../src/index.ts'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const acpAgent = `
const { createInterface } = require('node:readline')
const send = r => console.log(JSON.stringify({jsonrpc:'2.0', ...r}))
const line = createInterface({input:process.stdin})
const sessionId='test'
let modelSet=false
line.on('line',raw=>{
  const {id,method,params}=JSON.parse(raw)
  const reply=result=>send({id,result})
  if(method==='initialize')reply({protocolVersion:1,agentInfo:{version:'0.1.1'}})
  if(method==='session/new')reply({sessionId,configOptions:[{id:'model',category:'model',type:'select',currentValue:'other',options:[{value:'m'}]}]})
  if(method==='session/set_config_option'){
    if(params.value!=='m'||params.sessionId!==sessionId)process.exit(1)
    modelSet=true
    reply({configOptions:[{id:'model',currentValue:'m'}]})
  }
  if(method==='session/prompt'){
    if(!modelSet||params.sessionId!==sessionId)process.exit(1)
    const update=(sessionId,text)=>send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
    update('unrelated','discard')
    update(sessionId,params.prompt[0].text)
    reply({stopReason:'end_turn',usage:{inputTokens:1,outputTokens:2}})
  }
})
`

function fixture(
  binary: string,
  id: ProviderId,
  args: string[] = [],
  env: NodeJS.ProcessEnv = {},
): ProviderConfig {
  return { connections: { [id]: { models: ['m'], binary, args, env } }, timeoutMs: 6000 }
}

test('generic ACP chooses server model and suppresses updates from another session', async () => {
  const cfg = fixture(process.execPath, 'acp', ['-e', acpAgent])
  const ready = await probe(cfg, 'acp')
  assert.deepEqual(ready, { id: 'acp', available: true, status: 'handshake', version: '0.1.1' })
  let text = ''
  const output = await generate(
    cfg,
    { provider: 'acp', model: 'm', prompt: '한글' },
    {
      signal: AbortSignal.timeout(6000),
      onDelta: (d) => {
        text += d
      },
    },
  )
  assert.equal(text, '한글')
  assert.deepEqual(output, { text: '한글', model: 'm', usage: { input: 1, output: 2 } })

  const cached = await generate(
    cfg,
    { provider: 'acp', model: 'm', cachePrefix: '공유 컨텍스트', prompt: '후보 관점' },
    { signal: AbortSignal.timeout(6000) },
  )
  assert.equal(cached.text, '공유 컨텍스트\n\n후보 관점')
})

test('cancelling an active subprocess generation waits for cleanup', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'idk-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const filename = join(folder, 'pending.cjs')
  const script = acpAgent.replace(
    'update(sessionId,params.prompt[0].text)',
    "process.on('SIGTERM',()=>{}); update(sessionId,String(process.pid));return",
  )
  await writeFile(filename, script)
  const stop = new AbortController()
  let pid = 0
  await assert.rejects(
    generate(
      fixture(process.execPath, 'acp', [filename]),
      { provider: 'acp', model: 'm', prompt: 'hello' },
      {
        signal: stop.signal,
        onDelta: (value) => {
          pid = Number(value)
          stop.abort()
        },
      },
    ),
    { code: 'cancelled' },
  )
  assert.ok(Number.isInteger(pid) && pid > 1)
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('a duplicate ACP model acknowledgement fails closed before replaying a prompt', async () => {
  const duplicate = acpAgent.replace(
    "reply({configOptions:[{id:'model',currentValue:'m'}]})",
    "reply({configOptions:[{id:'model',currentValue:'m'}]}); reply({})",
  )
  await assert.rejects(
    generate(
      fixture(process.execPath, 'acp', ['-e', duplicate]),
      { provider: 'acp', prompt: 'a single prompt' },
      { signal: AbortSignal.timeout(6000) },
    ),
    { code: 'protocol' },
  )
})

test('no permission answer grants client access to files or shell commands', async () => {
  const stub = acpAgent
    .replace(
      'update(sessionId,params.prompt[0].text)',
      `send({id:50,method:'session/request_permission',params:{sessionId}});return`,
    )
    .replace(
      'const {id,method,params}=JSON.parse(raw)',
      `const {id,method,params,result}=JSON.parse(raw)
      if(id===50){
        if(result?.outcome?.outcome!=='cancelled')process.exit(1)
        send({id:4,result:{stopReason:'cancelled'}})
        return
      }`,
    )
  await assert.rejects(
    generate(
      fixture(process.execPath, 'acp', ['-e', stub]),
      { provider: 'acp', model: 'm', prompt: 'hello' },
      {
        signal: AbortSignal.timeout(6000),
      },
    ),
    { code: 'incomplete' },
  )
})

test('probe catches missing binary, timeout and invalid JSON without exposing diagnostics', async () => {
  assert.equal((await probe(fixture('/not/a/program', 'acp'), 'acp')).status, 'error')
  const timeout = fixture(process.execPath, 'acp', ['-e', 'process.stdin.resume()'])
  timeout.timeoutMs = 150
  assert.equal((await probe(timeout, 'acp')).detail, 'timeout')
  const invalid = fixture(process.execPath, 'acp', ['-e', 'console.log("{fixture-diagnostics");'])
  const response = await probe(invalid, 'acp')
  assert.equal(response.status, 'error')
  assert.doesNotMatch(JSON.stringify(response), /fixture-diagnostics/)
})

test('optional Claude SDK uses the chosen CLI with its dedicated key and a disposable home', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'idk-optional-sdk-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const env = {
    IDK_HARNESSES: 'claude_sdk',
    IDK_CLAUDE_SDK_DIR: folder,
    IDK_CLAUDE_SDK_BIN: process.execPath,
    IDK_CLAUDE_SDK_MODELS: 'sdk-fixture',
    ANTHROPIC_API_KEY: 'must-not-be-implicitly-used',
    IDK_CLAUDE_API_KEY: 'another-account',
    HOME: '/unrelated-home',
    CLAUDE_CONFIG_DIR: '/user-config',
    DATABASE_URL: 'unrelated-do-not-forward',
  }
  await writeFile(
    join(folder, 'package.json'),
    JSON.stringify({ name: '@anthropic-ai/claude-agent-sdk', version: '1.2.3' }),
  )
  await writeFile(
    join(folder, 'sdk.mjs'),
    `
    import assert from 'node:assert/strict'
    export function query({prompt,options:o}){
      assert.equal(o.env.HOME,process.cwd())
      assert.equal(o.env.CLAUDE_CONFIG_DIR,process.cwd()+'/.claude')
      assert.equal(o.env.DATABASE_URL,undefined)
      assert.equal(o.permissionMode,'dontAsk')
      assert.equal(o.maxTurns,1)
      assert.equal(o.persistSession,false)
      assert.equal(o.strictMcpConfig,true)
      assert.deepEqual(o.tools,[])
      assert.deepEqual(o.settingSources,[])
      assert.equal(o.pathToClaudeCodeExecutable, process.execPath)
      return {
        async initializationResult(){
          assert.equal(o.env.ANTHROPIC_API_KEY, o.model ? 'fixture-only-key' : undefined)
          assert.equal((await o.canUseTool('shell')).behavior,'deny')
        },
        async *[Symbol.asyncIterator](){
          assert.equal(o.model,'sdk-fixture')
          assert.equal(o.effort,'high')
          for await(const p of prompt){
            assert.equal(p.message.content[0].type,'image')
            assert.equal(p.message.content[1].text,'질문')
            yield {type:'stream_event',event:{delta:{type:'text_delta',text:'답변'}}}
            yield {type:'result',result:'답변',subtype:'success',stop_reason:'end_turn',usage:{input_tokens:5,output_tokens:2}}
          }
        },
        close(){}
      }
    }
  `,
  )
  assert.equal(configFromEnv(env).connections.claude_sdk, undefined)
  const cfg = configFromEnv({ ...env, IDK_CLAUDE_SDK_API_KEY: 'fixture-only-key' })
  const description = JSON.stringify(listProviders(cfg))
  assert.ok(!description.includes(folder) && !description.includes('fixture-only-key'))
  assert.deepEqual(await probe(cfg, 'claude_sdk'), {
    id: 'claude_sdk',
    version: '1.2.3',
    available: true,
    status: 'handshake',
  })
  let answer = ''
  const result = await generate(
    cfg,
    {
      provider: 'claude_sdk',
      model: 'sdk-fixture',
      prompt: '질문',
      reasoning: 'high',
      images: [{ mimeType: 'image/png', data: 'YWJj' }],
    },
    {
      signal: AbortSignal.timeout(15_000),
      onDelta: (chunk) => {
        answer += chunk
      },
    },
  )
  assert.equal(answer, '답변')
  assert.deepEqual(result, { text: '답변', model: 'sdk-fixture', usage: { input: 5, output: 2 } })
})

test('ACP negotiates image capability during initialize handshake and sends RELEASE client version', async () => {
  const imageCapableAgent = `
const { createInterface } = require('node:readline')
const send = r => console.log(JSON.stringify({jsonrpc:'2.0', ...r}))
const line = createInterface({input:process.stdin})
const sessionId='img-session'
line.on('line',raw=>{
  const {id,method,params}=JSON.parse(raw)
  const reply=result=>send({id,result})
  if(method==='initialize'){
    if(params.clientInfo?.version!==${JSON.stringify(RELEASE)})process.exit(2)
    reply({protocolVersion:1,agentInfo:{version:'0.2.0'},agentCapabilities:{promptCapabilities:{image:true}}})
  }
  if(method==='session/new')reply({sessionId,configOptions:[{id:'model',category:'model',type:'select',currentValue:'m',options:[{value:'m'}]}]})
  if(method==='session/prompt'){
    const imgBlock=params.prompt.find(p=>p.type==='image')
    if(!imgBlock||imgBlock.mimeType!=='image/png'||imgBlock.data!=='aGVsbG8=')process.exit(3)
    send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'이미지 분석'}}}})
    send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'이미지 확인'}}}})
    reply({stopReason:'end_turn',usage:{inputTokens:3,outputTokens:4}})
  }
})
`
  let thought = ''
  const ok = await generate(
    fixture(process.execPath, 'acp', ['-e', imageCapableAgent]),
    {
      provider: 'acp',
      model: 'm',
      prompt: '설명해줘',
      images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }],
    },
    { signal: AbortSignal.timeout(6000), onReasoningDelta: (d) => (thought += d) },
  )
  assert.equal(thought, '이미지 분석')
  assert.deepEqual(ok, { text: '이미지 확인', model: 'm', usage: { input: 3, output: 4 } })

  // Server without promptCapabilities.image: true fails cleanly with unsupported before session/new
  const noImageAgent = `
const { createInterface } = require('node:readline')
const send = r => console.log(JSON.stringify({jsonrpc:'2.0', ...r}))
const line = createInterface({input:process.stdin})
line.on('line',raw=>{
  const {id,method}=JSON.parse(raw)
  if(method==='initialize')send({id,result:{protocolVersion:1,agentInfo:{version:'0.2.0'},agentCapabilities:{promptCapabilities:{image:false}}}})
  else process.exit(4)
})
`
  await assert.rejects(
    generate(
      fixture(process.execPath, 'acp', ['-e', noImageAgent]),
      {
        provider: 'acp',
        model: 'm',
        prompt: '설명해줘',
        images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }],
      },
      { signal: AbortSignal.timeout(6000) },
    ),
    { code: 'unsupported' },
  )
})

async function mockHarnessBinary(folder: string, name: string, script: string): Promise<string> {
  const bin = join(folder, name)
  const sh = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"
  await writeFile(bin, `#!/bin/sh\nexec ${sh(process.execPath)} -e ${sh(script)} -- "$@"\n`, {
    mode: 0o755,
  })
  return bin
}

test('codex mock transport streams JSONL deltas, tracks usage, and refuses server RPCs', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'idk-codex-mock-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const script = `
const { createInterface } = require('node:readline')
const args = process.argv.slice(1)
if (args[0] !== 'app-server' || !args.includes('shell_tool') || !args.includes('web_search="disabled"')) process.exit(10)
const send = (m) => console.log(JSON.stringify(m))
const rl = createInterface({ input: process.stdin })
rl.on('line', (raw) => {
  const msg = JSON.parse(raw)
  if (msg.method === 'initialize') {
    if (msg.params?.clientInfo?.version !== ${JSON.stringify(RELEASE)}) process.exit(11)
    send({ id: msg.id, result: { userAgent: 'codex/0.12.4' } })
  } else if (msg.method === 'thread/start') {
    if (msg.params?.sandbox !== 'read-only' || msg.params?.approvalPolicy !== 'never') process.exit(12)
    if (msg.params?.model !== 'gpt-5-codex' || msg.params?.developerInstructions !== '시스템 지침') process.exit(13)
    send({ id: msg.id, result: { thread: { id: 'thr_1' } } })
  } else if (msg.method === 'turn/start') {
    if (msg.params?.threadId !== 'thr_1' || msg.params?.effort !== 'high') process.exit(14)
    send({ id: msg.id, result: { turn: { id: 'turn_1' } } })
    if (msg.params.input?.[0]?.text === 'TRIGGER_RPC') {
      send({ id: 99, method: 'shell/exec', params: { cmd: 'id' } })
      return
    }
    send({ method: 'item/reasoning/delta', params: { threadId: 'thr_1', turnId: 'turn_1', delta: '생각' } })
    send({ method: 'item/agentMessage/delta', params: { threadId: 'thr_1', turnId: 'turn_1', delta: '안녕 ' } })
    send({ method: 'item/agentMessage/delta', params: { threadId: 'thr_1', turnId: 'turn_1', delta: '코덱스' } })
    send({ method: 'item/completed', params: { threadId: 'thr_1', turnId: 'turn_1', item: { type: 'agentMessage', text: '안녕 코덱스' } } })
    send({ method: 'thread/tokenUsage/updated', params: { threadId: 'thr_1', turnId: 'turn_1', tokenUsage: { total: { inputTokens: 12, outputTokens: 5 } } } })
    send({ method: 'turn/completed', params: { threadId: 'thr_1', turnId: 'turn_1', turn: { id: 'turn_1', status: 'completed' } } })
  }
})
`
  const binary = await mockHarnessBinary(folder, 'codex', script)
  const cfg: ProviderConfig = {
    connections: { codex: { models: ['gpt-5-codex'], binary, env: { PATH: process.env.PATH } } },
    timeoutMs: 8000,
  }
  assert.deepEqual(await probe(cfg, 'codex'), {
    id: 'codex',
    available: true,
    status: 'handshake',
    version: '0.12.4',
  })
  const chunks: string[] = []
  const output = await generate(
    cfg,
    {
      provider: 'codex',
      model: 'gpt-5-codex',
      system: '시스템 지침',
      prompt: '인사해줘',
      reasoning: 'high',
    },
    { signal: AbortSignal.timeout(8000), onDelta: (d) => chunks.push(d) },
  )
  assert.deepEqual(chunks, ['안녕 ', '코덱스'])
  assert.deepEqual(output, { text: '안녕 코덱스', model: 'gpt-5-codex', usage: { input: 12, output: 5 } })

  await assert.rejects(
    generate(
      cfg,
      {
        provider: 'codex',
        model: 'gpt-5-codex',
        system: '시스템 지침',
        prompt: 'TRIGGER_RPC',
        reasoning: 'high',
      },
      { signal: AbortSignal.timeout(8000) },
    ),
    { code: 'refused' },
  )
})

test('claude mock transport streams thinking and text deltas with cost and cached usage', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'idk-claude-mock-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const script = `
const { createInterface } = require('node:readline')
const args = process.argv.slice(1)
if (!args.includes('-p') || !args.includes('--strict-mcp-config') || !args.includes('--restricted') || !args.includes('--safe-mode')) process.exit(20)
const send = (m) => console.log(JSON.stringify(m))
const rl = createInterface({ input: process.stdin })
rl.on('line', (raw) => {
  const msg = JSON.parse(raw)
  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
    send({ type: 'control_response', response: { request_id: msg.request_id, subtype: 'success', version: '2.1.3' } })
  } else if (msg.type === 'user') {
    const modelIdx = args.indexOf('--model')
    const effortIdx = args.indexOf('--effort')
    if (modelIdx < 0 || args[modelIdx + 1] !== 'claude-sonnet-4-6') process.exit(21)
    if (effortIdx < 0 || args[effortIdx + 1] !== 'medium') process.exit(22)
    send({ type: 'stream_event', event: { delta: { type: 'thinking_delta', thinking: '추론 단계' } } })
    send({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '클로드 ' } } })
    send({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '응답' } } })
    send({
      type: 'result',
      subtype: 'success',
      stop_reason: 'end_turn',
      result: '클로드 응답',
      total_cost_usd: 0.0025,
      usage: { input_tokens: 10, cache_read_input_tokens: 4, cache_creation_input_tokens: 2, output_tokens: 7 },
    })
  }
})
`
  const binary = await mockHarnessBinary(folder, 'claude', script)
  const cfg: ProviderConfig = {
    connections: { claude: { models: ['claude-sonnet-4-6'], binary, env: { PATH: process.env.PATH } } },
    timeoutMs: 8000,
  }
  assert.deepEqual(await probe(cfg, 'claude'), {
    id: 'claude',
    available: true,
    status: 'handshake',
    version: '2.1.3',
  })
  const chunks: string[] = []
  let reasoning = ''
  const output = await generate(
    cfg,
    { provider: 'claude', model: 'claude-sonnet-4-6', prompt: '요약해줘', reasoning: 'medium' },
    {
      signal: AbortSignal.timeout(8000),
      onDelta: (d) => chunks.push(d),
      onReasoningDelta: (r) => (reasoning += r),
    },
  )
  assert.deepEqual(chunks, ['클로드 ', '응답'])
  assert.equal(reasoning, '추론 단계')
  assert.deepEqual(output, {
    text: '클로드 응답',
    model: 'claude-sonnet-4-6',
    usage: { input: 16, output: 7, costUsd: 0.0025, cachedInput: 4 },
  })
})

test('pi mock transport streams RPC events with reasoning, cached usage, and cost', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'idk-pi-mock-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const script = `
const { createInterface } = require('node:readline')
const args = process.argv.slice(1)
if (args[0] !== '--mode' || args[1] !== 'rpc' || !args.includes('--no-tools') || !args.includes('--offline')) process.exit(30)
const send = (m) => console.log(JSON.stringify(m))
const rl = createInterface({ input: process.stdin })
rl.on('line', (raw) => {
  const msg = JSON.parse(raw)
  if (msg.type === 'get_state') {
    send({
      type: 'response',
      id: msg.id,
      command: 'get_state',
      success: true,
      data: { model: { id: 'gpt-4.1-mini', provider: 'openai', input: ['text', 'image'] } },
    })
  } else if (msg.type === 'prompt') {
    const modelIdx = args.indexOf('--model')
    const thinkIdx = args.indexOf('--thinking')
    if (modelIdx < 0 || args[modelIdx + 1] !== 'openai/gpt-4.1-mini') process.exit(31)
    if (thinkIdx < 0 || args[thinkIdx + 1] !== 'low') process.exit(32)
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '파이 추론' } })
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '파이 ' } })
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '완료' } })
    send({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'stop',
        content: [{ type: 'text', text: '파이 완료' }],
        usage: { input: 20, cacheRead: 5, cacheWrite: 3, output: 9, cost: { total: 0.0031 } },
      },
    })
    send({ type: 'agent_end' })
  }
})
`
  const binary = await mockHarnessBinary(folder, 'pi', script)
  const cfg: ProviderConfig = {
    connections: { pi: { models: ['openai/gpt-4.1-mini'], binary, env: { PATH: process.env.PATH } } },
    timeoutMs: 8000,
  }
  assert.deepEqual(await probe(cfg, 'pi'), { id: 'pi', available: true, status: 'handshake' })
  const chunks: string[] = []
  let reasoning = ''
  const output = await generate(
    cfg,
    { provider: 'pi', model: 'openai/gpt-4.1-mini', prompt: '테스트', reasoning: 'low' },
    {
      signal: AbortSignal.timeout(8000),
      onDelta: (d) => chunks.push(d),
      onReasoningDelta: (r) => (reasoning += r),
    },
  )
  assert.deepEqual(chunks, ['파이 ', '완료'])
  assert.equal(reasoning, '파이 추론')
  assert.deepEqual(output, {
    text: '파이 완료',
    model: 'openai/gpt-4.1-mini',
    usage: { input: 28, output: 9, costUsd: 0.0031, cachedInput: 5 },
  })
})

test('omp mock transport streams ACP events with model selection, deltas, usage, and cost', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'idk-omp-mock-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const script = `
const { createInterface } = require('node:readline')
const args = process.argv.slice(1)
if (args[0] !== 'acp' || !args.includes('--no-tools') || !args.includes('--offline')) process.exit(40)
const send = (m) => console.log(JSON.stringify({ jsonrpc: '2.0', ...m }))
const rl = createInterface({ input: process.stdin })
let selected = ''
rl.on('line', (raw) => {
  const { id, method, params } = JSON.parse(raw)
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentInfo: { version: '0.9.2' }, agentCapabilities: { promptCapabilities: { image: true } } } })
  } else if (method === 'session/new') {
    send({ id, result: { sessionId: 'omp_1', models: { availableModels: [{ modelId: 'omp-fast' }], currentModelId: 'other' } } })
  } else if (method === 'session/set_model') {
    if (params.modelId !== 'omp-fast') process.exit(41)
    selected = params.modelId
    send({ id, result: {} })
  } else if (method === 'session/prompt') {
    if (selected !== 'omp-fast') process.exit(42)
    send({ method: 'session/update', params: { sessionId: 'omp_1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'OMP 생각' } } } })
    send({ method: 'session/update', params: { sessionId: 'omp_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OMP ' } } } })
    send({ method: 'session/update', params: { sessionId: 'omp_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '결과' } } } })
    send({ method: 'session/update', params: { sessionId: 'omp_1', update: { sessionUpdate: 'usage_update', cost: { currency: 'USD', amount: 0.0019 } } } })
    send({ id, result: { stopReason: 'end_turn', usage: { inputTokens: 11, outputTokens: 6 } } })
  }
})
`
  const binary = await mockHarnessBinary(folder, 'omp', script)
  const cfg: ProviderConfig = {
    connections: { omp: { models: ['omp-fast'], binary, env: { PATH: process.env.PATH } } },
    timeoutMs: 8000,
  }
  assert.deepEqual(await probe(cfg, 'omp'), {
    id: 'omp',
    available: true,
    status: 'handshake',
    version: '0.9.2',
  })
  const chunks: string[] = []
  let reasoning = ''
  const output = await generate(
    cfg,
    { provider: 'omp', model: 'omp-fast', prompt: '정리해줘' },
    {
      signal: AbortSignal.timeout(8000),
      onDelta: (d) => chunks.push(d),
      onReasoningDelta: (r) => (reasoning += r),
    },
  )
  assert.deepEqual(chunks, ['OMP ', '결과'])
  assert.equal(reasoning, 'OMP 생각')
  assert.deepEqual(output, {
    text: 'OMP 결과',
    model: 'omp-fast',
    usage: { input: 11, output: 6, costUsd: 0.0019 },
  })
})

test('opencode mock transport streams incremental responses, usage, cost, and cleans up on abort', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'idk-opencode-mock-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const script = `
const http = require('node:http')
const args = process.argv.slice(1)
if (args.join(' ') !== 'serve --hostname 127.0.0.1 --port 0') process.exit(50)
const pw = process.env.OPENCODE_SERVER_PASSWORD
const expectedAuth = 'Basic ' + Buffer.from('opencode:' + pw).toString('base64')
const cfg = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}')
if (cfg.permission?.['*'] !== 'deny') process.exit(51)
let session = null
let polls = 0
let hangMode = false
const server = http.createServer((req, res) => {
  if (req.headers.authorization !== expectedAuth) {
    res.writeHead(401).end()
    return
  }
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
    const json = (code, data) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.method === 'GET' && req.url === '/api/info') return json(200, { version: '2.4.0' })
    if (req.method === 'POST' && req.url === '/api/session') {
      session = { id: 'ses_mock1', permissions: body.permissions, location: body.location }
      return json(200, session)
    }
    if (req.method === 'POST' && req.url === '/api/session/ses_mock1/prompt') {
      hangMode = body.text === 'HOLD_OPEN'
      if (hangMode) process.on('SIGTERM', () => {})
      return json(200, { id: 'msg_1', sessionID: 'ses_mock1' })
    }
    if (req.method === 'GET' && req.url === '/api/session/ses_mock1') {
      polls++
      if (hangMode || polls === 1) return json(200, { id: 'ses_mock1', outcome: 'running' })
      return json(200, { id: 'ses_mock1', outcome: 'succeeded', tokens: { input: 14, output: 8 }, cost: 0.0045 })
    }
    if (req.method === 'GET' && req.url === '/api/session/ses_mock1/message') {
      if (hangMode) return json(200, { data: [{ type: 'assistant', content: [{ type: 'text', text: String(process.pid) }] }] })
      if (polls <= 1) return json(200, { data: [{ type: 'assistant', content: [{ type: 'text', text: '오픈 ' }] }] })
      return json(200, { data: [{ type: 'assistant', finish: 'stop', content: [{ type: 'text', text: '오픈 코드' }] }] })
    }
    if (req.method === 'DELETE' && req.url === '/api/session/ses_mock1') {
      res.writeHead(204).end()
      return
    }
    res.writeHead(404).end()
  })
})
server.listen(0, '127.0.0.1', () => {
  const addr = server.address()
  console.log('server listening on http://127.0.0.1:' + addr.port)
})
`
  const binary = await mockHarnessBinary(folder, 'opencode', script)
  const cfg: ProviderConfig = {
    connections: { opencode: { models: ['acme/m1'], binary, env: { PATH: process.env.PATH } } },
    timeoutMs: 10_000,
  }
  assert.deepEqual(await probe(cfg, 'opencode'), {
    id: 'opencode',
    available: true,
    status: 'handshake',
    version: '2.4.0',
  })

  const deltas: string[] = []
  const output = await generate(
    cfg,
    { provider: 'opencode', model: 'acme/m1', prompt: '인사해줘' },
    { signal: AbortSignal.timeout(10_000), onDelta: (d) => deltas.push(d) },
  )
  assert.deepEqual(deltas, ['오픈 ', '코드'])
  assert.deepEqual(output, {
    text: '오픈 코드',
    model: 'acme/m1',
    usage: { input: 14, output: 8, costUsd: 0.0045 },
  })

  const abortCtrl = new AbortController()
  let childPid = 0
  await assert.rejects(
    generate(
      cfg,
      { provider: 'opencode', model: 'acme/m1', prompt: 'HOLD_OPEN' },
      {
        signal: abortCtrl.signal,
        onDelta: (chunk) => {
          childPid = Number(chunk)
          abortCtrl.abort()
        },
      },
    ),
    { code: 'cancelled' },
  )
  assert.ok(Number.isInteger(childPid) && childPid > 1)
  assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' })
})
