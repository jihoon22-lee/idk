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
