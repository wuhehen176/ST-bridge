import assert from 'node:assert/strict'
import test from 'node:test'
import { start, postDsh, dsh, fixedMessages } from './session.fixture.mjs'
import { BridgeError } from '../lib/errors.js'

function blockedRequest(chatId, requestId, sessionId) {
  return { model: 'dsh-default', messages: [{ role: 'user', content: 'database update' }],
    dsh_session: dsh({ chat_id: chatId, request_id: requestId, action: 'generate',
      session_id: sessionId, fixed_message_count: 0, fixed_message_types: [] }) }
}

function appendBlockedClaim(agent, requestId) {
  agent.events.push({ type: 'agent/inbox/spliced', data: {
    target: 'next-turn', start: 0,
    inserted: [{ id: requestId, role: 'user', source: { kind: 'user', rpcId: requestId } }],
  } })
  const turn = ++agent.turn
  agent.events.push({ type: 'turn/start', data: { turn } })
  agent.events.push({ type: 'agent/inbox/spliced', data: {
    target: 'next-turn', start: 0, removedCount: 1, inserted: [],
  } })
  agent.events.push({ type: 'turn/end', data: { turn, reason: { kind: 'blocked' } } })
}

test('canceled queued generation releases a following protocol sync without resubmitting', async () => {
  const app = await start({}, { transientRetry: 1 })
  try {
    const initial = await postDsh(app.base, blockedRequest('cancel-queue', 'initial'))
    const id = initial.json.dsh_session.session_id
    const agent = app.sessions.get(id)
    let accepted
    const ready = new Promise(resolve => { accepted = resolve })
    let submissions = 0
    agent.followup = message => {
      submissions++
      agent.events.push({ type: 'agent/inbox/spliced', data: {
        target: 'next-turn', start: 0, inserted: [message],
      } })
      accepted()
    }
    const generating = postDsh(app.base, blockedRequest('cancel-queue', 'canceled', id))
    await ready
    const syncing = postDsh(app.base, {
      model: 'dsh-default', messages: fixedMessages().slice(0, 2),
      dsh_session: dsh({ chat_id: 'cancel-queue', request_id: 'sync-after-cancel',
        action: 'sync_rules', session_id: id, fixed_message_count: 2,
        fixed_message_types: ['prefix', 'spec'] }),
    })
    const deadline = Date.now() + 1000
    while (app.engine.pending.size < 2 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.equal(app.engine.pending.size, 2, 'sync is queued behind the running request')
    agent.events.push({ type: 'agent/inbox/spliced', data: {
      target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled',
    } })
    const result = await generating
    assert.equal(result.response.status, 499, result.text)
    assert.equal(result.json.error.code, 'agent_request_canceled')
    const synced = await syncing
    assert.equal(synced.response.status, 200, synced.text)
    assert.equal(synced.json.dsh_session.session_id, id)
    assert.equal(submissions, 1)
    const retried = await postDsh(app.base, blockedRequest('cancel-queue', 'canceled', id))
    assert.equal(retried.response.status, 499)
    assert.equal(submissions, 1)
    assert.equal(app.engine.queues.size, 0)
  } finally { await app.close() }
})

test('archived session returns 409 without submitting or creating another session', async () => {
  const app = await start()
  try {
    const initial = await postDsh(app.base, blockedRequest('archive-chat', 'initial'))
    assert.equal(initial.response.status, 200)
    const id = initial.json.dsh_session.session_id
    const agent = app.sessions.get(id)
    app.host.services.workspaceRegistry.archivedSessionIds = [id]
    const result = await postDsh(app.base, blockedRequest('archive-chat', 'archived', id))
    assert.equal(result.response.status, 409)
    assert.equal(result.json.error.code, 'session_archived')
    assert.equal(agent.prompts.length, 1)
    assert.equal(app.sessions.size, 1)
    assert.deepEqual(app.host.services.workspaceRegistry.archivedSessionIds, [id])
  } finally { await app.close() }
})

test('blocked pre-step fails promptly, persists error, and retry does not submit again', async () => {
  const app = await start()
  try {
    const initial = await postDsh(app.base, blockedRequest('blocked-chat', 'initial'))
    assert.equal(initial.response.status, 200)
    const id = initial.json.dsh_session.session_id
    const agent = app.sessions.get(id)
    agent.followup = message => {
      agent.prompts.push('blocked attempt')
      appendBlockedClaim(agent, message.source.rpcId)
    }
    app.engine.config.requestTimeoutMs = 1000
    const request = blockedRequest('blocked-chat', 'blocked', id)
    const result = await postDsh(app.base, request)
    assert.equal(result.response.status, 409)
    assert.equal(result.json.error.code, 'agent_turn_blocked')
    const chat = app.engine.store.listChats().find(item => item.chatId === 'blocked-chat')
    assert.equal(chat.requests.blocked.status, 'error')
    const retry = await postDsh(app.base, request)
    assert.equal(retry.response.status, 409)
    assert.equal(agent.prompts.length, 2)
  } finally { await app.close() }
})

test('pending blocked request recovers after restart and stops reporting in-progress', async () => {
  const app = await start()
  try {
    const initial = await postDsh(app.base, blockedRequest('recover-chat', 'initial'))
    assert.equal(initial.response.status, 200)
    const id = initial.json.dsh_session.session_id
    const agent = app.sessions.get(id)
    appendBlockedClaim(agent, 'old-pending')
    const chat = app.engine.store.listChats().find(item => item.chatId === 'recover-chat')
    app.engine.store.putRequest(chat.scopeKey, 'old-pending', {
      status: 'pending', action: 'generate', sessionId: id,
    })
    app.host.services.workspaceRegistry.archivedSessionIds = [id]
    const result = await postDsh(app.base, blockedRequest('recover-chat', 'old-pending', id))
    assert.equal(result.response.status, 409)
    assert.equal(result.json.error.code, 'session_archived')
    assert.equal(app.engine.store.getRequest(chat.scopeKey, 'old-pending').status, 'error')
    assert.equal(agent.prompts.length, 1)
  } finally { await app.close() }
})


test('sessionOnStale recreate ignores a stale session_id after the binding was cleared', async () => {
  const app = await start()
  try {
    app.engine.config.sessionOnStale = 'recreate'
    const result = await postDsh(app.base, {
      messages: fixedMessages(),
      dsh_session: dsh({
        chat_id: 'stale-chat', request_id: 'stale-1',
        action: 'generate', session_id: 'session-st-deadbeef',
        fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'],
      }),
    })
    assert.equal(result.response.status, 200, result.text)
    assert.notEqual(result.json.dsh_session.session_id, 'session-st-deadbeef')
    assert.match(result.json.dsh_session.session_id, /^session-st-/)
    assert.equal(app.sessions.size, 1)
  } finally { await app.close() }
})

test('sessionOnStale does not hijack a different existing binding', async () => {
  const app = await start()
  try {
    app.engine.config.sessionOnStale = 'recreate'
    await postDsh(app.base, {
      messages: fixedMessages(),
      dsh_session: dsh({ chat_id: 'bound-chat', request_id: 'b1', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }),
    })
    const result = await postDsh(app.base, {
      messages: fixedMessages(),
      dsh_session: dsh({ chat_id: 'bound-chat', request_id: 'b2', action: 'generate', session_id: 'session-st-other', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }),
    })
    assert.equal(result.response.status, 410, result.text)
    assert.equal(result.json.error.code, 'session_gone')
  } finally { await app.close() }
})

test('transient retry resends only when no user message was recorded', async () => {
  const app = await start()
  try {
    app.engine.config.transientRetry = 1
    const first = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'retry-chat', request_id: 'retry-1', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(first.response.status, 200, first.text)
    const sessionId = first.json.dsh_session.session_id
    const agent = app.sessions.get(sessionId)
    const before = agent.prompts.length
    agent.failMode = 'transient'
    const second = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'retry-chat', request_id: 'retry-2', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(second.response.status, 200, second.text)
    assert.equal(second.json.dsh_session.session_id, sessionId)
    assert.equal(agent.prompts.length, before + 2)
  } finally { await app.close() }
})

test('context overflow can recreate the session and retry the same input', async () => {
  const app = await start()
  try {
    app.engine.config.contextOverflow = 'recreate'
    const first = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'overflow-chat', request_id: 'of-1', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(first.response.status, 200, first.text)
    const oldId = first.json.dsh_session.session_id
    app.sessions.get(oldId).failMode = 'context'
    const second = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'overflow-chat', request_id: 'of-2', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(second.response.status, 200, second.text)
    assert.notEqual(second.json.dsh_session.session_id, oldId)
    assert.match(second.json.dsh_session.session_id, /^session-st-/)
    assert.equal(app.sessions.size, 2)
  } finally { await app.close() }
})

test('archived session can be replaced when enabled', async () => {
  const app = await start()
  try {
    app.engine.config.sessionOnArchived = 'recreate'
    const first = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'archive-chat', request_id: 'ar-1', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(first.response.status, 200, first.text)
    const oldId = first.json.dsh_session.session_id
    app.host.services.workspaceRegistry.archivedSessionIds = [oldId]
    const second = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'archive-chat', request_id: 'ar-2', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(second.response.status, 200, second.text)
    assert.notEqual(second.json.dsh_session.session_id, oldId)
    assert.equal(app.sessions.size, 2)
  } finally { await app.close() }
})

test('engine passes appendFormat=nonce to multi-message appends', async () => {
  const app = await start()
  try {
    app.engine.config.appendFormat = 'nonce'
    app.engine.config.appendNonce = 'ABCDEF12'
    const first = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'append-chat', request_id: 'ap-1', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(first.response.status, 200, first.text)
    const sessionId = first.json.dsh_session.session_id
    const second = await postDsh(app.base, {
      messages: [
        ...fixedMessages(),
        { role: 'assistant', content: 'previous answer' },
        { role: 'user', content: 'new target' },
      ],
      dsh_session: dsh({ chat_id: 'append-chat', request_id: 'ap-2', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }),
    })
    assert.equal(second.response.status, 200, second.text)
    const prompt = app.sessions.get(sessionId).prompts.at(-1)
    assert.match(prompt, /<<<STB-ABCDEF12>>>/)
    assert.equal(prompt.includes('ST_BRIDGE_MESSAGE'), false)
  } finally { await app.close() }
})

test('provider session blocked is not treated as context overflow', async () => {
  const app = await start()
  try {
    app.engine.config.contextOverflow = 'recreate'
    const first = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'blocked-chat', request_id: 'bl-1', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(first.response.status, 200, first.text)
    const oldId = first.json.dsh_session.session_id
    app.sessions.get(oldId).failMode = 'blocked'
    const second = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'blocked-chat', request_id: 'bl-2', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(second.response.status, 502, second.text)
    assert.equal(second.json.error.code, 'provider_session_blocked')
    assert.equal(app.sessions.size, 1)
  } finally { await app.close() }
})

test('archived session id falls back to the current valid binding', async () => {
  const app = await start()
  try {
    app.engine.config.sessionOnStale = 'recreate'
    app.engine.config.sessionOnArchived = 'recreate'
    const first = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'arch-fallback', request_id: 'af-1', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(first.response.status, 200, first.text)
    const oldId = first.json.dsh_session.session_id
    app.host.services.workspaceRegistry.archivedSessionIds = [oldId]
    const second = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'arch-fallback', request_id: 'af-2', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(second.response.status, 200, second.text)
    const newId = second.json.dsh_session.session_id
    assert.notEqual(newId, oldId)
    const third = await postDsh(app.base, { messages: fixedMessages(), dsh_session: dsh({ chat_id: 'arch-fallback', request_id: 'af-3', action: 'generate', session_id: oldId, fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) })
    assert.equal(third.response.status, 200, third.text)
    assert.equal(third.json.dsh_session.session_id, newId)
  } finally { await app.close() }
})

test('effective cwd falls back to the first DSH workspace', async () => {
  const app = await start()
  try {
    app.engine.config.cwd = 'C:/definitely-not-a-dsh-workspace'
    assert.equal(app.engine.effectiveCwd(), process.cwd())
    app.engine.config.cwd = process.cwd()
    assert.equal(app.engine.effectiveCwd(), process.cwd())
  } finally { await app.close() }
})

test('sync_rules keeps archive rejection when automatic recreation is disabled',async()=>{
  const app=await start({}, {sessionOnArchived:'error'})
  try {
    const request={model:'dsh-default',messages:[{role:'system',content:'RULES'}],dsh_session:dsh({chat_id:'archive-deny',request_id:'initial',action:'sync_rules',session_mode:'dedicated',fixed_message_count:1,fixed_message_types:['spec']})}
    const first=await postDsh(app.base,request),oldId=first.json.dsh_session.session_id
    app.host.services.workspaceRegistry.archivedSessionIds=[oldId]
    const result=await postDsh(app.base,{...request,dsh_session:{...request.dsh_session,request_id:'denied',session_id:oldId}})
    assert.equal(result.response.status,409,result.text);assert.equal(result.json.error.code,'session_archived')
    assert.equal(app.sessions.size,1)
    assert.equal(Object.values(app.engine.store.data.chats)[0].sessionId,oldId)
  } finally {await app.close()}
})

test('failed archived sync replacement preserves the previous binding and fixed rules',async()=>{
  const app=await start({}, {sessionOnArchived:'recreate'})
  try {
    const request={model:'dsh-default',messages:[{role:'system',content:'ORIGINAL_RULES'}],dsh_session:dsh({chat_id:'archive-failed',request_id:'initial',action:'sync_rules',session_mode:'dedicated',fixed_message_count:1,fixed_message_types:['spec']})}
    const first=await postDsh(app.base,request),oldId=first.json.dsh_session.session_id
    const before=structuredClone(Object.values(app.engine.store.data.chats)[0])
    app.host.services.workspaceRegistry.archivedSessionIds=[oldId]
    app.host.agents.create=async()=>{throw new Error('simulated create failure')}
    const result=await postDsh(app.base,{...request,messages:[{role:'system',content:'REPLACEMENT_RULES'}],dsh_session:{...request.dsh_session,request_id:'failed',session_id:oldId}})
    assert.equal(result.response.status,500,result.text)
    assert.equal(result.json.error.code,'session_create_failed')
    const {requests,...after}=Object.values(app.engine.store.data.chats)[0]
    const {requests:previousRequests,...unchanged}=before
    assert.deepEqual(after,unchanged)
    assert.equal(requests.failed.errorCode,'session_create_failed')
    assert.equal(app.sessions.size,1)
  } finally {await app.close()}
})


test('sync_rules does not recreate a session for an unrelated 409 conflict',async()=>{
  const app=await start({}, {sessionOnArchived:'recreate'})
  try {
    const request={model:'dsh-default',messages:[{role:'system',content:'RULES'}],dsh_session:dsh({chat_id:'other-conflict',request_id:'initial',action:'sync_rules',session_mode:'dedicated',fixed_message_count:1,fixed_message_types:['spec']})}
    const first=await postDsh(app.base,request)
    assert.equal(first.response.status,200,first.text)
    const oldId=first.json.dsh_session.session_id
    app.engine.ensureSession=async()=>{throw new BridgeError(409,'session_unavailable','simulated unrelated conflict')}
    const result=await postDsh(app.base,{...request,dsh_session:{...request.dsh_session,request_id:'conflict',session_id:oldId}})
    assert.equal(result.response.status,409,result.text);assert.equal(result.json.error.code,'session_unavailable')
    assert.equal(app.sessions.size,1)
    assert.equal(Object.values(app.engine.store.data.chats)[0].sessionId,oldId)
  } finally {await app.close()}
})
