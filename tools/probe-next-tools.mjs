import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { protocolMethods } from '../lib/engine/protocol-methods.js'
import { ExternalTools } from '../lib/external-tools.js'
import { installExternalRegistry } from '../lib/tool-registry.js'

export async function probeNext({ load, root, Context, createScope, ToolRuntime }) {
  const { SystemPrompt } = await load('dsh-system-prompt')
  const { NativeToolRegistry } = await load('dsh-tool-registry-native')
  const { ToolStep } = await import(pathToFileURL(resolve(root, 'dsh-tools/lib/pipeline.js')).href)
  const ctx = new Context()
  const blank = { get: () => '' }
  const system = new SystemPrompt(ctx, { personaPrefix: blank, personaSuffix: blank })
  new ToolRuntime(ctx)
  ctx.tools.setRoot(new NativeToolRegistry())
  let forbidden = 0
  const schema = name => ({ name, description: 'Probe', parameters: { type: 'object', properties: {} } })
  const extra = name => ({
    ...schema(name),
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    execute: () => { forbidden++; return 'unexpected' },
  })
  const removeGlobal = ctx.tools.register(extra('inherited'))
  const agent = { id: 'probe' }
  const scope = createScope(ctx, agent)
  agent.ctx = scope.ctx
  const tools = scope.ctx.tools
  const runtime = { fixedRules: [], dynamicSystem: [] }
  protocolMethods.installHooks(scope.ctx, runtime)
  const chat = { sessionId: agent.id }
  const bridge = new ExternalTools({
    store: { getChat: () => chat, updateChat: (_, patch) => Object.assign(chat, patch) },
    runtimeFor: () => runtime, log: message => assert.fail(message),
  })
  function begin(schemas) {
    const live = { agent, sessionId: agent.id, scope: { scopeKey: agent.id }, schemas, timeoutMs: 5000, disposers: [] }
    runtime.externalTools = live
    bridge.live.set(agent.id, live)
    installExternalRegistry(live, bridge.execute.bind(bridge))
    return live
  }
  const end = () => bridge.cancel(agent.id, false)
  const local = tools.register(extra('local_extra'))
  const initial = () => assert.deepEqual(tools.getAll(agent).map(t => t.name).sort(), ['inherited', 'local_extra'])
  initial()
  try {
    const schemas = Array.from({ length: 128 }, (_, i) => schema('client_' + i))
    const live = begin(schemas)
    const step = ToolStep.capture(ctx.tools, agent)
    const assembly = await system.assemble({ scope: agent, toolStep: step })
    assert.deepEqual(assembly.tools.map(t => t.name).sort(), schemas.map(t => t.name).sort())
    assert.deepEqual(ctx.tools.getAll().map(t => t.name), ['inherited'])
    const call = async (name, toolStep) => {
      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: 'probe-call', name, arguments: '{}' }],
        signal: new AbortController().signal, agent, toolStep,
      })
      return batch.results[0].result
    }
    for (const name of ['inherited', 'local_extra']) {
      assert.ok(ctx.tools.checkGuards({ name, agent }))
      assert.equal((await call(name, step)).isError, true)
      assert.equal((await call(name)).isError, true)
    }
    assert.equal(forbidden, 0)
    const pending = call('client_127', step)
    for (let i = 0; i < 100 && !live.waiting; i++) await delay(5)
    assert.equal(chat.externalToolPending?.call.function.name, 'client_127')
    live.waiting.resolve('fixture-result')
    live.waiting = null
    assert.equal((await pending).value, 'fixture-result')
    end()
    initial()
    assert.equal(ctx.tools.checkGuards({ name: 'local_extra', agent }), undefined)
    console.log('PASS: 128 declarations, scoped isolation, guard, batch dispatch, callback and restoration')

    assert.throws(() => begin([schema('first'), schema('local_extra')]), /local_extra/)
    end()
    initial()
    local()
    begin([schema('client')])
    const late = tools.register(extra('late'))
    await assert.rejects(system.assemble({ scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) }),
      { code: 'tool_registry_mismatch' })
    late()
    end()
    console.log('PASS: name collision, partial rollback and late tool rejection')

    const { PtcToolRegistry } = await load('dsh-tool-registry-ptc')
    new PtcToolRegistry(scope.ctx, { name: 'run_code' }).mountRoot()
    assert.throws(() => begin([schema('client')]), /PTC/)
    end()
    assert.deepEqual(tools.getAll(agent).map(t => t.name), ['run_code'])
    console.log('PASS: PTC mismatch refused, original entry retained')
  } finally {
    end()
    await scope.dispose()
    removeGlobal()
  }
}
