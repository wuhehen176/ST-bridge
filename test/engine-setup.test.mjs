import assert from 'node:assert/strict'
import test from 'node:test'
import { BridgeEngine, leadingSystemMessages } from '../lib/engine.js'

function engineWithPresets(overrides = {}) {
  const ctx = {
    agents: {},
    get(name) {
      if (name === 'agentPresets') {
        return { mount: async () => {} }
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'p', model: 'm' }) }
      }
      if (name === 'llm') {
        return { resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'high' }] } }) }
      }
      return undefined
    },
  }
  return new BridgeEngine(ctx, { agentPreset: 'st-bridge', ...overrides }, { listChats: () => [] }, () => {})
}

test('bridge setup keeps preset tools, strips runtime contexts, and injects fixed rules', async () => {
  const engine = engineWithPresets()
  const sessionId = 'session-test'
  engine.runtimeFor(sessionId, [
    { type: 'prefix', role: 'system', text: 'PREFIX_RULE' },
    { type: 'spec', role: 'system', text: 'SPEC_RULE' },
  ]).dynamicSystem = [{ role: 'system', text: 'DYNAMIC_WORLDBOOK' }]
  const setup = engine.setupPreset(sessionId)
  assert.equal(typeof setup, 'function')

  const listeners = new Map()
  const agentCtx = {
    on(name, listener) {
      listeners.set(name, listener)
    },
  }
  await setup(agentCtx)
  const assemble = listeners.get('system-prompt/assemble')
  const request = listeners.get('agent/request')
  assert.equal(typeof assemble, 'function')
  assert.equal(typeof request, 'function')

  const assembled = {
    sections: [
      { name: 'deployment:persona-prefix', text: 'BRIDGE' },
      { name: 'harness:identity', text: 'SHOULD_BE_DROPPED' },
      { name: 'tool:bash', text: 'TOOL_SECTION' },
    ],
    contexts: [{ name: 'working-directory', text: 'D:\\AIGC\\MOSS' }],
    tools: [{ name: 'ops_bash' }, { name: 'ffmpeg_probe' }],
  }
  const result = await assemble({}, {}, async () => assembled)
  assert.deepEqual(result.sections.map(section => section.name), [
    'deployment:persona-prefix',
    'st-bridge:fixed-rules',
    'st-bridge:dynamic-system',
  ])
  assert.match(result.sections[1].text, /PREFIX_RULE/)
  assert.match(result.sections[1].text, /SPEC_RULE/)
  assert.match(result.sections[2].text, /DYNAMIC_WORLDBOOK/)
  assert.deepEqual(result.contexts, [])
  assert.deepEqual(result.tools, assembled.tools)
  assert.match(engine.runtimeFor(sessionId).renderedSystemText, /DYNAMIC_WORLDBOOK/)
  const execute = listeners.get('tools/pre-execute')
  assert.equal(typeof execute, 'function')
  assert.deepEqual(await execute({ name: 'ops_bash' }, async () => ({ kind: 'allow' })), { kind: 'allow' })

  engine.runtimeFor(sessionId).params = { temperature: 0.6, maxTokens: 512 }
  const requestResult = await request({}, async () => ({ provider: 'p', model: 'm' }))
  assert.equal(requestResult.temperature, 0.6)
  assert.equal(requestResult.maxTokens, 512)

  engine.runtimeFor(sessionId).params = { reasoningEffort: 'max' }
  const unsupported = await request({}, async () => ({ provider: 'p', model: 'm' }))
  assert.equal(unsupported.reasoningEffort, undefined)

  engine.runtimeFor(sessionId).params = { reasoningEffort: 'high' }
  const supported = await request({}, async () => ({ provider: 'p', model: 'm' }))
  assert.equal(supported.reasoningEffort, 'high')

  const fallback = engine.augmentProtocolAssembly(assembled, 'session-st-manual')
  assert.deepEqual(fallback.sections.map(section => section.name), [
    'deployment:persona-prefix',
    'st-bridge:turn-policy',
  ])
  assert.deepEqual(fallback.tools, assembled.tools)
  assert.deepEqual(fallback.contexts, [])

  const externalRuntime = engine.runtimeFor('session-external')
  externalRuntime.externalTools = { schemas: [{ name: 'caller_tool' }], stopped: false }
  const externalListeners = new Map()
  await engine.setupPreset('session-external')({
    on(name, listener) { externalListeners.set(name, listener) },
  })
  const external = await externalListeners.get('system-prompt/assemble')({}, {}, async () => assembled)
  assert.deepEqual(external.tools, [{ name: 'caller_tool' }])
})

test('DSH system updates keep JSON-safe stable section orders across both assembly hooks', async () => {
  const engine = engineWithPresets()
  const id = 'session-st-order'
  const runtime = engine.runtimeFor(id, [{ type: 'spec', role: 'system', text: '{{literal}}' }])
  Object.assign(runtime, {
    protocol: true, skillText: 'skill', dynamicSystem: [{ role: 'system', text: 'world' }],
    managedPreset: { id: 'demo', hash: 'demo', texts: [{ text: 'preset' }] },
  })
  const listeners = new Map()
  engine.installHooks({ on: (name, fn) => listeners.set(name, fn) }, runtime)
  const source = { sections: [
    { name: 'deployment:persona-prefix', order: 0, text: 'prefix' },
    { name: 'deployment:persona-suffix', order: 10200, text: 'suffix' },
  ] }
  const local = await listeners.get('system-prompt/assemble')({}, {}, async () => source)
  const global = engine.augmentProtocolAssembly(local, id)
  assert.deepEqual(global.sections, local.sections)
  const sections = global.sections
  assert.deepEqual(sections.map(s => s.name), [
    'deployment:persona-prefix', 'deployment:persona-suffix', 'st-bridge:fixed-preset',
    'st-bridge:skill', 'st-bridge:fixed-rules', 'st-bridge:dynamic-system', 'st-bridge:turn-policy',
  ])
  // DSH persists order even when an extension omitted it from the presentation.
  const metadata = sections.map(({ name, order }) => ({ name, order }))
  assert.deepEqual(JSON.parse(JSON.stringify(metadata)), metadata)
  assert.ok(sections.every((s, i) => Number.isFinite(s.order) && (!i || s.order > sections[i - 1].order)))
  assert.equal(sections[4].interpolate, false)
  assert.match(sections[4].text, /{{literal}}/)
  runtime.skillText = ''
  runtime.managedPreset = null
  const next = engine.augmentProtocolAssembly(source, id)
  assert.deepEqual(next.sections.slice(2), sections.slice(4))
  assert.equal(engine.augmentProtocolAssembly({ sections: [] }, 'session-st-restored').sections[0].order, sections.at(-1).order)
})

test('per-plugin model, preset, cwd and max tokens override DSH defaults', async () => {
  const mounted = []
  const ctx = {
    agents: {},
    get(name) {
      if (name === 'agentPresets') {
        return { defaultId: 'dsh-default-preset', mount: async (_agentCtx, preset) => { mounted.push(preset) } }
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'dsh-provider', model: 'dsh-model' }) }
      }
      if (name === 'workspaceRegistry') {
        return { list: () => [{ path: 'D:/AIGC/ST' }, { path: 'D:/AIGC/MOSS' }] }
      }
      return undefined
    },
  }
  const config = {
    clientEndpoints: [
      { id: 'plugin-a', label: 'A', taskId: 'a', provider: 'vendor', model: 'model-x', agentPreset: 'preset-a', cwd: 'D:/AIGC/MOSS', maxTokens: 2048 },
      { id: 'plugin-b', label: 'B', taskId: 'b' },
    ],
  }
  const engine = new BridgeEngine(ctx, config, { listChats: () => [] }, () => {})

  assert.deepEqual(await engine.resolveAgentOptions(undefined, 'plugin-a'), { provider: 'vendor', model: 'model-x', maxTokens: 2048 })
  assert.deepEqual(await engine.resolveAgentOptions(512, 'plugin-a'), { provider: 'vendor', model: 'model-x', maxTokens: 512 })
  assert.deepEqual(await engine.resolveAgentOptions(undefined, 'plugin-b'), { provider: 'dsh-provider', model: 'dsh-model' })
  assert.equal(engine.presetFor('plugin-a'), 'preset-a')
  assert.equal(engine.presetFor('plugin-b'), 'dsh-default-preset')
  assert.equal(engine.effectiveCwd('D:/AIGC/MOSS'), 'D:/AIGC/MOSS')
  assert.equal(engine.effectiveCwd('D:/not-a-workspace'), 'D:/AIGC/ST')
  assert.equal(engine.effectiveCwd(), 'D:/AIGC/ST')

  await engine.setupPreset('session-test', engine.runtimeFor('session-test'), 'preset-a')({ on() {} })
  assert.deepEqual(mounted, ['preset-a'])
})

test('earlyTurnFailure detects a policy error that has no user message event', () => {
  const engine = engineWithPresets()
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    {
      type: 'turn/end',
      data: {
        turn: 1,
        reason: {
          kind: 'error',
          error: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'does not support reasoning effort "max"' },
        },
      },
    },
  ]
  const failure = engine.earlyTurnFailure(events, 0)
  assert.equal(failure.ok, false)
  assert.equal(failure.code, 'UNSUPPORTED_REASONING_EFFORT')
  assert.equal(engine.earlyTurnFailure(events, 2), undefined)
})

test('turnFailure maps unsupported reasoning effort to a clear 400', () => {
  const engine = engineWithPresets()
  const error = engine.turnFailure({
    ok: false,
    message: 'provider "lunaroute" model "deepseek-4.1-flash" does not support reasoning effort "max"',
    code: 'UNSUPPORTED_REASONING_EFFORT',
  })
  assert.equal(error.status, 400)
  assert.equal(error.code, 'unsupported_reasoning_effort')
})

test('filled protocol snapshots replace owned system nodes with rendered text and retain conversations', () => {
  const engine = engineWithPresets({ systemSnapshot: { mode: 'filled' } })
  const id = 'session-st-snapshot-test'
  const runtime = engine.runtimeFor(id)
  runtime.protocol = true
  runtime.renderedSystemText = 'RENDERED'
  runtime.dynamicSystem = [{ role: 'system', text: 'LATEST' }]
  const events = [
    { type: 'system/message', data: { message: { content: [{ type: 'text', text: '<<<FIXED_RULE old' }] } } },
    { type: 'user/message', data: { message: { content: [{ type: 'text', text: 'USER' }] } } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ANSWER' }] } } },
    { type: 'system/message', data: { message: { content: [{ type: 'text', text: '<<<DYNAMIC_SYSTEM old' }] } } },
  ]
  const initial = structuredClone(events)
  const session = {
    surface: { nodes: [0, 1, 2, 3] },
    eventAt: seq => events[seq],
    append(type, data, options) {
      const target = options.surfaceOp.startSeq
      assert.equal(options.surfaceOp.endSeq, target)
      assert.deepEqual(options.sourceEventSeqs, [target])
      assert.equal(events[target].type, 'system/message')
      const index = this.surface.nodes.indexOf(target)
      assert.ok(index >= 0)
      this.surface.nodes[index] = events.length
      events.push({ type, data })
    },
  }
  engine.handles.set(id, { agent: { session } })
  assert.equal(engine.replaceProtocolSystemSnapshot(runtime, { turn: 8, step: 1 }), 2)
  assert.deepEqual(events.slice(0, initial.length), initial)
  assert.ok(session.surface.nodes.includes(1))
  assert.ok(session.surface.nodes.includes(2))
  const visible = session.surface.nodes.map(seq => JSON.stringify(events[seq])).join('\n')
  assert.match(visible, /RENDERED/)
  assert.match(visible, /USER/)
  assert.match(visible, /ANSWER/)
})

test('legacy sessions are untouched and unsupported filled projection fails explicitly', () => {
  const engine = engineWithPresets({ systemSnapshot: { mode: 'filled' } })
  assert.equal(engine.replaceProtocolSystemSnapshot(engine.runtimeFor('session-legacy'), {}), 0)
  const runtime = engine.runtimeFor('session-st-unsupported')
  runtime.protocol = true
  runtime.renderedSystemText = 'RENDERED'
  engine.handles.set(runtime.sessionId, { agent: { session: {} } })
  assert.throws(() => engine.replaceProtocolSystemSnapshot(runtime, { turn: 1, step: 1 }),
    error => error.code === 'system_snapshot_unavailable')
})

test('leading system blocks are taken from the full dynamic group, not the trimmed diff', () => {
  const messages = [
    { role: 'system', text: '<<<STB-KEEP>>>WORLDBOOK' },
    { role: 'system', text: 'STYLE_002' },
    { role: 'user', text: 'TARGET_TEXT' },
  ]
  assert.deepEqual(leadingSystemMessages(messages).map(message => message.text), ['WORLDBOOK', 'STYLE_002'])
  assert.deepEqual(leadingSystemMessages(messages.slice(2)), [])
})

test('dedicated surface compacts the conversation tail separately from a protected system head',()=>{
 const engine=engineWithPresets(),events=[{type:'system/message',data:{text:'OLD_RULES'}},{type:'user/message',data:{text:'OLD_TASK'}},{type:'assistant/message',data:{text:'OLD_RESULT'}}]
 const original=structuredClone(events),nodes=[0,1,2]
 const session={surface:{nodes},eventAt:seq=>events[seq],append(type,data,options){
  if(type==='system/message') {
    assert.ok(data.turn>0,'format v4 system/message turn must be positive')
    assert.ok(Number.isInteger(data.step)&&data.step>0,'format v4 system/message step must be positive')
  }
  const op=options.surfaceOp,start=nodes.indexOf(op.startSeq),end=nodes.indexOf(op.endSeq)
  if(start===0 && events[nodes[0]].type==='system/message') assert.equal(end,0)
  const seq=events.length;events.push({type,data});nodes.splice(start,end-start+1,seq)
 }}
 engine.handles.set('session-st-dedicated-unit',{agent:{session}})
 engine.clearDedicatedHistory('session-st-dedicated-unit')
 assert.deepEqual(events.slice(0,3),original)
 assert.ok(nodes.every(seq=>seq>=3))
 assert.throws(()=>engine.assertDedicatedSurface('missing'),error=>error.code==='dedicated_surface_unavailable')
})
