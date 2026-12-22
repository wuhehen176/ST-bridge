import assert from 'node:assert/strict'
import test from 'node:test'
import { clientEndpoints, clientEndpointConfig, clientEndpointPath, endpointSession } from '../lib/client-endpoints.js'
import { createBridgeServer } from '../lib/server.js'
import { normalizeConfig } from '../index.js'
import { sanitizeSettings } from '../lib/panel.js'
import { adaptBody, installAdapter, localBase } from '../tavern-extension/core.js'

const base = 'http://192.168.3.47:43121/v1'
const origin = 'http://tauri.localhost'
const proxy = `${origin}/api/backends/chat-completions/generate`
const routes = clientEndpoints()
const resolveEndpoint = async id => routes.find(entry => entry.id === id)
const options = { url: proxy, pageOrigin: origin, base, autoInject: { enabled: true, clientId: 'legacy', prefix: 'stb-' }, chatId: 'chat-one', deviceToken: 'device-test', resolveEndpoint }
const messages = [{ role: 'user', content: 'Synthetic test only.' }]
const yuzi = { chat_completion_source: 'openai', reverse_proxy: 'http://192.168.3.47:43121/clients/yuzi-phone/v1', proxy_password: 'old-test-key', model: 'dsh-default', messages }
const database = { chat_completion_source: 'custom', custom_url: 'http://192.168.3.47:43121/clients/shujuku/v1', model: 'dsh-default', messages }

test('explicit plugin scopes stay identical across reset, sync and generate on registered endpoints', async () => {
  const route = { id: 'baibaohui', label: '柏宝绘', taskId: 'manga' }
  const scope = { protocol_version: 1, client_id: route.id, chat_id: '["character","avatar.png","chat-one"]', task_id: 'manga-skill', session_id: 'newly-reset-session', request_id: 'request', fixed_message_count: 0, fixed_message_types: [] }
  for (const proxyMode of [false, true]) for (const action of ['generate', 'sync_rules', 'reset']) {
    const original = { ...scope, action }
    const body = proxyMode ? { model: 'dsh-default', messages, chat_completion_source: 'custom', custom_url: 'http://192.168.3.47:43121/clients/baibaohui/v1', custom_include_body: JSON.stringify({ dsh_session: original }) }
      : { model: 'dsh-default', messages, dsh_session: original }
    const output = await adaptBody({ ...options, autoInject: { enabled: true, prefix: 'stb-', overrideChatId: true, clients: ['yuzi-phone', 'shujuku'] }, resolveEndpoint: async () => route,
      url: proxyMode ? proxy : 'http://192.168.3.47:43121/clients/baibaohui/v1/chat/completions', body })
    const actual = proxyMode ? JSON.parse(output.body.custom_include_body).dsh_session : output.body.dsh_session
    assert.deepEqual(actual, original)
  }
})

test('registered static clients override explicit chat IDs only when selected', async () => {
  const session = { protocol_version: 1, client_id: 'shujuku', chat_id: 'static-chat', action: 'generate' }
  for (const enabled of [true, false]) {
    const adapted = await adaptBody({ ...options, body: { ...database, dsh_session: session },
      autoInject: { enabled: true, prefix: 'stb-', overrideChatId: enabled, clients: ['shujuku'] } })
    const actual = JSON.parse(adapted.body.custom_include_body).dsh_session
    assert.equal(adapted.preview.chat_id_source, enabled ? '覆盖名单' : '请求自带')
    assert.equal(actual.chat_id, enabled ? 'stb-chat-one' : 'static-chat')
  }
})

test('Tavern generation prefers the explicit session, body or forwarded header ID to the current chat', async () => {
  for (const endpoint of [base, database.custom_url]) {
    const scope = { protocol_version: 1, request_id: 'request-in-progress' }
    const cases = [
      [{ dsh_session: { ...scope, chatId: 'plugin-session' }, chat_id: 'body-id' }, 'plugin-session'],
      [{ dsh_session: { ...scope, chat_id: ' ' }, chat_id: 'body-id' }, 'body-id'],
      [{ conversation_id: 'conversation-id' }, 'conversation-id'],
      [{ metadata: { chat_id: 'metadata-id' } }, 'metadata-id'],
      [{}, 'header-id'],
    ]
    for (const [include, expected] of cases) {
      const result = await adaptBody({ ...options, body: {
        ...database, custom_url: endpoint, custom_include_body: JSON.stringify(include),
        custom_include_headers: '{"X-Conversation-ID":"header-id"}',
      } })
      const resolved = JSON.parse(result.body.custom_include_body).dsh_session
      assert.equal(resolved.chat_id, expected)
      assert.equal(resolved.request_id, include.dsh_session?.request_id)
      assert.equal(result.preview.chat_id, expected)
      assert.equal(result.preview.chat_id_source, '请求自带')
    }
  }
  const outsideChat = await adaptBody({ ...options, chatId: '', body: {
    ...database, custom_url: base, custom_include_body: '{"chat_id":"legacy-id"}',
  } })
  assert.equal(outsideChat, null)
})

test('Tavern extension reads actual Fetch headers and only fills missing IDs for generation', async () => {
  const url = `${database.custom_url}/chat/completions`
  const sent = []
  const host = { location: { href: origin, origin }, async fetch(_input, init) {
    sent.push(JSON.parse(init.body))
    return new Response('{}')
  } }
  const dispose = installAdapter(host, {
    enabled: () => true, base: () => base, selections: () => ({}), entries: () => [],
    autoInject: () => options.autoInject, chatId: () => options.chatId, resolveEndpoint,
  })
  try {
    await host.fetch(url, { method: 'POST', headers: { 'X-Chat-ID': 'fetch-header-id' }, body: JSON.stringify({ messages }) })
    assert.equal(sent.at(-1).dsh_session.chat_id, 'fetch-header-id')

    const missingId = { protocol_version: 1, client_id: 'shujuku', request_id: 'request-in-progress' }
    await host.fetch(url, { method: 'POST', body: JSON.stringify({ messages, dsh_session: missingId }) })
    assert.equal(sent.at(-1).dsh_session.chat_id, 'stb-chat-one')
    assert.equal(sent.at(-1).dsh_session.request_id, 'request-in-progress')

    for (const action of ['sync_rules', 'reset']) {
      const control = { ...missingId, action }
      await host.fetch(url, { method: 'POST', body: JSON.stringify({ messages, dsh_session: control }) })
      assert.deepEqual(sent.at(-1).dsh_session, control)
    }
  } finally { dispose() }
})

test('dedicated generation preserves plugin scope on generic and routed endpoints, direct and proxied', async () => {
  const session = { protocol_version: 1, session_mode: 'dedicated', client_id: 'yuzi-phone',
    chat_id: 'plugin-dedicated:stable', task_id: 'manga', session_id: 'synced-session',
    request_id: 'same-request', action: 'generate', fixed_message_count: 0,
    fixed_message_types: [], source_chat_id: 'source-chat', skill_id: 'bound-skill' }
  for (const routed of [false, true]) for (const proxied of [false, true]) for (const chatId of ['chat-one', 'chat-two']) {
    const endpoint = routed ? 'http://192.168.3.47:43121/clients/yuzi-phone/v1' : base
    const body = proxied
      ? { chat_completion_source: 'custom', custom_url: endpoint, messages, custom_include_body: JSON.stringify({ dsh_session: session }) }
      : { messages, dsh_session: session }
    const before = JSON.stringify(body)
    const output = await adaptBody({ ...options, url: proxied ? proxy : endpoint + '/chat/completions', body, chatId,
      autoInject: { ...options.autoInject, overrideChatId: true, clients: ['yuzi-phone'] } })
    const adapted = proxied ? JSON.parse(output.body.custom_include_body).dsh_session : output.body.dsh_session
    assert.deepEqual(adapted, session)
    assert.equal(JSON.stringify(body), before)
  }
  await assert.rejects(adaptBody({ ...options, body: { ...yuzi,
    dsh_session: { ...session, chat_id: '' } } }), /专属会话必须/)
})

test('endpoint registry validates unique stable IDs, preserves an empty registry and excludes admin aliases', () => {
  assert.deepEqual(normalizeConfig({}).clientEndpoints, routes)
  assert.deepEqual(clientEndpoints([]), [])
  const entry = { id: 'new-plugin', label: '新插件', taskId: 'summary', enabled: true }
  assert.deepEqual(sanitizeSettings({ clientEndpoints: [entry] }, {}).settings.clientEndpoints, [entry])
  for (const value of [[entry, entry], [{ ...entry, id: '../bad' }], [{ ...entry, id: 'Upper' }], [{ ...entry, enabled: 'false' }], [{ ...entry, label: '' }], {}, null]) {
    assert.throws(() => clientEndpoints(value))
  }
  assert.deepEqual(clientEndpointPath('/clients/new-plugin/v1/models'), { id: 'new-plugin', canonical: '/v1/models' })
  assert.equal(clientEndpointPath('/clients/new-plugin/v1/bridge/status'), null)
  assert.equal(clientEndpointPath('/clients/%2f/v1/models'), null)
  assert.equal(localBase(yuzi.reverse_proxy + '/'), yuzi.reverse_proxy)
})

test('endpoint registry carries per-plugin model, preset, cwd and token overrides', () => {
  const entry = {
    id: 'per-plugin', label: '独立配置', taskId: 'summary', enabled: true,
    provider: 'vendor', model: 'model-x', agentPreset: 'preset-a',
    cwd: 'D:\\\\AIGC\\\\ST', maxTokens: 4096,
  }
  const [parsed] = clientEndpoints([entry])
  assert.deepEqual(parsed, entry)
  assert.deepEqual(clientEndpointConfig({ clientEndpoints: [entry] }, 'per-plugin'), entry)
  assert.equal(clientEndpointConfig({ clientEndpoints: [entry] }, 'missing'), null)
  assert.equal(clientEndpointConfig({ clientEndpoints: 'broken' }, 'per-plugin'), null)

  assert.throws(() => clientEndpoints([{ ...entry, model: '' }]), /同时填写或同时留空/)
  assert.throws(() => clientEndpoints([{ ...entry, provider: '' }]), /同时填写或同时留空/)
  assert.throws(() => clientEndpoints([{ ...entry, maxTokens: 0 }]), /1-1000000/)
  assert.throws(() => clientEndpoints([{ ...entry, maxTokens: 1_000_001 }]), /1-1000000/)
  assert.throws(() => clientEndpoints([{ ...entry, agentPreset: 'bad preset' }]), /预设 ID/)

  const [blank] = clientEndpoints([{ id: 'blank', label: '空配置', taskId: 'x', provider: '', model: '', maxTokens: '' }])
  assert.equal('provider' in blank, false)
  assert.equal('model' in blank, false)
  assert.equal('maxTokens' in blank, false)
})

test('endpoint registry carries persistent-session opt-in', () => {
  const entry = { id: 'shared', label: '共享窗口', taskId: 'shared', enabled: true, persistentSession: true }
  assert.deepEqual(clientEndpoints([entry]), [entry])
  const [off] = clientEndpoints([{ ...entry, persistentSession: false }])
  assert.equal('persistentSession' in off, false)
  assert.throws(() => clientEndpoints([{ ...entry, persistentSession: 'yes' }]), /持续会话状态须为布尔值/)
})

test('endpoint registry carries a fixed chat id and uses it without the current chat', () => {
  const entry = { id: 'forum', label: '论坛', taskId: 'default', enabled: true, fixedChatId: 'stb-forum' }
  assert.deepEqual(clientEndpoints([entry]), [entry])
  const [blank] = clientEndpoints([{ ...entry, fixedChatId: '  ' }])
  assert.equal('fixedChatId' in blank, false)
  assert.throws(() => clientEndpoints([{ ...entry, fixedChatId: 'x'.repeat(257) }]), /长度不能超过256/)
  assert.throws(() => clientEndpoints([{ ...entry, fixedChatId: 'bad\u0000id' }]), /控制字符/)

  const withCurrentChat = endpointSession(entry, {}, { protocol_version: 1, client_id: 'forum', chat_id: 'tavern-chat', task_id: 'default' })
  assert.equal(withCurrentChat.chat_id, 'stb-forum')
  const withoutChat = endpointSession(entry, {}, undefined)
  assert.equal(withoutChat.chat_id, 'stb-forum')
  assert.equal(withoutChat.task_id, 'default')
})

test('route identity rejects conflicting declarations without erasing existing protocol fields', () => {
  const entry = routes[0]
  const existing = { protocol_version: 1, client_id: entry.id, chat_id: 'chat', session_id: 'keep', request_id: 'same-retry', fixed_message_count: 1, fixed_message_types: ['contract'], action: 'sync_rules' }
  const result = endpointSession(entry, {}, existing)
  assert.equal(result.task_id, 'phone')
  assert.equal(result.request_id, existing.request_id)
  assert.equal(result.session_id, existing.session_id)
  assert.equal(result.action, 'sync_rules')
  assert.throws(() => endpointSession(entry, { client_id: 'shujuku' }, existing), error => error.code === 'client_endpoint_conflict')
  assert.throws(() => endpointSession(entry, {}, undefined), error => error.code === 'missing_chat_id')
})

test('Yuzi OpenAI and database Custom proxy requests get separate plugin and chat scopes', async () => {
  const before = JSON.stringify([yuzi, database])
  for (const [body, id, task] of [[yuzi, 'yuzi-phone', 'phone'], [database, 'shujuku', 'database']]) {
    const output = await adaptBody({ ...options, body })
    const include = JSON.parse(output.body.custom_include_body)
    assert.equal(output.body.chat_completion_source, 'custom')
    assert.equal(output.body.custom_url, body.reverse_proxy || body.custom_url)
    assert.deepEqual(JSON.parse(output.body.custom_include_headers), { Authorization: 'Bearer device-test' })
    assert.equal(include.dsh_session.client_id, id)
    assert.equal(include.dsh_session.task_id, task)
    assert.equal(include.dsh_session.chat_id, 'stb-chat-one')
    assert.equal(output.preview.client_id, id)
    const second = await adaptBody({ ...options, body, chatId: 'chat-two' })
    assert.notEqual(output.preview.scope, second.preview.scope)
  }
  assert.equal(JSON.stringify([yuzi, database]), before)
})

test('namespace adapter refuses unknown routes, identity conflicts and a missing current chat', async () => {
  await assert.rejects(adaptBody({ ...options, body: { ...yuzi, reverse_proxy: base.replace('/v1', '/clients/unknown/v1') } }), /未登记/)
  await assert.rejects(adaptBody({ ...options, body: yuzi, resolveEndpoint: async () => ({ ...routes[0], enabled: false }) }), /已停用/)
  const conflict = { ...database, custom_include_body: JSON.stringify({ dsh_session: { client_id: 'yuzi-phone', protocol_version: 1, chat_id: 'chat' } }) }
  await assert.rejects(adaptBody({ ...options, body: conflict }), /冲突/)
  await assert.rejects(adaptBody({ ...options, body: yuzi, chatId: '' }), /聊天ID/)
  assert.equal(await adaptBody({ ...options, body: { ...yuzi, reverse_proxy: 'https://external.example/v1' } }), null)
})

test('status/model-list requests use the same paired endpoint without creating sessions', async () => {
  const result = await adaptBody({ ...options, url: `${origin}/api/backends/chat-completions/status`, body: { chat_completion_source: 'openai', reverse_proxy: yuzi.reverse_proxy, proxy_password: 'old-test-key' } })
  assert.equal(result.preview, null)
  assert.equal(result.body.custom_url, yuzi.reverse_proxy)
  assert.equal(result.body.dsh_session, undefined)
  assert.deepEqual(JSON.parse(result.body.custom_include_headers), { Authorization: 'Bearer device-test' })
  const calls = []
  const host = { location: { origin, href: `${origin}/` }, fetch: async (url, init) => { calls.push({ url, init }); return new Response('{}') } }
  const dispose = installAdapter(host, { enabled: () => true, base: () => base, deviceToken: () => 'device-test', selections: () => ({}), entries: () => [], resolveEndpoint })
  await host.fetch(`${yuzi.reverse_proxy}/models`)
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), 'Bearer device-test')
  await host.fetch(`${origin}/api/backends/chat-completions/status`, { method: 'POST', body: JSON.stringify(yuzi) })
  assert.equal(JSON.parse(calls[1].init.body).custom_url, yuzi.reverse_proxy)
  dispose()
})

async function server(t, patch = {}) {
  const calls = []
  const config = { host: '127.0.0.1', port: 0, authToken: 'shared-test', maxBodyBytes: 1024 * 1024, allowLegacyPlain: false, clientEndpoints: clientEndpoints(routes), ...patch }
  const engine = {
    models: () => ({ object: 'list', data: [{ id: 'dsh-default' }] }), capabilities: () => ({}),
    handleDshSession: async request => { calls.push(request); return { action: request.action || 'generate', answer: 'TEST_OK', sessionId: `${request.clientId}:${request.chatId}:${request.taskId}`, turn: calls.length } },
  }
  const app = createBridgeServer({ engine, config, log() {}, pairing: { authenticate: token => token === 'device-test' ? { id: 'test-device' } : null } })
  const port = await app.listen()
  t.after(() => app.close())
  const request = async (path, body, token = 'device-test') => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, data: await response.json() }
  }
  return { request, calls, config }
}

test('real HTTP aliases use device authentication and retain client/chat isolation end-to-end', async t => {
  const app = await server(t)
  assert.equal((await app.request('/clients/yuzi-phone/v1/models')).status, 200)
  assert.equal((await app.request('/clients/yuzi-phone/v1/models', undefined, 'wrong')).status, 401)
  for (const [body, client, chat] of [[yuzi, 'yuzi-phone', 'chat-one'], [database, 'shujuku', 'chat-one'], [yuzi, 'yuzi-phone', 'chat-two']]) {
    const adapted = await adaptBody({ ...options, body, chatId: chat })
    const result = await app.request(`/clients/${client}/v1/chat/completions`, { messages, model: 'dsh-default', ...JSON.parse(adapted.body.custom_include_body) })
    assert.equal(result.status, 200)
    assert.equal(result.data.dsh_session.client_id, client)
  }
  assert.equal(new Set(app.calls.map(call => `${call.clientId}:${call.chatId}:${call.taskId}`)).size, 3)
  const capabilities = await app.request('/v1/bridge/capabilities')
  assert.deepEqual(capabilities.data.client_endpoints, routes)
  app.config.clientEndpoints = [...routes, { id: 'summary', label: '总结', taskId: 'summary', enabled: true }]
  assert.equal((await app.request('/clients/summary/v1/models')).status, 200)
})

test('HTTP aliases accept the per-plugin model and reject an unrelated model', async t => {
  const entry = { id: 'model-plugin', label: '独立模型', taskId: 'model', enabled: true, provider: 'vendor', model: 'model-x' }
  const app = await server(t, { clientEndpoints: clientEndpoints([entry]) })
  const accepted = await app.request('/clients/model-plugin/v1/chat/completions', { messages, chat_id: 'chat', model: 'model-x' })
  assert.equal(accepted.status, 200)
  const rejected = await app.request('/clients/model-plugin/v1/chat/completions', { messages, chat_id: 'chat', model: 'other-model' })
  assert.equal(rejected.status, 400)
  assert.equal(rejected.data.error.code, 'model_not_found')
})

test('HTTP aliases use a fixed chat id for plugins without a current chat', async t => {
  const entry = { id: 'forum', label: '论坛', taskId: 'default', enabled: true, fixedChatId: 'stb-forum' }
  const app = await server(t, { clientEndpoints: clientEndpoints([entry]) })
  const first = await app.request('/clients/forum/v1/chat/completions', { messages })
  const second = await app.request('/clients/forum/v1/chat/completions', { messages, chat_id: 'ignored-by-fixed-id' })
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.deepEqual(app.calls.map(call => call.chatId), ['stb-forum', 'stb-forum'])
  assert.equal(app.calls[0].taskId, 'default')
})

test('HTTP aliases never fall back on missing chat, unknown/disabled registration or conflicting client', async t => {
  const app = await server(t, { plainCompat: { enabled: true, chatId: 'must-not-use', clientId: 'yuzi-phone' } })
  const body = { messages, chat_id: 'chat' }
  assert.equal((await app.request('/clients/unknown/v1/chat/completions', body)).status, 404)
  const noChat = await app.request('/clients/yuzi-phone/v1/chat/completions', { messages })
  assert.equal(noChat.data.error.code, 'missing_chat_id')
  const conflict = await app.request('/clients/yuzi-phone/v1/chat/completions', { ...body, dsh_session: { protocol_version: 1, chat_id: 'chat', client_id: 'shujuku' } })
  assert.equal(conflict.status, 409)
  assert.equal((await app.request('/clients/yuzi-phone/v1/bridge/status')).status, 403)
  app.config.clientEndpoints[0] = { ...routes[0], enabled: false }
  assert.equal((await app.request('/clients/yuzi-phone/v1/models')).status, 403)
  assert.equal(app.calls.length, 0)
})
