import assert from 'node:assert/strict'
import test from 'node:test'
import { start, postDsh, dsh, MockAgent } from './session.fixture.mjs'
import { BridgeStore } from '../lib/store.js'
import { adaptBody } from '../tavern-extension/core.js'

test('dedicated generation refuses missing fixed rules before creating or prompting an Agent', async () => {
  const app = await start({}, { sessionOnStale: 'recreate' })
  try {
    const session = { protocol_version: 1, session_mode: 'dedicated', chat_id: 'dedicated-unsynced',
      request_id: 'missing-rules', action: 'generate', fixed_message_count: 0, fixed_message_types: [] }
    const body = { model: 'dsh-default', messages: [{ role: 'user', content: 'Synthetic target P1' }], dsh_session: session }
    const missing = await postDsh(app.base, body)
    assert.equal(missing.response.status, 409, missing.text)
    assert.equal(missing.json.error.code, 'fixed_rules_required')
    assert.equal(app.sessions.size, 0)
    const stale = await postDsh(app.base, { ...body, dsh_session: { ...session,
      request_id: 'stale-rules', session_id: 'another-scope-session' } })
    assert.equal(stale.response.status, 409, stale.text)
    assert.equal(stale.json.error.code, 'fixed_rules_required')
    assert.equal(app.sessions.size, 0)
    const synced = await postDsh(app.base, { model: 'dsh-default',
      messages: [{ role: 'system', content: 'HOST_CONTRACT' }],
      dsh_session: { ...session, request_id: 'sync-rules', action: 'sync_rules',
        fixed_message_count: 1, fixed_message_types: ['contract'] } })
    assert.equal(synced.response.status, 200, synced.text)
    const generated = await postDsh(app.base, { ...body, dsh_session: { ...session,
      request_id: 'after-sync', session_id: synced.json.dsh_session.session_id } })
    assert.equal(generated.response.status, 200, generated.text)
    assert.equal(app.engine.runtimeFor(generated.json.dsh_session.session_id).fixedRules[0].text, 'HOST_CONTRACT')
  } finally { await app.close() }
})

test('adapter routes sync and generation to the same dedicated scope with automatic chat isolation enabled', async () => {
  const app = await start({}, { clientEndpoints: [{ id: 'baibaohui', label: '柏宝绘', taskId: 'manga', enabled: true }] })
  try {
    const session = { protocol_version: 1, session_mode: 'dedicated', client_id: 'baibaohui',
      chat_id: 'baibai-dedicated:regression', task_id: 'manga' }
    const submit = async (dsh, messages, chatId) => {
      const output = await adaptBody({ url: 'http://localhost:8000/api/backends/chat-completions/generate',
        pageOrigin: 'http://localhost:8000', base: app.base + '/v1', deviceToken: 'test-device',
        resolveEndpoint: async id => ({ id, taskId: 'manga', enabled: true }),
        autoInject: { enabled: true, prefix: 'stb-', overrideChatId: true, clients: ['baibaohui'] }, chatId,
        body: { chat_completion_source: 'custom', custom_url: app.base + '/clients/baibaohui/v1',
          model: 'dsh-default', messages, custom_include_body: JSON.stringify({ dsh_session: { ...session, ...dsh } }) } })
      const body = { ...output.body, ...JSON.parse(output.body.custom_include_body) }
      assert.equal(body.dsh_session.chat_id, session.chat_id)
      return postDsh(app.base, body)
    }
    const synced = await submit({ action: 'sync_rules', request_id: 'adapter-sync',
      fixed_message_count: 1, fixed_message_types: ['contract'] }, [{ role: 'system', content: 'HOST_CONTRACT_position_tag' }], 'chat-one')
    assert.equal(synced.response.status, 200, synced.text)
    const id = synced.json.dsh_session.session_id
    for (const source of ['chat-one', 'chat-two']) {
      const generated = await submit({ action: 'generate', request_id: 'adapter-' + source,
        session_id: id, source_chat_id: source, fixed_message_count: 0, fixed_message_types: [] },
      [{ role: 'user', content: 'Synthetic target P1' }], source)
      assert.equal(generated.response.status, 200, generated.text)
      assert.equal(generated.json.dsh_session.session_id, id)
      assert.equal(app.engine.runtimeFor(id).fixedRules[0].text, 'HOST_CONTRACT_position_tag')
    }
    assert.equal(app.sessions.size, 1)
    assert.equal(app.sessions.get(id).prompts.length, 2)
  } finally { await app.close() }
})

test('dedicated handshake, cross-chat reuse and native task surfaces keep histories isolated',async()=>{
 const app=await start()
 try {
  const session={protocol_version:1,chat_id:'baibai-dedicated:test',request_id:'dedicated-sync',action:'sync_rules',session_mode:'dedicated',fixed_message_count:1,fixed_message_types:['spec']}
  const synced=await postDsh(app.base,{model:'dsh-default',messages:[{role:'system',content:'KEEP_RULES'}],dsh_session:session})
  assert.equal(synced.response.status,200,synced.text)
  assert.deepEqual(synced.json.dsh_session.capabilities,['dedicated-v1'])
  const id=synced.json.dsh_session.session_id,agent=app.sessions.get(id)
  assert.equal(agent.prompts.length,0)
  const anotherTab=await postDsh(app.base,{model:'dsh-default',messages:[{role:'system',content:'KEEP_RULES'}],dsh_session:{...session,request_id:'dedicated-sync-tab2'}})
  assert.equal(anotherTab.response.status,200,anotherTab.text);assert.equal(anotherTab.json.dsh_session.session_id,id)
  const generate=(request,source,body)=>postDsh(app.base,{model:'dsh-default',messages:[{role:'system',content:'CURRENT_WORLD_'+source},{role:'user',content:body}],dsh_session:{...session,session_id:id,request_id:request,action:'generate',fixed_message_count:0,fixed_message_types:[],source_chat_id:source}})
  const a=await generate('dedicated-a','chat-a','STORY_A')
  assert.equal(a.response.status,200,a.text)
  const oldEvents=structuredClone(agent.events)
  const b=await generate('dedicated-b','chat-b','STORY_B')
  assert.equal(b.response.status,200,b.text)
  assert.equal(b.json.dsh_session.session_id,id)
  assert.deepEqual(agent.events.slice(0,oldEvents.length),oldEvents)
  assert.ok(agent.events.some(e=>e.data?.id==='dedicated-a'))
  assert.ok(!agent.session.surface.nodes.some(i=>agent.events[i].data?.id==='dedicated-a'))
  assert.ok(agent.session.surface.nodes.some(i=>agent.events[i].data?.id==='dedicated-b'))
  assert.equal(app.engine.runtimeFor(id).fixedRules[0].text,'KEEP_RULES')
  const repeated=await generate('dedicated-b','chat-b','STORY_B')
  assert.equal(repeated.response.status,200);assert.equal(agent.prompts.length,2)
  const conflicting=await generate('dedicated-b','chat-a','STORY_B')
  assert.equal(conflicting.response.status,409)
 } finally {await app.close()}
})

test('dedicated mode refuses unavailable native isolation and unbound Skill requests',async()=>{
 const app=await start()
 try {
  const create=app.host.agents.create.bind(app.host.agents)
  app.host.agents.create=async options=>{const result=await create(options);delete result.agent.session.surface;return result}
  const input={model:'dsh-default',messages:[{role:'system',content:'RULES'}],dsh_session:{protocol_version:1,chat_id:'dedicated-unsupported',request_id:'sync',action:'sync_rules',session_mode:'dedicated',fixed_message_count:1,fixed_message_types:['spec']}}
  const unavailable=await postDsh(app.base,input)
  assert.equal(unavailable.response.status,502,unavailable.text)
  assert.equal(unavailable.json.error.code,'dedicated_surface_unavailable')
  const skill=await postDsh(app.base,{...input,dsh_session:{...input.dsh_session,request_id:'skill',skill_id:'future-user-skill'}})
  assert.equal(skill.response.status,409);assert.equal(skill.json.error.code,'skill_binding_mismatch')
  assert.ok([...app.sessions.values()].every(agent=>agent.prompts.length===0))
 } finally {await app.close()}
})


test('dedicated atlas prefix survives history clearing and restart, updates revisions and rejects a lost prefix', async () => {
  let admitted = 0
  const app = await start({ attachments: { admitPromptContent: async content => { admitted++;return content } } })
  const png = 'data:image/png;base64,AAAA'
  const base = { protocol_version: 1, session_mode: 'dedicated', chat_id: 'atlas-retention', action: 'generate',
    fixed_message_count: 0, fixed_message_types: [] }
  const atlasMessage = text => ({ role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: png } }] })
  const generate = (request, hash, messages, indices = []) => postDsh(app.base, { model: 'dsh-default', messages,
    dsh_session: { ...base, request_id: request, layout_atlas: { hash, message_indices: indices } } })
  try {
    const initial = await postDsh(app.base, { model: 'dsh-default', messages: [{ role: 'system', content: 'RULES' },
      atlasMessage('FULL_ATLAS_A'), { role: 'system', content: 'WHITELIST_A' }, { role: 'user', content: 'STORY_A' }],
    dsh_session: { ...base, request_id: 'atlas-first', fixed_message_count: 1, fixed_message_types: ['contract'],
      layout_atlas: { hash: 'a'.repeat(64), message_indices: [1] } } })
    assert.equal(initial.response.status, 200, initial.text)
    assert.equal(initial.json.dsh_session.layout_atlas_hash, 'a'.repeat(64))
    const id = initial.json.dsh_session.session_id, agent = app.sessions.get(id)
    const active = () => agent.session.surface.nodes.map(seq => agent.session.eventAt(seq))
    const prefix = active().find(event => event.type === 'user/message' && event.data.id.startsWith('layout-atlas:'))
    assert.ok(prefix)
    assert.equal(admitted, 1)
    assert.ok(agent.contents[0].every(block => block.type === 'text'))
    const second = await generate('atlas-second', 'a'.repeat(64), [{ role: 'system', content: 'WHITELIST_B' }, { role: 'user', content: 'STORY_B' }])
    assert.equal(second.response.status, 200, second.text)
    assert.equal(admitted, 1)
    assert.ok(active().includes(prefix))
    assert.ok(!active().some(event => event.data.id === 'atlas-first'))
    assert.equal(app.engine.runtimeFor(id).fixedRules[0].text, 'RULES')
    app.engine.store = new BridgeStore(app.engine.store.file)
    app.engine.runtimes.clear()
    const resumed = await generate('atlas-resume', 'a'.repeat(64), [{ role: 'user', content: 'STORY_C' }])
    assert.equal(resumed.response.status, 200, resumed.text)
    assert.ok(active().includes(prefix))
    assert.equal(admitted, 1)
    const updated = await generate('atlas-update', 'b'.repeat(64), [atlasMessage('FULL_ATLAS_B'), { role: 'user', content: 'STORY_D' }], [0])
    assert.equal(updated.response.status, 200, updated.text)
    assert.equal(admitted, 2)
    assert.ok(!active().includes(prefix))
    const newer = active().find(event => event.type === 'user/message' && event.data.id.startsWith('layout-atlas:'))
    assert.ok(newer)
    const seq = agent.session.surface.nodes.find(seq => agent.session.eventAt(seq) === newer)
    agent.session.append('system/message', { turn: 4, step: 1, message: { id: 'compaction', role: 'system', content: [], source: { kind: 'system-prompt' } } },
      { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
    const count = agent.prompts.length
    const missing = await generate('atlas-missing', 'b'.repeat(64), [{ role: 'user', content: 'STORY_E' }])
    assert.equal(missing.response.status, 410, missing.text)
    assert.equal(missing.json.error.code, 'layout_atlas_required')
    assert.equal(agent.prompts.length, count)
    const chat = app.engine.store.listChats().find(chat => chat.sessionId === id)
    const done = app.engine.store.getRequest(chat.scopeKey, 'atlas-second')
    app.engine.store.putRequest(chat.scopeKey, 'atlas-second', { ...done, status: 'pending' })
    const repeated = await generate('atlas-second', 'a'.repeat(64), [{ role: 'system', content: 'WHITELIST_B' }, { role: 'user', content: 'STORY_B' }])
    assert.equal(repeated.response.status, 200, repeated.text)
    assert.equal(repeated.json.dsh_session.layout_atlas_hash, 'a'.repeat(64))
  } finally { await app.close() }
})

test('user image parts are admitted and passed to the DSH Agent', async () => {
  const app = await start({ attachments: { admitPromptContent: async content => content } })
  try {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII='
    const result = await postDsh(app.base, {
      model: 'dsh-default',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'see image' }, { type: 'image_url', image_url: { url: png } }] }],
      dsh_session: { protocol_version: 1, chat_id: 'image-chat', request_id: 'image-1', fixed_message_count: 0, fixed_message_types: [] },
    })
    assert.equal(result.response.status, 200, result.text)
    const content = [...app.sessions.values()].flatMap(agent => agent.contents).at(-1)
    assert.ok(content.some(part => part.type === 'image'))
    assert.ok(content.some(part => part.type === 'text' && part.text.includes('see image')))
  } finally { await app.close() }
})


for (const [mode,explicit] of [['dedicated',true],['dedicated',false],[undefined,true]]) {
  test(`sync_rules recreates archived ${mode ?? 'ordinary'} sessions, explicit=${explicit}`,async()=>{
    const app=await start({}, {sessionOnArchived:'recreate'})
    try {
      const sync=(id,content,sessionId)=>({model:'dsh-default',messages:[{role:'system',content}],
        dsh_session:dsh({chat_id:'archive-sync',request_id:id,action:'sync_rules',
          ...(mode ? {session_mode:mode} : {}),...(sessionId ? {session_id:sessionId} : {}),
          fixed_message_count:1,fixed_message_types:['spec']})})
      const first=await postDsh(app.base,sync('archive-initial','OLD_RULES'))
      assert.equal(first.response.status,200,first.text)
      const oldId=first.json.dsh_session.session_id,oldAgent=app.sessions.get(oldId)
      const oldEvents=structuredClone(oldAgent.events)
      app.host.services.workspaceRegistry.archivedSessionIds=[oldId]
      const request=sync('archive-recover','NEW_RULES',explicit ? oldId : undefined)
      const repaired=await postDsh(app.base,request)
      assert.equal(repaired.response.status,200,repaired.text)
      const newId=repaired.json.dsh_session.session_id
      assert.notEqual(newId,oldId);assert.equal(app.sessions.size,2)
      assert.deepEqual(app.host.services.workspaceRegistry.archivedSessionIds,[oldId])
      assert.deepEqual(oldAgent.events,oldEvents)
      assert.equal(app.sessions.get(newId).prompts.length,0)
      assert.equal(app.engine.runtimeFor(newId).fixedRules[0].text,'NEW_RULES')
      const chat=Object.values(app.engine.store.data.chats).find(entry=>entry.chatId==='archive-sync')
      assert.equal(chat.sessionId,newId)
      assert.ok(chat.previousSessions.some(entry=>entry.sessionId===oldId && entry.reason==='sync_rules'))
      const retried=await postDsh(app.base,request)
      assert.equal(retried.response.status,200,retried.text)
      assert.equal(retried.json.dsh_session.session_id,newId)
      assert.equal(app.sessions.size,2)
      const generated=await postDsh(app.base,{model:'dsh-default',messages:[{role:'user',content:'CURRENT_STORY'}],
        dsh_session:{...request.dsh_session,request_id:'archive-generate',action:'generate',session_id:newId,fixed_message_count:0,fixed_message_types:[]}})
      assert.equal(generated.response.status,200,generated.text)
      assert.equal(generated.json.dsh_session.session_id,newId)
      assert.equal(app.sessions.get(newId).prompts.length,1)
    } finally {await app.close()}
  })
}


test('layout_inputs v1 freezes authority per request, reuses static data and repairs missing cache', async () => {
  const { verifyLayoutInputs } = await import('./layout-inputs.fixture.mjs')
  await verifyLayoutInputs(start, postDsh)
})

test('native Layout delivery checks bytes, caches full answers and revalidates on recovery',
  {skip: !process.env.MOSS_TEST_WORKSPACE},async () => {
    const {verifyDelivery}=await import('./layout-delivery.fixture.mjs')
    try { await verifyDelivery(start,postDsh,MockAgent) }
    finally { delete MockAgent.prototype.reply }
  })
