import { assertToolPolicy, pendingError, pendingState } from './tool-protocol.js'
import { installExternalRegistry } from './tool-registry.js'
import { badRequest, conflict, BridgeError, timeoutError } from './errors.js'
import { normalizeMessages, composeInitialPrompt, messageHash } from './context.js'
import { normalizeClientId, normalizeTaskId, resolveScope, parseFixedRules, scopedTitle, sessionIdFor } from './session-protocol.js'
import { failedRequest, newChatRecord } from './store.js'
import { nowIso, sha256, sleep } from './util.js'
import { recoverTurn } from './turn.js'

export { externalToolRequest } from './tool-protocol.js'

export class ExternalTools {
  constructor(engine) { this.engine = engine; this.live = new Map() }

  state(chat) {
    const live = this.live.get(chat?.sessionId)
    if (live && !live.stopped && this.engine.ctx.agents.get(chat.sessionId) !== live.agent) return 'interrupted'
    return pendingState(chat, live)
  }

  recover(chat, payload) {
    const key = chat.scopeKey || chat.chatId
    const pending = chat.externalToolPending
    if (payload.confirm !== 'RECONCILED' || !pending || payload.session_id !== chat.sessionId ||
        payload.call_id !== pending.call.id || payload.created_at !== pending.createdAt ||
        !['timed_out', 'interrupted'].includes(this.state(chat))) {
      throw conflict('请刷新并核对当前异常调用，不能解除进行中的等待', 'tool_state_changed')
    }
    if (this.engine.queues.has(key)) throw conflict('当前会话仍有请求执行中', 'chat_busy')
    this.cancel(key, false)
    // Retire cached handoffs for this interrupted turn, not the whole binding.
    const requests = { ...chat.requests }
    for (const [id, record] of Object.entries(requests)) {
      if (record.sessionId !== chat.sessionId || record.action !== 'external-tools') continue
      if (id !== pending.originRequestId && id !== pending.resultRequestId &&
          (!pending.originRequestId || record.originRequestId !== pending.originRequestId) &&
          !record.result?.toolCalls?.some(call => call.id === pending.call.id)) continue
      requests[id] = { ...record, status: 'error', httpStatus: 409, errorCode: 'tool_reconciled',
        errorMessage: '该回合已人工核对并终止，不可重放', updatedAt: nowIso() }
    }
    this.engine.store.updateChat(key, { externalToolPending: null, requests,
      lastExternalTool: { sessionId: chat.sessionId, state: 'reconciled', name: pending.call.function.name, at: nowIso() } })
    return { ok: true }
  }

  cancel(scopeKey, stop = true, sessionId = this.engine.store.getChat(scopeKey)?.sessionId) {
    const live = this.live.get(sessionId)
    if (!live) return
    live.stopped = true
    live.waiting?.reject(pendingError('interrupted'))
    live.waiting = null
    if (stop) {
      try { live.agent?.cancel?.({ kind: 'user' }) } catch { this.engine.log('[tools] Agent 取消失败') }
    }
    for (const off of live.disposers.reverse()) {
      try { off?.() } catch { this.engine.log('[tools] 工具注销失败，请重启宿主') }
    }
    this.live.delete(sessionId)
    this.engine.runtimeFor(sessionId).externalTools = undefined
  }

  async handle(input) {
    const e = this.engine
    if (input.protocolVersion !== 1 || (input.action ?? 'generate') !== 'generate') throw badRequest('工具协议只用于 dsh_session v1 generate。同步或重置时请关闭其他插件注入的工具。', 'invalid_tool_session')
    const chatId = String(input.chatId ?? '').trim(), requestId = String(input.requestId ?? '').trim()
    if (!chatId || chatId.length > 256 || !requestId || requestId.length > 256) throw badRequest('工具请求需要有效的 chat_id/request_id', 'invalid_tool_session')
    const clientId = normalizeClientId(input.clientId), taskId = normalizeTaskId(input.taskId)
    if (e.config.allowedClientIds?.length && !e.config.allowedClientIds.includes(clientId ?? 'baibai-image')) throw new BridgeError(403, 'client_not_allowed', 'client_id 不在允许列表中')
    const scope = resolveScope({ clientId, chatId, taskId })
    const hash = sha256(JSON.stringify({ messages: input.messages, tools: input.externalTools.tools, scope: scope.scopeKey, fixedCount: input.fixedCount, fixedTypes: input.fixedTypes, params: input.params, maxTokens: input.maxTokens }))
    return e.enqueue(scope.scopeKey, async () => {
      let chat = e.store.getChat(scope.scopeKey)
      if (input.sessionId && input.sessionId !== chat?.sessionId) throw new BridgeError(410, 'session_gone', '工具请求的 session_id 不属于当前范围')
      const cached = e.store.getRequest(scope.scopeKey, requestId)
      if (cached) {
        if (cached.requestHash !== hash) throw conflict('同一 request_id 的工具请求内容发生变化', 'request_id_conflict')
        if (cached.status === 'done') return { ...cached.result, idempotent: true }
        if (cached.status === 'error') throw new BridgeError(cached.httpStatus, cached.errorCode, cached.errorMessage)
        throw conflict('上次工具请求尚未确认完成；不得重复执行，请检查会话或显式重建', 'tool_request_in_progress')
      }
      const results = input.externalTools.results
      let live = this.live.get(chat?.sessionId)
      if (results.length) {
        const pending = chat?.externalToolPending
        if (!pending || results.length !== 1 || results[0].tool_call_id !== pending.call.id) throw conflict('工具结果与当前待执行调用不匹配。请核对聊天和 tool_call_id，勿重复执行工具。', 'tool_result_mismatch')
        const state = this.state(chat)
        if (state === 'interrupted' || state === 'timed_out') throw pendingError(state)
        if (pending.resultHash) throw conflict('该工具结果已接收，使用原 request_id 重试', 'tool_result_already_received')
        if (state !== 'waiting') throw pendingError(state)
        if (input.externalTools.tools.length && sha256(JSON.stringify(input.externalTools.tools)) !== live.schemaHash) throw conflict('工具回填期间不能更换工具定义', 'tool_schema_changed')
        this.validateEcho(input.messages, pending.call)
      } else {
        if (chat?.externalToolPending) throw pendingError(this.state(chat))
        assertToolPolicy(e.endpointConfig(scope.clientId)?.toolPolicy, 'external')
        if (!input.externalTools.tools.length) throw badRequest('首次工具请求需要 tools', 'missing_tools')
        // Only a known session may carry completed protocol history; never invent tool results.
        this.validateHistory(input.messages ?? [], chat)
        const textMessages = (input.messages ?? []).filter(m => m?.role !== 'tool' && !m?.tool_calls?.length)
        const { messages } = normalizeMessages(textMessages)
        const rules = parseFixedRules(messages, input.fixedCount ?? 0, input.fixedTypes ?? [])
        const dynamic = messages.slice(input.fixedCount ?? 0)
        let leading = 0
        while (dynamic[leading]?.role === 'system') leading++
        if (!dynamic.slice(leading).some(m => m.role === 'user')) throw badRequest('工具初始请求需要 user 正文', 'missing_user_message')
        if (chat?.fixedRules?.length && rules.length && JSON.stringify(chat.fixedRules) !== JSON.stringify(rules)) throw conflict('固定规范已变化，请先 sync_rules 或显式重建会话', 'tool_rules_changed')
        const body = dynamic.slice(leading)
        const previous = chat?.externalInputHashes ?? []
        const hashes = body.map(m => m.hash)
        const hasHistory = input.messages.some(m => m.tool_calls?.length)
        const prefixMatches = previous.length > 0 && previous.every((hash, i) => hashes[i] === hash)
        if (hasHistory && previous.length && !prefixMatches) throw conflict('工具历史的正文已改写或缺失，请显式重建会话；不会静默覆盖原历史', 'tool_context_changed')
        const fresh = prefixMatches ? body.slice(previous.length) : body
        if (!fresh.some(m => m.role === 'user')) throw conflict('工具请求没有新增 user 正文', 'missing_new_user_message')
        const sid = chat?.sessionId || sessionIdFor(scope.scopeKey, requestId, 'external-tools', chat?.bindingSeed)
        if (!chat) {
          chat = newChatRecord({ ...scope, sessionId: sid, title: scopedTitle(chatId, dynamic, undefined, scope.clientId, scope.taskId), cwd: e.effectiveCwd() })
          e.store.putChat(scope.scopeKey, chat)
        } else if (!chat.sessionId) {
          chat = e.store.updateChat(scope.scopeKey, { sessionId: sid })
        }
        // Install only caller-owned schemas, on this Agent's scoped registry.
        const runtime = e.runtimeFor(sid, (input.fixedCount ?? 0) > 0 ? rules : chat.fixedRules)
        runtime.protocol = true; runtime.params = input.params ?? {}; runtime.dynamicSystem = dynamic.slice(0, leading)
        await e.createOrResumeSession(chat, { sessionId: sid, title: chat.title, maxTokens: input.maxTokens, fixedRules: runtime.fixedRules, reason: 'external-tools' })
        const agent = e.ctx.agents.get(sid)
        if (!agent?.ctx?.tools?.register || !agent.ctx.tools.restrict || !agent.ctx.tools.guard) throw new BridgeError(501, 'external_tools_unavailable', '当前 DSH 运行时没有完整的 Agent 作用域工具注册与隔离接口')
        if (live) this.cancel(scope.scopeKey)
        live = { scope, sessionId: sid, originRequestId: requestId, schemaHash: sha256(JSON.stringify(input.externalTools.tools)), schemas: input.externalTools.tools, disposers: [], agent, waiting: null, stopped: false }
        this.live.set(sid, live)
        runtime.externalTools = live
        live.timeoutMs = e.config.toolWaitTimeoutMs || e.config.requestTimeoutMs
        try {
          installExternalRegistry(live, this.execute.bind(this))
          live.inputHashes = prefixMatches || !previous.length ? hashes : [...previous, ...hashes]
          live.prompt = composeInitialPrompt(fresh)
          e.store.updateChat(scope.scopeKey, { sessionId: sid, protocol: 1, fixedRules: runtime.fixedRules, knownMessages: [], externalToolPending: null })
        } catch (error) {
          this.cancel(scope.scopeKey, false, sid)
          if (error?.code === 'tool_registry_mismatch') {
            const preset = e.presetFor?.(scope.clientId)
            if (chat.agentPreset && preset && preset !== chat.agentPreset) {
              throw conflict(`当前会话仍用 ${chat.agentPreset}，接入已设为 ${preset}。请在会话管理重建此绑定。${error.message}`, error.code)
            }
          }
          if (error instanceof BridgeError) throw error
          throw new BridgeError(501, 'external_tools_unavailable', 'DSH 无法注册或读取当前 Agent 的工具，请检查预设和工具名称')
        }
      }
      const sid = live.sessionId
      const record = { action: 'external-tools', originRequestId: live.originRequestId, status: 'pending', requestHash: hash, sessionId: sid,
        ...(results.length ? { toolResult: { id: results[0].tool_call_id, hash: sha256(results[0].content) } } : {}),
        createdAt: nowIso(), updatedAt: nowIso() }
      try {
        e.store.putRequest(scope.scopeKey, requestId, record)
        if (results.length) {
          const pending = e.store.getChat(scope.scopeKey).externalToolPending
          // Persist receipt before releasing the Agent; retries must not apply the result twice.
          e.store.updateChat(scope.scopeKey, { externalToolPending: { ...pending, resultHash: sha256(results[0].content), resultRequestId: requestId } })
          const waiting = live.waiting; live.waiting = null; waiting.resolve(results[0].content)
        } else {
          await e.sendPrompt(sid, requestId, live.prompt)
          delete live.prompt
        }
        const result = await this.wait(live)
        e.store.putRequest(scope.scopeKey, requestId, { ...record, status: 'done', result, updatedAt: nowIso() })
        return result
      } catch (error) {
        this.cancel(scope.scopeKey)
        const failure = error instanceof BridgeError ? error : new BridgeError(502, 'external_tool_failed', '外部工具回合失败，请检查 DSH 会话')
        e.store.putRequest(scope.scopeKey, requestId, failedRequest(record, failure))
        throw failure
      }
    })
  }

  validateEcho(messages, call) {
    const echo = [...messages].reverse().find(m => m?.role === 'assistant' && m.tool_calls?.length)
    if (echo && (echo.tool_calls.length !== 1 || JSON.stringify(echo.tool_calls[0]) !== JSON.stringify(call))) {
      // Compare fields rather than object property ordering.
      const c = echo.tool_calls[0]
      if (echo.tool_calls.length !== 1 || c.id !== call.id || c.type !== 'function' || c.function?.name !== call.function.name || c.function?.arguments !== call.function.arguments) throw conflict('assistant 工具调用与桥接记录不一致', 'tool_call_mismatch')
    }
  }

  validateHistory(messages, chat) {
    const records = Object.values(chat?.requests ?? {}).filter(r => r.sessionId === chat?.sessionId)
    const known = new Map(records.flatMap(r => (r.result?.toolCalls ?? []).map(call => [call.id, call])))
    for (const m of messages) {
      for (const call of m?.tool_calls ?? []) {
        const saved = known.get(call.id)
        if (!saved || call.type !== 'function' || call.function?.name !== saved.function.name || call.function?.arguments !== saved.function.arguments) throw conflict('历史工具调用不属于当前会话或内容已改写', 'unexpected_tool_history')
      }
      if (m?.role === 'tool' && !records.some(r => r.toolResult?.id === m.tool_call_id && r.toolResult.hash === sha256(m.content))) throw conflict('历史工具结果未在当前会话确认', 'unexpected_tool_history')
    }
  }

  execute(live, name, args, exec) {
    if (live.stopped || live.waiting || !live.schemas.some(s => s.name === name) || typeof exec.callId !== 'string') {
      throw conflict('当前工具调用不可执行', 'tool_continuation_unavailable')
    }
    exec.signal?.throwIfAborted()
    const call = { id: exec.callId, type: 'function', function: { name, arguments: JSON.stringify(args) } }
    const key = live.scope.scopeKey
    return new Promise((resolve, reject) => {
      const finish = fn => value => {
        clearTimeout(timer)
        exec.signal?.removeEventListener('abort', abort)
        fn(value)
      }
      const interrupt = failure => {
        if (live.waiting?.call !== call) return
        live.stopped = true
        const pending = this.engine.store.getChat(key)?.externalToolPending
        try {
          if (pending?.call.id === call.id && !pending.resultHash) {
            this.engine.store.updateChat(key, { externalToolPending: { ...pending, failure } })
          }
        } catch { this.engine.log('[tools] 无法保存中断状态，请人工核对') }
        const waiting = live.waiting
        live.waiting = null
        waiting.reject(pendingError(failure))
      }
      const abort = () => interrupt('interrupted')
      const timer = setTimeout(() => interrupt('timed_out'), live.timeoutMs)
      timer.unref?.()
      live.waiting = { call, resolve: finish(resolve), reject: finish(reject) }
      exec.signal?.addEventListener('abort', abort, { once: true })
      try {
        this.engine.store.updateChat(key, { externalToolPending: {
          call, originRequestId: live.originRequestId, sessionId: live.sessionId, schemaHash: live.schemaHash,
          createdAt: nowIso(), deadline: new Date(Date.now() + live.timeoutMs).toISOString(),
        } })
      } catch (error) { live.waiting = null; live.stopped = true; finish(reject)(error) }
    })
  }

  async wait(live) {
    const e = this.engine, deadline = Date.now() + e.config.requestTimeoutMs
    while (Date.now() < deadline) {
      if (live.stopped) throw pendingError(this.state(e.store.getChat(live.scope.scopeKey)) ?? 'interrupted')
      if (live.waiting) return { action: 'generate', answer: null, toolCalls: [live.waiting.call], finishReason: 'tool_calls', sessionId: live.sessionId, idempotent: false }
      const events = await e.readEvents(live.sessionId)
      const result = recoverTurn(events, live.originRequestId)
      if (result) {
        if (!result.ok) throw e.turnFailure(result, live.sessionId)
        const pending = e.store.getChat(live.scope.scopeKey)?.externalToolPending
        e.store.updateChat(live.scope.scopeKey, { externalToolPending: null, lastTurn: result.turn,
          lastExternalTool: { sessionId: live.sessionId, state: 'completed', name: pending?.call.function.name, at: nowIso() },
          externalInputHashes: [...live.inputHashes, messageHash('assistant', result.answer)] })
        this.cancel(live.scope.scopeKey, false)
        return { ...result, action: 'generate', sessionId: live.sessionId, idempotent: false }
      }
      await sleep(50)
    }
    throw timeoutError('等待外部工具调用或 DSH 最终回答超时')
  }
}
