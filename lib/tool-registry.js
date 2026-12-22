import { BridgeError } from './errors.js'

// Preserve the original module entry points for diagnostic scripts.
export { registryNames, toolDetails } from './tool-diagnostics.js'
export { pendingState, pendingError } from './tool-protocol.js'

function names(list) {
  const shown = list.slice(0, 6).map(name => String(name).replace(/[^a-zA-Z0-9_.:-]/g, '?').slice(0, 64))
  return shown.join('、') + (list.length > shown.length ? '等 ' + list.length + ' 个' : '')
}

function mismatch(message) {
  return new BridgeError(409, 'tool_registry_mismatch', message)
}

function compare(allowed, visible) {
  const found = new Set(visible)
  const missing = [...allowed].filter(name => !found.has(name))
  const extra = [...found].filter(name => !allowed.has(name))
  const details = [
    `客户端声明 ${allowed.size} 个工具，Agent 可见 ${visible.length} 个。`,
    missing.length && '缺少 ' + names(missing) + '。',
    extra.length && '额外工具 ' + names(extra) + '。',
  ].filter(Boolean).join('')
  if (found.has('run_code')) throw mismatch(details + '当前为 PTC 入口，请切换到原生工具预设并新建会话。')
  if (found.size !== visible.length) {
    const duplicates = [...new Set(visible.filter((name, i) => visible.indexOf(name) !== i))]
    throw mismatch(details + '工具名重复 ' + names(duplicates) + '。请检查预设。')
  }
  if (missing.length) throw mismatch(details + '请检查预设和工作区。')
  return extra.length ? details : null
}

// NEXT captures ToolStep before system-prompt/assemble. Filter both enumeration
// and lookup in this Agent's scope, retaining any inherited execution-host policy.
function isolate(live, tools, accepts) {
  const previous = tools.selectRoot(live.agent)
  const inheritedHost = previous !== tools.selectBaseRoot(live.agent) ? previous : undefined
  let source
  const off = tools.setHosts({
    include(root) {
      source = inheritedHost ?? root
      return () => { source = undefined }
    },
    getAll(viewer) {
      return source ? source.getAll(viewer).filter(accepts) : []
    },
    get(name, viewer) {
      const entry = source?.get(name, viewer)
      return entry && accepts(entry) ? entry : undefined
    },
  })
  live.disposers.push(off)
  if (typeof off !== 'function') throw mismatch('无法撤销临时工具隔离。')
}

export function installExternalRegistry(live, execute) {
  const { agent, schemas, disposers } = live
  const tools = agent.ctx.tools
  const allowed = new Set(schemas.map(s => s.name))
  const owned = new Map()
  disposers.push(tools.restrict({ allow: [] }))
  disposers.push(tools.guard(exec => live.stopped || !allowed.has(exec.name)
    ? 'Only caller-provided external tools are allowed' : undefined))
  for (const schema of schemas) {
    if (tools.registered?.(schema.name, agent)) {
      throw mismatch(`工具名 ${schema.name} 已被当前 Agent 占用，请更名或更换预设。`)
    }
    const definition = {
      ...schema, isConcurrencySafe: () => false, timeoutMs: live.timeoutMs + 5000,
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: (args, exec) => execute(live, schema.name, args, exec),
    }
    try {
      disposers.push(tools.register(definition))
      owned.set(schema.name, definition)
    } catch {
      throw mismatch(`注册工具 ${schema.name} 失败，请检查同名工具及参数定义。`)
    }
  }

  const accepts = entry => {
    const definition = owned.get(entry?.name)
    return definition && (entry === definition || entry.origin === definition)
  }
  const visible = () => tools.getAll?.(agent) ?? tools.wireSchemas?.(agent)?.schemas
  const entries = visible()
  if (!entries) throw mismatch('无法读取当前 Agent 工具清单，已停止外部工具请求。请检查 DSH 版本。')
  const extras = compare(allowed, entries.map(tool => tool.name))
  if (extras) {
    const unsupported = ['setHosts', 'selectRoot', 'selectBaseRoot', 'get'].some(key => typeof tools[key] !== 'function')
    if (unsupported) throw mismatch(extras + '宿主不支持按 Agent 隔离额外工具，请使用独立的原生工具预设。')
    try {
      isolate(live, tools, accepts)
      const stillVisible = compare(allowed, visible().map(tool => tool.name))
      if (stillVisible || entries.some(({ name }) => !allowed.has(name) && tools.get(name, agent))) {
        throw mismatch('工具隔离复核失败。')
      }
    } catch {
      throw mismatch(extras + '无法安全隔离额外工具，请使用独立的原生工具预设。')
    }
  }
  // NEXT exposes the registered definition or a host wrapper with its origin.
  // Legacy wireSchemas exposes only schemas, so identity checks do not apply.
  const checkIdentity = extras || (typeof tools.registered === 'function' && typeof tools.get === 'function')
  function checkEntry(entry, name) {
    if (checkIdentity && !accepts(entry)) throw mismatch(`工具 ${name} 指向其他实现，已停止请求。请检查同名工具。`)
  }
  if (checkIdentity) {
    for (const name of allowed) checkEntry(tools.get(name, agent), name)
  }
  live.checkDeclarations = declarations => {
    const unexpected = compare(allowed, declarations.map(tool => tool.name))
    if (unexpected) throw mismatch(unexpected + '工具清单已发生变化，已停止请求。')
    for (const entry of declarations) checkEntry(entry, entry.name)
  }
}
