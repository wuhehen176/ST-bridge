import test from 'node:test'
import assert from 'node:assert/strict'
import { installExternalRegistry } from '../lib/tool-registry.js'

function fixture(extra = []) {
  const entries = new Map(extra.map(name => [name, { name }]))
  const root = { get: name => entries.get(name), getAll: () => [...entries.values()] }
  let selected = root
  let guard
  const tools = {
    selectRoot: () => selected,
    selectBaseRoot: () => root,
    getAll: () => selected.getAll(),
    get: name => selected.get(name),
    registered: root.get,
    restrict: () => () => {},
    guard(fn) { guard = fn; return () => { guard = undefined } },
    register(tool) { entries.set(tool.name, tool); return () => entries.delete(tool.name) },
    setHosts(view) {
      const off = view.include(root)
      selected = view
      return () => { selected = root; off() }
    },
  }
  const live = { agent: { ctx: { tools } }, disposers: [], timeoutMs: 5000, schemas: [{ name: 'read' }, { name: 'search' }] }
  return {
    live, tools, entries,
    denied: name => Boolean(guard?.({ name })),
    install: () => installExternalRegistry(live, () => 'client'),
    dispose: () => live.disposers.reverse().forEach(off => off()),
  }
}

test('extra tools are hidden from discovery and lookup, and the execution guard survives filtering', () => {
  const f = fixture(['local'])
  f.install()
  assert.deepEqual(f.tools.getAll().map(t => t.name), ['read', 'search'])
  assert.equal(f.tools.get('local'), undefined)
  assert.equal(f.denied('local'), true)
  assert.equal(f.denied('read'), false)
  assert.equal(f.tools.get('read').execute(), 'client')
  f.entries.set('late', { name: 'late' })
  assert.equal(f.tools.get('late'), undefined)
  assert.equal(f.denied('late'), true)
  f.live.stopped = true
  assert.equal(f.denied('read'), true)
  f.dispose()
  assert.deepEqual([...f.entries.keys()], ['local', 'late'])
  assert.equal(f.tools.get('local').name, 'local')
  assert.equal(f.denied('local'), false)
})

test('incomplete or duplicate declarations report counts and names without tool data', () => {
  const f = fixture()
  f.tools.getAll = () => [{ name: 'read' }, { name: 'unexpected', description: 'secret' }]
  assert.throws(f.install, error => {
    assert.equal(error.status, 409)
    assert.equal(error.code, 'tool_registry_mismatch')
    assert.match(error.message, /声明 2 .*可见 2 .*缺少 search.*额外工具 unexpected/)
    assert.doesNotMatch(error.message, /secret/)
    return true
  })
  f.dispose()
  const duplicate = fixture()
  duplicate.tools.getAll = () => [{ name: 'read' }, { name: 'read' }]
  assert.throws(duplicate.install, /重复 read/)
  duplicate.dispose()
})

test('unsupported or ineffective isolation and replaced definitions fail closed', () => {
  for (const host of [undefined, () => () => {}]) {
    const f = fixture(['local'])
    f.tools.setHosts = host
    assert.throws(f.install, /声明 2 .*可见 3 .*额外工具 local.*隔离/)
    f.dispose()
    assert.deepEqual([...f.entries.keys()], ['local'])
  }
  const f = fixture()
  f.tools.get = name => ({ name })
  assert.throws(f.install, /read 指向其他实现/)
  f.dispose()
})

test('same-scope name collision retains the original tool and removes partial registration', () => {
  const f = fixture(['search'])
  const before = f.tools.get('search')
  assert.throws(f.install, /search 已被当前 Agent 占用/)
  f.dispose()
  assert.deepEqual(f.tools.getAll(), [before])
  assert.equal(f.tools.get('search'), before)
})

test('legacy schema listing is supported but an unverifiable registry is rejected', () => {
  const f = fixture()
  delete f.tools.getAll
  delete f.tools.registered
  f.tools.wireSchemas = () => ({ schemas: f.live.schemas })
  f.install()
  f.dispose()
  const unknown = fixture()
  delete unknown.tools.getAll
  assert.throws(unknown.install, /无法读取/)
  unknown.dispose()
})
