import test from 'node:test'
import assert from 'node:assert/strict'
import { start, postDsh, dsh } from './session.fixture.mjs'

for (const shared of [true, false]) {
  test('initial_generate reuses the managed binding, shared=' + shared, async t => {
    const app = await start({}, { clientEndpoints: [{ id: 'baibaohui', label: 'test', enabled: true, taskId: 'manga', persistentSession: shared }] })
    t.after(app.close)
    const caps = await (await fetch(app.base + '/v1/bridge/capabilities')).json()
    assert.equal(caps.managed_sessions?.initial_generate, true, JSON.stringify(caps))
    const send = async (chat_id, request_id, reuse_binding = true) => {
      const { json, response, text } = await postDsh(app.base + '/clients/baibaohui', {
        model: 'dsh-default',
        messages: [{ role: 'system', content: 'spec-' + request_id }, { role: 'user', content: 'go' }],
        dsh_session: dsh({ chat_id, request_id, reuse_binding, action: 'generate', fixed_message_count: 1, fixed_message_types: ['spec'] }),
      })
      assert.equal(response.status, 200, text)
      assert.equal(json.dsh_session.shared, shared)
      return json.dsh_session.session_id
    }
    const first = await send('a', 'one')
    assert.ok(first)
    assert.equal(await send('a', 'two'), first)
    assert.equal(await send('a', 'two'), first)
    assert.equal(await send('b', 'three') === first, shared)
    assert.notEqual(await send('a', 'four', false), first)
  })
}
