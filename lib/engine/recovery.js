import { completedRequest, failedRequest } from '../store.js'
import { resolveLayoutAnswer } from '../layout-delivery.js'
import { BridgeError, sessionGone, upstreamError } from '../errors.js'
import { recoverTurn } from '../turn.js'

export async function tryRecoverDshSession(scopeKey, requestKey, record) {
  if (!record.sessionId) return undefined
  try {
    const events = await this.readEvents(record.sessionId, true)
    const result = recoverTurn(events, record.requestId ?? requestKey)
    if (!result) {
      let exists = true
      try {
        exists = await this.sessionExists(record.sessionId)
      } catch {
        // Keep the request pending; a transient read failure is not proof
        // that the session is gone.
      }
      if (!exists) throw sessionGone(`DSH 会话 ${record.sessionId} 已失效；请清除绑定后重新初始化`)
      return undefined
    }
    if (!result.ok || !result.answer || result.answer.trim() === '') {
      const failure = !result.ok ? this.turnFailure(result, record.sessionId)
        : upstreamError('Agent 回合结束，但没有产生可返回的最终文本', 'empty_answer')
      this.store.putRequest(scopeKey, requestKey, failedRequest(record, failure))
      throw failure
    }
    if (record.delivery) {
      try {
        result.answer = await resolveLayoutAnswer(record.delivery, result.answer, this.endpointConfig('baibaohui')?.cwd)
      } catch (failure) {
        this.store.putRequest(scopeKey, requestKey, failedRequest(record, failure))
        throw failure
      }
    }
    const patch = {
      sessionId: record.sessionId,
      lastTurn: result.turn,
      protocol: 1,
    }
    if (Array.isArray(record.fixedRules)) patch.fixedRules = record.fixedRules
    if (record.target !== undefined) patch.lastTarget = record.target
    if (record.shared && record.chatId) {
      const chat = this.store.getChat(scopeKey)
      const previous = chat?.sharedChats?.[record.chatId] ?? {}
      patch.taskId = 'shared'
      patch.sharedChats = {
        ...(chat?.sharedChats ?? {}),
        [record.chatId]: {
          ...previous,
          lastTurn: result.turn,
          turns: (previous.turns ?? 0) + 1,
        },
      }
    }
    this.store.updateChat(scopeKey, patch)
    this.store.putRequest(scopeKey, requestKey, completedRequest(record, result))
    return {
      action: 'generate',
      answer: result.answer,
      usage: result.usage,
      finishReason: result.finishReason ?? 'stop',
      sessionId: record.sessionId,
      turn: result.turn,
      idempotent: true,
      ...(record.skill ? { skill: record.skill } : {}),
      ...(record.atlasHash ? { atlasHash: record.atlasHash } : {}),
      ...(record.contextAudit ? { contextAudit: record.contextAudit } : {}),
    }
  } catch (error) {
    if (error instanceof BridgeError) throw error
    return undefined
  }
}
