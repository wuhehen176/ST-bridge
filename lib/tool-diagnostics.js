import { conflict } from './errors.js'

// DSH NEXT collects declarations from the selected root before the assembly hook.
// Always use the Agent as scope: an unscoped read would describe another registry.
export function registryNames(agent) {
  const tools = agent?.ctx?.tools
  if (typeof tools?.getAll !== 'function') return null
  return tools.getAll(agent).map(tool => tool.name)
}

// Return metadata only. Never put tool arguments, result content or prompt text in panel RPC.
function history(events, pending) {
  const calls = new Map()
  let timedOut = false
  for (const { type, data, time } of events) {
    if (type === 'tool/call') {
      calls.set(data.callId, { name: data.name, time, status: 'unknown' })
    } else if (type === 'tool/result') {
      const id = data.message?.toolCallId ?? data.callId
      const call = calls.get(id)
      if (!call) continue
      call.status = data.message?.isError ? 'failed' : 'ok'
      if (Number.isFinite(time - call.time)) call.ms = Math.max(0, time - call.time)
      if (pending && pending.call.id === id && data.message?.isError &&
          data.message.content?.some?.(block => block.text?.includes('External tool result timed out'))) timedOut = true
    }
  }
  return { count: calls.size, recent: [...calls.values()].slice(-20).reverse(), timedOut }
}

export async function toolDetails(engine, chat) {
  const sid = chat.sessionId
  const agent = sid && engine.ctx.agents?.get?.(sid)
  let names = null
  let registryError = false
  try { names = registryNames(agent) } catch { registryError = true }
  let records
  try { if (sid) records = history(await engine.readEvents(sid), chat.externalToolPending) } catch { /* unavailable */ }
  const current = engine.store.getChat(chat.scopeKey || chat.chatId)
  if (current !== chat) throw conflict('会话已更新，请刷新工具详情', 'tool_state_changed')
  const pending = chat.externalToolPending
  const live = engine.externalTools.live.get(sid)
  const state = engine.externalTools.state(chat)
  const last = chat.lastExternalTool?.sessionId === sid ? chat.lastExternalTool : null
  return {
    policy: engine.endpointConfig(chat.clientId)?.toolPolicy ?? 'auto',
    names, registryError, external: Boolean(live && !live.stopped && live.agent === agent), count: records?.count, recent: records?.recent ?? [],
    state: state === 'interrupted' && records?.timedOut ? 'timed_out' : state ?? last?.state,
    name: pending?.call.function.name ?? last?.name,
    since: pending?.createdAt ?? last?.at,
    deadline: pending?.deadline,
    callId: pending?.call.id, resultReceived: Boolean(pending?.resultHash),
    recoverable: ['timed_out', 'interrupted'].includes(state),
  }
}
