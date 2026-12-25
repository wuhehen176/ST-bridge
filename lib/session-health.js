import { samePath } from './util.js'

// Keep one safe summary per configured endpoint. Never store upstream error text.
const failures = new WeakMap()
const hints = {
  invalid_context_policy: '来源标记或规则档位无效，请重新生成预览',
  tool_registry_mismatch: '工具注册不一致，请核对会话预设与插件声明的工具',
  tool_policy_conflict: '工具策略冲突，请核对插件是否发送 tools',
  invalid_tool_session: '仅 v1 生成支持工具，请检查其他插件是否注入了 tools',
  tool_result_mismatch: '工具结果不匹配，请核对待回填调用，避免重复执行',
  tool_result_timeout: '工具等待超时，请核对执行结果',
  tool_continuation_unavailable: '工具等待中断，请核对执行结果',
  invalid_tools: '工具声明无效，请检查函数名称和参数',
  model_not_found: '模型不可用，请核对接入配置',
}

export function recordOutcome(engine, id, error) {
  if (!id) return
  let recent = failures.get(engine)
  if (!recent) failures.set(engine, recent = new Map())
  if (!error) return recent.delete(id)
  const hint = Object.hasOwn(hints, error.code) ? hints[error.code] : '请求失败，请查看桥接日志'
  recent.set(id, { at: Date.now(), status: error.status ?? 500, hint })
}

export function recentFailures(engine) {
  return Object.fromEntries(failures.get(engine) ?? [])
}

export function bindingInfo(engine, chat, endpoint, defaults) {
  const changes = []
  const model = [chat.provider, chat.model].filter(Boolean).join('/')
  if (endpoint && chat.sessionId) {
    const preset = endpoint.agentPreset || engine.presetFor?.(endpoint.id)
    const target = endpoint.model ? endpoint : defaults
    const cwd = endpoint.cwd || defaults?.cwd
    if (chat.agentPreset && preset && chat.agentPreset !== preset) changes.push('预设 → ' + preset)
    if (chat.model && target?.model && (chat.model !== target.model || (chat.provider && target.provider && chat.provider !== target.provider))) changes.push('模型 → ' + target.model)
    if (chat.cwd && cwd && !samePath(chat.cwd, cwd)) changes.push('工作区 → ' + cwd)
    const skill = chat.configuredSkill ?? (chat.skillId || undefined)
    if (skill !== undefined && skill !== (endpoint.skillId || '')) changes.push('Skill → ' + (endpoint.skillId || '未绑定'))
  }
  return { model, cwd: chat.cwd, agent_preset: chat.agentPreset, changes }
}
