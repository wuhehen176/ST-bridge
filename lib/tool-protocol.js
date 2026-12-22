import { badRequest, conflict } from './errors.js'

const MAX_EXTERNAL_TOOLS = 128

/** Deliberately non-streaming native function calls, one external execution at a time. */
export function externalToolRequest(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const definitions = body.tools ?? []
  if (!Array.isArray(definitions)) {
    throw badRequest(`tools 必须是数组，收到的类型为 ${typeof definitions}。无需声明工具时请省略此字段或传 null。`, 'invalid_tools')
  }
  if (definitions.length > MAX_EXTERNAL_TOOLS) {
    throw badRequest(`本次请求声明了 ${definitions.length} 个工具，超过桥接上限 ${MAX_EXTERNAL_TOOLS} 个。请仅发送本轮需要的工具。`, 'invalid_tools')
  }
  const active = definitions.length > 0
    || messages.some(m => m?.role === 'tool' || Array.isArray(m?.tool_calls) && m.tool_calls.length > 0)
  if (!active) return undefined
  if (!Array.isArray(body.messages) || !body.messages.length) throw badRequest('工具请求的 messages 必须是非空数组', 'invalid_messages')
  if (body.stream === true) throw badRequest('外部工具第一版仅支持 stream:false', 'tool_stream_unsupported')
  if (body.functions != null && (!Array.isArray(body.functions) || body.functions.length) || body.function_call != null) throw badRequest('请使用 tools/function 协议，暂不支持旧 functions 协议', 'legacy_tools_unsupported')
  if (body.tool_choice != null && body.tool_choice !== 'auto') throw badRequest('外部工具第一版仅支持 tool_choice:auto', 'tool_choice_unsupported')
  if (body.parallel_tool_calls === true) throw badRequest('外部工具第一版串行执行，请设 parallel_tool_calls:false', 'parallel_tools_unsupported')
  if (body.response_format?.type === 'json_schema') throw badRequest('工具模式暂不支持严格 response_format/json_schema', 'unsupported_response_format')
  const seen = new Set()
  const tools = definitions.map((tool, index) => {
    const path = `tools[${index}]`
    const f = tool?.function
    if (tool?.type !== 'function' || !f || typeof f !== 'object' || Array.isArray(f)) {
      throw badRequest(`${path} 需要 type 为 function，并提供 function 对象`, 'invalid_tools')
    }
    if (typeof f.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(f.name)) {
      throw badRequest(`${path}.function.name 需为 1–64 位，以字母或下划线开头，仅含英文字母、数字、下划线和连字符`, 'invalid_tools')
    }
    if (f.name === 'run_code') throw badRequest(`${path} 使用了保留名称 run_code，请更名`, 'invalid_tools')
    if (seen.has(f.name)) throw badRequest(`${path} 的工具名 ${f.name} 重复，请去重或更名`, 'invalid_tools')
    if (f.strict === true) throw badRequest(`${path}.function 暂不支持 strict:true，请移除此项`, 'strict_tools_unsupported')
    if (!f.parameters || f.parameters.type !== 'object' || Array.isArray(f.parameters)) throw badRequest(`${path}.function.parameters 必须是 object JSON Schema`, 'invalid_tools')
    seen.add(f.name)
    return { name: f.name, description: String(f.description ?? ''), parameters: structuredClone(f.parameters) }
  })
  if (messages.filter(m => m?.role === 'tool').some(m => typeof m.tool_call_id !== 'string' || !m.tool_call_id || typeof m.content !== 'string')) throw badRequest('工具结果必须包含 tool_call_id 和字符串 content', 'invalid_tool_result')
  if (messages.some(m => m?.tool_calls !== undefined && (m.role !== 'assistant' || !Array.isArray(m.tool_calls) || m.tool_calls.some(c => !c || typeof c.id !== 'string' || c.type !== 'function' || typeof c.function?.name !== 'string' || typeof c.function?.arguments !== 'string')))) throw badRequest('assistant.tool_calls 格式无效', 'invalid_tool_calls')
  const results = []
  for (let i = messages.length - 1; i >= 0 && messages[i]?.role === 'tool'; i--) results.unshift(messages[i])
  return { tools, results }
}

// Check new generations only. Replies must still complete after a policy change.
export function assertToolPolicy(policy, mode) {
  if (policy === 'native' && mode === 'external') {
    throw conflict('此插件仅允许 DSH 原生工具', 'tool_policy_conflict')
  }
  if (policy === 'external' && mode === 'native') {
    throw conflict('此插件仅接受带 tools 的外部工具请求', 'tool_policy_conflict')
  }
}

export function pendingState(chat, live) {
  const pending = chat?.externalToolPending
  if (!pending) return null
  if (pending.failure) return pending.failure
  if (!live || live.stopped || (!pending.resultHash && live.waiting?.call.id !== pending.call.id)) return 'interrupted'
  return pending.resultHash ? 'received' : 'waiting'
}

export function pendingError(state) {
  if (state === 'timed_out') return conflict('外部工具已超时，请在会话管理核对执行结果后恢复', 'tool_result_timeout')
  if (state === 'interrupted') return conflict('工具等待已中断，请在会话管理核对执行结果后恢复', 'tool_continuation_unavailable')
  return conflict('先回填待执行工具结果，或显式重建会话', 'tool_result_required')
}
