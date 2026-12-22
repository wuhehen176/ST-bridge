import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function verifyLayoutInputs(start,postDsh) {
  const {createHash}=await import('node:crypto')
  const {writeFileSync,readFileSync,unlinkSync}=await import('node:fs')
  const digest=text=>createHash('sha256').update(text).digest('hex')
  const part=text=>({text,hash:digest(text)})
  const endpoint={id:'baibaohui',label:'test',taskId:'manga',skillId:'moss-layout-spec',enabled:true}
  const skillFile=process.env.MOSS_TEST_SKILL
  const content=skillFile ? readFileSync(skillFile,'utf8') : 'MOSS Layout test skill'
  const app=await start({skills:{get:async name=>({name,provider:'filesystem',invocation:{userInvocable:true},content})}},
    {clientEndpoints:[endpoint]})
  const cwd=app.engine.config.cwd
  app.engine.config.clientEndpoints[0].cwd=cwd
  app.host.services.workspaceRegistry.list=()=>[{path:cwd,attachSession:async()=>{}}]
  app.host.services.agentPresets.acquireScope=async()=>({key:{},[Symbol.asyncDispose]:async()=>{}})
  writeFileSync(join(cwd,'moss_turn.py'),'# local compiler')
  const config=join(cwd,'moss_capabilities.json')
  const declare=(enabled=true,version=1)=>writeFileSync(config,JSON.stringify({layout_inputs:{enabled,version}}))
  declare()
  const logs=[]
  app.engine.log=line=>logs.push(line)
  const source='原句。 ⟦P1⟧'
  const library=part('【角色固定外貌库】[system-maintained; currently empty]')
  const atlas=part('portrait(1024×1536):\n- 1｜1 格\n  1:F 位置[0,0,100,100]% 宽高比0.67 面积100%；槽位 F S')
  const available='竖版（portrait）：可选 1 套；ID：1\n横版（landscape）：暂无可选版式，本轮不可选此方向。'
  const inputs={version:1,source,available,library,atlas,turn:{mode:'manga','min-images':0,'max-images':1,'allow-fallback':false}}
  const send=(request_id,layout_inputs,over={})=>postDsh(app.base,{model:'dsh-default',
    messages:[{role:'system',content:available},{role:'user',content:library.text+'\n'+source}],
    dsh_session:{protocol_version:1,client_id:'baibaohui',chat_id:'demo',request_id,action:'generate',target:{floor:1,revision:'a'},
      skill_enabled:true,skill_id:'moss-layout-spec',fixed_message_count:0,fixed_message_types:[],layout_inputs,...over}})
  try {
    const first=await send('one',inputs)
    assert.equal(first.response.status,200,first.text)
    const agent=[...app.sessions.values()][0]
    const id=agent.prompts[0].match(/turn:([0-9a-f]{64})/)?.[1]
    assert.ok(id,agent.prompts[0])
    assert.ok(agent.prompts[0].includes('未启用直交'))
    const dir=join(cwd,'.moss','turns',id)
    const manifest=readFileSync(join(dir,'manifest.json'),'utf8')
    assert.equal(digest(manifest),id)
    assert.equal(readFileSync(join(dir,'source.txt'),'utf8'),source)
    const refs={...inputs,atlas:{hash:atlas.hash},library:{hash:library.hash}}
    assert.equal((await send('one',refs)).response.status,200)
    assert.equal(agent.prompts.length,1)
    assert.equal((await send('one',{...refs,turn:{...refs.turn,'max-images':2}})).response.status,409)
    assert.equal((await send('two',refs)).response.status,200)
    assert.ok(!agent.prompts[1].includes(id))
    unlinkSync(join(cwd,'.moss','atlas',atlas.hash,'atlas.txt'))
    const missing=await send('three',refs)
    assert.equal(missing.response.status,409,missing.text)
    assert.match(missing.text,/layout_inputs_required/)
    assert.equal((await send('three',inputs)).response.status,200)
    assert.equal((await send('bad',{...inputs,source:'未标记'})).response.status,400)
    assert.equal((await send('bad-path',{...inputs,turn:{...inputs.turn,source:'../x'}})).response.status,400)
    assert.equal((await send('bad-key',{...inputs,atlas:{hash:'../x'}})).response.status,400)
    assert.equal((await send('bad-action',inputs,{action:'sync_rules'})).response.status,400)
    const {layoutHint}=await import('../lib/layout-inputs.js')
    const params={cwd,scope:{scopeKey:'test',clientId:'baibaohui'},chatId:'demo',target:{floor:1},
      skill:{id:'moss-layout-spec',text:'short skill'},messages:[{role:'user',text:library.text+'\n'+source+'\n'+available}]}
    const hint=(opts={})=>layoutHint(inputs,{...params,...opts})
    assert.match(await hint(),/turn:[a-f0-9]{64}/)
    assert.match(await hint({messages:[]}),/content_mismatch/)
    assert.match(await hint({cwd:undefined}),/workspace_mismatch/)
    const old={skill:{id:'moss-layout-spec',text:'use --bundle'}}
    declare(false)
    assert.match(await hint(old),/unsupported/)
    declare(true,2)
    assert.match(await hint(old),/unsupported/)
    writeFileSync(config,'{')
    assert.match(await hint(old),/unsupported/)
    unlinkSync(config)
    assert.match(await hint(),/unsupported/)
    assert.match(await hint(old),/turn:[a-f0-9]{64}/)
    if (skillFile) assert.match(await hint({skill:{id:'moss-layout-spec',text:content}}),/turn:[a-f0-9]{64}/)
    declare()
    unlinkSync(join(cwd,'moss_turn.py'))
    assert.match(await hint(),/tool_missing/)
    assert.equal((await send('no-payload',undefined)).response.status,200)
    assert.match(agent.prompts.at(-1),/missing_payload/)
    assert.ok(logs.some(line=>line.includes('[layout_inputs] ready')))
    assert.ok(logs.some(line=>line.includes('[layout_inputs] missing_payload')))
  } finally { await app.close() }
}
