import { BridgeError } from './errors.js'

import { registryNames } from './tool-diagnostics.js'

// Preserve the original module entry points for diagnostic scripts.
export { registryNames, toolDetails } from './tool-diagnostics.js'
export { pendingState, pendingError } from './tool-protocol.js'

export function installExternalRegistry(live, execute) {
  const tools = live.agent.ctx.tools
  const allowed = new Set(live.schemas.map(s => s.name))
  live.disposers.push(tools.restrict({ allow: [] }))
  live.disposers.push(tools.guard(exec => live.stopped || !allowed.has(exec.name)
    ? 'Only caller-provided external tools are allowed' : undefined))
  for (const schema of live.schemas) {
    live.disposers.push(tools.register({
      ...schema, isConcurrencySafe: () => false, timeoutMs: live.timeoutMs + 5000,
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: (args, exec) => execute(live, schema.name, args, exec),
    }))
  }
  const visible = registryNames(live.agent)
  if (visible && (visible.some(name => !allowed.has(name)) || live.schemas.some(s => !visible.includes(s.name)))) {
    throw new BridgeError(409, 'tool_registry_mismatch', visible.includes('run_code')
      ? '当前 Agent 使用 PTC 入口，外部函数需要原生工具预设。请切换预设并新建会话。'
      : 'Agent 可见工具与客户端声明不一致，已停止外部工具请求。请检查预设。')
  }
}
