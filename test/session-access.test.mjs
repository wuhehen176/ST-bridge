import assert from 'node:assert/strict'
import test from 'node:test'
import { start, dsh, fixedMessages } from './session.fixture.mjs'

test('selftest endpoints exercise JSON, auth and SSE without requiring a token', async () => {
  const app = await start()
  try {
    app.engine.config.authToken = 'secret-token'
    const headers = {
      origin: 'http://tauri.localhost',
      'content-type': 'application/json',
      'x-stb-selftest': '1',
      authorization: 'Bearer secret-token',
    }
    const post = await fetch(`${app.base}/v1/bridge/selftest`, { method: 'POST', headers, body: JSON.stringify({ ping: 1 }) })
    assert.equal(post.status, 200)
    const body = await post.json()
    assert.equal(body.ok, true)
    assert.equal(body.auth_ok, true)
    assert.equal(body.test_header, '1')
    assert.deepEqual(body.body_keys, ['ping'])
    assert.equal(body.origin, 'http://tauri.localhost')

    const unauth = await fetch(`${app.base}/v1/bridge/selftest`)
    assert.equal(unauth.status, 200)
    assert.equal((await unauth.json()).auth_ok, false)

    const stream = await fetch(`${app.base}/v1/bridge/selftest/stream`)
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/)
    assert.match(await stream.text(), /"stream":true/)
  } finally { await app.close() }
})

test('CORS preflight allows the self-test and future pairing headers', async () => {
  const app = await start()
  try {
    const response = await fetch(`${app.base}/v1/bridge/selftest`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://tauri.localhost',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type,x-stb-selftest,x-stb-pair-request,x-stb-poll-token',
      },
    })
    assert.equal(response.status, 204)
    const allowed = response.headers.get('access-control-allow-headers') ?? ''
    for (const name of ['authorization', 'content-type', 'x-stb-selftest', 'x-stb-pair-request', 'x-stb-poll-token']) {
      assert.match(allowed, new RegExp(name, 'i'))
    }
  } finally { await app.close() }
})

test('pairing endpoints deliver a device token that can chat but cannot manage', async () => {
  const app = await start()
  try {
    app.engine.config.authToken = 'shared-secret'
    const invite = app.pairing.startInvite()
    const requested = await fetch(`${app.base}/v1/bridge/pair/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: invite.code, deviceName: 'Test Phone' }),
    })
    assert.equal(requested.status, 200)
    const pending = await requested.json()
    assert.equal(pending.status, 'pending')
    app.pairing.approve(pending.pairId)

    const polled = await fetch(`${app.base}/v1/bridge/pair/status`, {
      headers: { 'x-stb-pair-request': pending.pairId, 'x-stb-poll-token': pending.pollToken },
    })
    assert.equal(polled.status, 200)
    const delivered = await polled.json()
    assert.ok(delivered.deviceToken)
    assert.equal(polled.headers.get('cache-control'), 'no-store')

    const acked = await fetch(`${app.base}/v1/bridge/pair/ack`, {
      method: 'POST',
      headers: { 'x-stb-pair-request': pending.pairId, 'x-stb-poll-token': pending.pollToken },
    })
    assert.equal((await acked.json()).status, 'active')

    const chat = await fetch(`${app.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${delivered.deviceToken}` },
      body: JSON.stringify({ messages: fixedMessages(), dsh_session: dsh({ chat_id: 'paired-chat', request_id: 'paired-1', action: 'generate', fixed_message_count: 2, fixed_message_types: ['prefix', 'spec'] }) }),
    })
    assert.equal(chat.status, 200, await chat.text())

    const status = await fetch(`${app.base}/v1/bridge/status?chat_id=paired-chat`, {
      headers: { authorization: `Bearer ${delivered.deviceToken}` },
    })
    assert.equal(status.status, 403)
    assert.equal((await status.json()).error.code, 'device_forbidden')
  } finally { await app.close() }
})
