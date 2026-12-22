import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function verifyDelivery(start,postDsh,MockAgent) {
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
  const {spawnSync}=await import('node:child_process')
  const base=process.env.MOSS_TEST_WORKSPACE
  const example=name=>readFileSync(join(base,'examples/v83',name),'utf8')
  const source=example('target.txt').trim(), available=example('available.txt').trim()
  const atlas=part(example('atlas.txt').trim())
  const library=part('【角色固定外貌库】[system-maintained; currently empty]')
  const inputs={version:1,source,available,library,atlas,turn:{mode:'manga','min-images':1,'max-images':1,'allow-fallback':false,style:'anime'}}
  const expected=example('response.txt')
  writeFileSync(join(cwd,'moss_capabilities.json'),readFileSync(join(base,'moss_capabilities.json')))
  let calls=0,path,prior
  MockAgent.prototype.reply = prompt=>{
    const id=prompt.match(/【MOSS 本轮本地输入】turn:([0-9a-f]{64})/)?.[1]
    assert.ok(id)
    assert.ok(prompt.includes('MOSS 直交 v1'))
    calls++
    path=join(cwd,'.moss','turns',id,'response.txt')
    writeFileSync(path,expected)
    const run=spawnSync('python',['-B',join(base,'moss_turn.py'),'check','--publish','--bundle','turn:'+id,'--brief'],
      {cwd,encoding:'utf8',windowsHide:true})
    assert.equal(run.status,0,run.stderr+run.stdout)
    const token=run.stdout.trim().split('\n').at(-1)
    if(calls===1) prior=token
    if(calls===3) writeFileSync(path,expected+' ')
    if(calls===4) return prior
    if(calls===5) return expected
    return token
  }
  const send=(request_id,layout_inputs,over={})=>postDsh(app.base,{stream:request_id==='two',model:'dsh-default',
    messages:[{role:'system',content:available},{role:'user',content:library.text+'\n'+source}],
    dsh_session:{protocol_version:1,client_id:'baibaohui',chat_id:'demo',request_id,action:'generate',target:{floor:1,revision:'a'},
      skill_enabled:true,skill_id:'moss-layout-spec',fixed_message_count:0,fixed_message_types:[],layout_inputs,...over}})

  try {
    const first=await send('one',inputs)
    assert.equal(first.response.status,200,first.text.slice(0,200))
    assert.equal(first.json.choices[0].message.content,expected)
    const chat=app.engine.store.listChats()[0]
    const record=app.engine.store.getRequest(chat.scopeKey,'one')
    assert.equal(record.answer,expected)
    const pending={...record,status:'pending',answer:undefined}
    app.engine.store.putRequest(chat.scopeKey,'one',pending)
    const recovered=await app.engine.tryRecoverDshSession(chat.scopeKey,'one',pending)
    assert.equal(recovered.answer,expected)
    unlinkSync(path)
    const again=await send('one',inputs)
    assert.equal(again.json.choices[0].message.content,expected)
    assert.equal(calls,1)
    const second=await send('two',inputs)
    assert.equal(second.json.choices[0].message.content,expected)
    for (const id of ['tamper','replay','no-receipt']) {
      const bad=await send(id,inputs)
      assert.equal(bad.response.status,502,bad.text.slice(0,200))
      assert.match(bad.text,/layout_delivery_failed|layout_receipt_invalid/)
      assert.ok(!bad.text.includes(expected))
    }
    await assert.rejects(app.engine.tryRecoverDshSession(chat.scopeKey,'one',pending),{code:'layout_delivery_failed'})
  } finally {await app.close()}
}
