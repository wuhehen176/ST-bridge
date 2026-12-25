import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PanelController, applyPersistedSettings, registerPanelRpc, sanitizeSettings } from '../lib/panel.js'
import { apply, normalizeConfig } from '../index.js'

test('content matching is opt-in and survives partial settings updates', () => {
  const config = normalizeConfig({})
  assert.equal(config.snapshotDiff.matchContent, false)
  const { settings: saved } = sanitizeSettings({ snapshotDiff: { matchContent: true } }, config)
  assert.equal(normalizeConfig(saved).snapshotDiff.matchContent, true)
  assert.equal(sanitizeSettings({ snapshotDiff: { enabled: true } }, saved).settings.snapshotDiff.matchContent, true)
  assert.throws(() => sanitizeSettings({ snapshotDiff: { matchContent: 'yes' } }, config))
})

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'bbh-panel-'))
}

function baseConfig(dir) {
  return normalizeConfig({ stateDir: dir, cwd: dir, port: 43121 })
}

test('saving a different host keeps the active listener address until restart', { timeout: 5000 }, async t => {
  const dir = tempDir()
  let rpc, dispose
  t.after(() => {
    dispose?.()
    rmSync(dir, { recursive: true, force: true })
  })
  apply({
    effect(start) { dispose = start() },
    connection: { rpc: { handle(_channel, listener) { rpc = listener; return () => {} } } },
  }, { stateDir: dir, cwd: dir, host: '127.0.0.1', port: 0 })
  let status = (await rpc('status')).value
  for (let attempt = 0; !status.active && attempt < 100; attempt++) {
    await delay(10)
    status = (await rpc('status')).value
  }
  assert.equal(status.active?.host, '127.0.0.1')

  const saved = (await rpc('save', { host: 'localhost' })).value
  assert.equal(saved.restart_required, true)
  assert.equal(saved.status.service.host, 'localhost')
  assert.deepEqual(saved.status.active, status.active)

  const restarted = await rpc('action', { action: 'restart' })
  assert.equal(restarted.ok, true)
  assert.equal((await rpc('status')).value.active?.host, 'localhost')
})

test('sanitizeSettings validates and normalizes panel fields', () => {
  const dir = tempDir()
  try {
    const config = baseConfig(dir)
    const { settings } = sanitizeSettings({
      host: '127.0.0.1',
      port: 43210,
      provider: 'lunaroute',
      model: 'deepseek-4.1-flash',
      maxTokens: 8192,
      requestTimeoutMs: 60000,
      corsOrigins: 'http://localhost:8000\nhttp://127.0.0.1:8000',
      allowLegacyPlain: true,
    }, config)
    assert.equal(settings.port, 43210)
    assert.equal(settings.provider, 'lunaroute')
    assert.deepEqual(settings.corsOrigins, ['http://localhost:8000', 'http://127.0.0.1:8000'])
    assert.equal(settings.allowLegacyPlain, true)
    assert.throws(() => sanitizeSettings({ host: '0.0.0.0' }, config), /allowRemote/)
    const remote = sanitizeSettings({ host: '0.0.0.0', allowRemote: true }, config)
    assert.equal(remote.settings.host, '0.0.0.0')
    const allowed = sanitizeSettings({ allowedClientIds: 'yuzi-phone\nshujuku' }, config)
    assert.deepEqual(allowed.settings.allowedClientIds, ['yuzi-phone', 'shujuku'])
    const filled = sanitizeSettings({ systemSnapshot: { mode: 'filled' } }, config)
    assert.equal(filled.settings.systemSnapshot.mode, 'filled')
    const invalid = sanitizeSettings({ systemSnapshot: { mode: 'bogus' } }, config)
    assert.equal(invalid.settings.systemSnapshot.mode, 'native')
    const cleanup = sanitizeSettings({ inputCleanup: { tags: ['<雪>', 'rain'] } }, config)
    assert.deepEqual(cleanup.settings.inputCleanup.tags, ['雪', 'rain'])
    assert.throws(() => sanitizeSettings({ inputCleanup: { tags: ['bad tag'] } }, config), /标签名无效/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PanelController saves, redacts token, and reloads persisted settings', () => {
  const dir = tempDir()
  try {
    const config = baseConfig(dir)
    const chats = []
    const store = {
      listChats: () => chats,
      getChat: () => undefined,
      clearAll: () => 0,
    }
    const engine = {
      capabilities: () => ({ object: 'bridge.capabilities' }),
      resetScoped: () => ({ ok: true }),
      clearRules: () => ({ ok: true }),
    }
    const serverControl = {
      isRunning: () => true,
      start: async () => {},
      stop: async () => {},
      restart: async () => {},
    }
    const panel = new PanelController({
      ctx: {}, config, store, engine, serverControl, log: () => {}, version: '0.3.0',
    })
    const saved = panel.save({
      settings: {
        port: 43211,
        provider: 'lunaroute',
        model: 'deepseek-4.1-flash',
        authToken: 'secret-token',
        allowLegacyPlain: true,
        clientEndpoints: [{ id: 'phone-test', label: '手机测试', taskId: 'phone', enabled: true }],
      },
    })
    assert.equal(saved.ok, true)
    assert.equal(saved.restart_required, true)
    assert.equal(config.port, 43211)
    assert.equal(config.authToken, 'secret-token')
    chats.push({ chatId: 'one', snapshot: { turn: 1 } }, { chatId: 'two', sharedChats: { a: { snapshot: {} } } }, { chatId: 'three' })
    assert.deepEqual(panel.status().chats.map(chat => chat.has_snapshot), [true, true, false])
    chats.length = 0
    assert.equal(panel.status().service.authTokenSet, true)
    assert.equal(panel.status().service.clientEndpoints[0].id, 'phone-test')
    assert.deepEqual(panel.status().service.defaults.inputCleanupTags, ['bbi_image'])
    assert.deepEqual(panel.status().service.systemSnapshot.modes, ['native', 'filled', 'empty'])

    const file = join(dir, 'settings.json')
    assert.equal(existsSync(file), true)
    const persisted = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(persisted.authToken, 'secret-token')

    const raw = panel.raw()
    assert.equal(raw.settings.authToken, '')
    assert.equal(raw.authTokenSet, true)

    panel.save({ settings: { authToken: '' } })
    assert.equal(config.authToken, 'secret-token')
    panel.save({ settings: { clearAuthToken: true } })
    assert.equal(config.authToken, '')

    const reload = baseConfig(dir)
    reload.authToken = 'from-cordis-patch'
    const applied = applyPersistedSettings(reload)
    assert.equal(applied.applied, true)
    assert.equal(reload.port, 43211)
    assert.equal(reload.authToken, '')
    assert.deepEqual(reload.clientEndpoints, [{ id: 'phone-test', label: '手机测试', taskId: 'phone', enabled: true }])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PanelController clears plugin windows when persistent session changes', () => {
  const dir = tempDir()
  try {
    const config = baseConfig(dir)
    config.clientEndpoints = [{ id: 'yuzi-phone', label: '玉子手机', taskId: 'phone', enabled: true }]
    const reset = []
    const engine = {
      capabilities: () => ({ object: 'bridge.capabilities' }),
      resetScoped: () => ({ ok: true }),
      clearRules: () => ({ ok: true }),
      sharedKeyFor: id => `shared:${id}`,
      queues: new Map(),
      resetClient: id => { reset.push(id) },
    }
    const panel = new PanelController({
      ctx: {}, config, store: { listChats: () => [] }, engine,
      serverControl: { isRunning: () => true, start: async () => {}, stop: async () => {}, restart: async () => {} },
      log: () => {}, version: '0.16.6',
    })
    panel.save({
      settings: {
        clientEndpoints: [{
          id: 'yuzi-phone', label: '玉子手机', taskId: 'phone', enabled: true, persistentSession: true,
        }],
      },
    })
    assert.deepEqual(reset, ['yuzi-phone'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PanelController refuses a persistent-session switch while a plugin chat is busy', () => {
  const dir = tempDir()
  try {
    const config = baseConfig(dir)
    config.clientEndpoints = [{ id: 'yuzi-phone', label: '玉子手机', taskId: 'phone', enabled: true }]
    const queues = new Map([['scope:busy', true]])
    const engine = {
      capabilities: () => ({ object: 'bridge.capabilities' }),
      sharedKeyFor: id => `shared:${id}`,
      queues,
      resetClient: () => { throw new Error('must not reset') },
    }
    const panel = new PanelController({
      ctx: {}, config,
      store: { listChats: () => [{ clientId: 'yuzi-phone', scopeKey: 'scope:busy', chatId: 'chat-a' }] },
      engine,
      serverControl: { isRunning: () => true, start: async () => {}, stop: async () => {}, restart: async () => {} },
      log: () => {}, version: '0.16.6',
    })
    assert.throws(() => panel.save({
      settings: {
        clientEndpoints: [{
          id: 'yuzi-phone', label: '玉子手机', taskId: 'phone', enabled: true, persistentSession: true,
        }],
      },
    }), /还有请求未结束|chat_busy/)
    assert.notEqual(config.clientEndpoints[0].persistentSession, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('registerPanelRpc uses the DSH connection channel when available', async () => {
  let channel
  let handler
  let disposed = false
  const ctx = {
    connection: {
      rpc: {
        handle(name, fn) {
          channel = name
          handler = fn
          return () => { disposed = true }
        },
      },
    },
  }
  const panel = { call: async (endpoint, payload) => ({ ok: true, value: { endpoint, payload } }) }
  const dispose = registerPanelRpc(ctx, panel, () => {})
  assert.equal(channel, '/st-bridge')
  assert.equal(typeof handler, 'function')
  const result = await handler('status', { a: 1 })
  assert.equal(result.value.endpoint, 'status')
  dispose()
  assert.equal(disposed, true)
})

test('agent presets are exposed for the model dropdown', async () => {
  const dir = tempDir()
  try {
    const config = normalizeConfig({ stateDir: dir, cwd: dir, port: 43121 })
    const service = {
      get defaultId() { return 'st-bridge' },
      async list() {
        return [
          { id: 'st-bridge', name: 'ST-bridge', description: 'ST-bridge 专用预设', order: 1 },
          { id: 'broken-preset', name: 'Broken', order: 2, broken: 'activation failed' },
        ]
      },
    }
    const panel = new PanelController({
      ctx: { get: name => name === 'agentPresets' ? service : undefined },
      config,
      store: { listChats: () => [] },
      engine: {},
      serverControl: { isRunning: () => false, start: async () => {}, stop: async () => {}, restart: async () => {} },
      log: () => {},
      version: '0.14.6',
    })
    const result = await panel.call('agent_presets', {})
    assert.equal(result.ok, true)
    assert.equal(result.value.available, true)
    assert.equal(result.value.current, config.agentPreset)
    assert.equal(result.value.defaultId, 'st-bridge')
    assert.deepEqual(result.value.presets.map(item => item.id), ['st-bridge', 'broken-preset'])
    assert.equal(result.value.presets[1].broken, 'activation failed')

    const fallback = new PanelController({
      ctx: {}, config, store: { listChats: () => [] }, engine: {},
      serverControl: { isRunning: () => false, start: async () => {}, stop: async () => {}, restart: async () => {} },
      log: () => {}, version: '0.14.6',
    })
    const missing = await fallback.call('agent_presets', {})
    assert.equal(missing.value.available, false)
    assert.deepEqual(missing.value.presets, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('model catalog and workspace list drive per-plugin dropdowns', async () => {
  const dir = tempDir()
  try {
    const config = normalizeConfig({ stateDir: dir, cwd: 'D:/AIGC/ST', port: 43121 })
    const ctx = {
      get(name) {
        if (name === 'agentDefaultModel') {
          return { currentSelection: () => ({ provider: 'vendor', model: 'model-default' }) }
        }
        if (name === 'workspaceRegistry') {
          return {
            list: () => [
              { path: 'D:/AIGC/ST', name: 'ST' },
              { path: 'D:/AIGC/MOSS' },
              { path: 'D:/AIGC/ST', name: 'duplicate' },
            ],
          }
        }
        return undefined
      },
      llm: {
        async listProviders() {
          return [
            { id: 'vendor', name: 'Vendor' },
            { id: 'second', name: '' },
          ]
        },
        async listModels(provider) {
          if (provider === 'vendor') return [{ id: 'model-a', name: 'Model A', description: 'A' }, { id: 'model-b' }]
          throw new Error('provider offline')
        },
      },
    }
    const panel = new PanelController({
      ctx, config,
      store: { listChats: () => [] },
      engine: {},
      serverControl: { isRunning: () => false, start: async () => {}, stop: async () => {}, restart: async () => {} },
      log: () => {},
      version: '0.16.0',
    })

    const catalog = await panel.call('model_catalog', {})
    assert.equal(catalog.ok, true)
    assert.equal(catalog.value.available, true)
    assert.deepEqual(catalog.value.default, { provider: 'vendor', model: 'model-default' })
    assert.deepEqual(catalog.value.providers.map(group => group.id), ['vendor', 'second'])
    assert.deepEqual(catalog.value.providers[0].models.map(model => model.id), ['model-a', 'model-b'])
    assert.deepEqual(catalog.value.providers[1].models, [])

    const workspaces = await panel.call('workspaces', {})
    assert.equal(workspaces.ok, true)
    assert.equal(workspaces.value.available, true)
    assert.equal(workspaces.value.current, 'D:/AIGC/ST')
    assert.deepEqual(workspaces.value.workspaces, [
      { path: 'D:/AIGC/ST', name: 'ST' },
      { path: 'D:/AIGC/MOSS', name: 'D:/AIGC/MOSS' },
    ])

    const fallback = new PanelController({
      ctx: {}, config, store: { listChats: () => [] }, engine: {},
      serverControl: { isRunning: () => false, start: async () => {}, stop: async () => {}, restart: async () => {} },
      log: () => {}, version: '0.16.0',
    })
    assert.equal((await fallback.call('model_catalog', {})).value.available, false)
    assert.equal((await fallback.call('workspaces', {})).value.available, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PanelController actions require confirmation for destructive operations', async () => {
  const dir = tempDir()
  try {
    const config = baseConfig(dir)
    const chat = {
      clientId: 'yuzi-phone', taskId: 'qq', chatId: 'chat-1', sessionId: 'session-st-x',
      title: '玉子手机 · 测试', fixedRules: [{ type: 'spec', role: 'system', text: 'RULE' }],
      knownMessages: [], previousSessions: [], updatedAt: new Date().toISOString(),
    }
    const store = {
      listChats: () => [chat],
      getChat: () => chat,
      clearAll: () => 1,
    }
    const calls = []
    const engine = {
      capabilities: () => ({ object: 'bridge.capabilities' }),
      resetScoped: scope => { calls.push(['reset', scope]); return { ok: true } },
      clearRules: scope => { calls.push(['clear', scope]); return { ok: true } },
    }
    const serverControl = { isRunning: () => true, start: async () => {}, stop: async () => {}, restart: async () => {} }
    const panel = new PanelController({ ctx: {}, config, store, engine, serverControl, log: () => {}, version: '0.3.0' })

    const rules = panel.rules({ client_id: 'yuzi-phone', chat_id: 'chat-1', task_id: 'qq' })
    assert.equal(rules.fixed_rules[0].text, 'RULE')
    await panel.action({ action: 'reset_binding', client_id: 'yuzi-phone', chat_id: 'chat-1', task_id: 'qq' })
    assert.equal(calls[0][0], 'reset')
    await panel.action({ action: 'clear_rules', client_id: 'yuzi-phone', chat_id: 'chat-1', task_id: 'qq' })
    assert.equal(calls[1][0], 'clear')

    await assert.rejects(() => panel.action({ action: 'clear_bindings' }), /RESET/)
    const cleared = await panel.action({ action: 'clear_bindings', confirm: 'RESET' })
    assert.equal(cleared.removed, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enable mobile access persists a LAN host, generates a token and restarts', async () => {
  const dir = tempDir()
  try {
    const config = normalizeConfig({ stateDir: dir, cwd: dir, port: 43121 })
    let restarts = 0
    const serverControl = {
      isRunning: () => true,
      address: () => ({ host: '0.0.0.0', port: 43121 }),
      start: async () => {},
      stop: async () => {},
      restart: async () => { restarts += 1 },
    }
    const panel = new PanelController({
      ctx: {}, config, store: {}, engine: { capabilities: () => ({}) }, serverControl, log: () => {}, version: '0.9.5',
    })
    const result = await panel.action({ action: 'enable_mobile_access' })
    assert.equal(result.ok, true)
    assert.equal(restarts, 1)
    assert.equal(config.host, '0.0.0.0')
    assert.equal(config.allowRemote, true)
    assert.ok(config.authToken.length >= 32)
    assert.equal(result.token, config.authToken)
    const saved = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
    assert.equal(saved.host, '0.0.0.0')
    assert.equal(saved.allowRemote, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('rotate_auth_token returns the new value once and persists it', async () => {
  const dir = tempDir()
  try {
    const config = normalizeConfig({ stateDir: dir, cwd: dir, port: 43121 })
    const panel = new PanelController({
      ctx: {}, config, store: {}, engine: { capabilities: () => ({}) },
      serverControl: { isRunning: () => true, start: async () => {}, stop: async () => {}, restart: async () => {} },
      log: () => {}, version: '0.9.8',
    })
    const result = await panel.action({ action: 'rotate_auth_token' })
    assert.equal(result.ok, true)
    assert.ok(result.token.length >= 32)
    assert.equal(config.authToken, result.token)
    const saved = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
    assert.equal(saved.authToken, result.token)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('host and panel agree on timeout boundaries and retain different invalid-value handling', () => {
  const config = normalizeConfig({})
  assert.equal(config.requestTimeoutMs, 1_800_000)
  assert.equal(config.toolWaitTimeoutMs, 0)
  for (const key of ['requestTimeoutMs', 'toolWaitTimeoutMs']) {
    for (const value of [5000, 86_400_000]) {
      assert.equal(normalizeConfig({ [key]: value })[key], value)
      assert.equal(sanitizeSettings({ [key]: value }, config).settings[key], value)
    }
    assert.equal(normalizeConfig({ [key]: 86_400_001 })[key], 86_400_000)
    assert.throws(() => sanitizeSettings({ [key]: 86_400_001 }, config))
  }
})

test('tool policy and callback wait limit round trip in panel settings', () => {
  const config = normalizeConfig({})
  const clientEndpoints = [{ id: 'db', label: 'DB', toolPolicy: 'external' }]
  const saved = sanitizeSettings({ toolWaitTimeoutMs: 8000, clientEndpoints }, config).settings
  assert.equal(normalizeConfig(saved).toolWaitTimeoutMs, 8000)
  assert.equal(saved.clientEndpoints[0].toolPolicy, 'external')
  assert.equal(sanitizeSettings({ toolWaitTimeoutMs: 0 }, saved).settings.toolWaitTimeoutMs, 0)
  assert.throws(() => sanitizeSettings({ toolWaitTimeoutMs: 4999 }, config))
  assert.throws(() => sanitizeSettings({ clientEndpoints: [{ ...clientEndpoints[0], toolPolicy: 'mix' }] }, config))
})

test('panel distinguishes bound configuration and current endpoint without exposing raw failure text', async () => {
  const { bindingInfo, recordOutcome, recentFailures } = await import('../lib/session-health.js')
  const engine = {}
  const chat = { sessionId: 'id', agentPreset: 'ptc', cwd: 'old', provider: 'p', model: 'a', configuredSkill: '' }
  const endpoint = { agentPreset: 'standard', cwd: 'new', provider: 'p', model: 'b', skillId: 'skill' }
  const info = bindingInfo(engine, chat, endpoint, {})
  assert.equal(info.model, 'p/a')
  assert.equal(info.agent_preset, 'ptc')
  assert.equal(info.changes.length, 4)
  recordOutcome(engine, 'sample', { code: 'invalid_tool_session', message: 'PRIVATE', status: 400 })
  assert.equal(JSON.stringify(recentFailures(engine)).includes('PRIVATE'), false)
  recordOutcome(engine, 'sample')
  assert.deepEqual(recentFailures(engine), {})
})
