import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generate, probe, type ProviderConfig, type ProviderId } from '../src/index.ts'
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
