import { BridgeError } from './errors.js'

export function sendJson(res, status, body, extraHeaders = {}) {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
    ...extraHeaders,
  })
  res.end(payload)
}

export function sendError(res, error, extraHeaders = {}, receipt) {
  const status = error instanceof BridgeError ? error.status : 500
  const message = error instanceof BridgeError
    ? error.message
    : (error instanceof Error ? error.message : String(error))
  const code = error instanceof BridgeError ? error.code : 'internal_error'
  sendJson(res, status, { error: { message, type: code, code }, ...(receipt ? { bridge: { receipt } } : {}) }, extraHeaders)
}

export function sseChunk(res, payload) {
  if (res.writableEnded || res.destroyed) return
  try {
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
  } catch {
    // The client may have gone away while the Agent was working.
  }
}

function completionId(requestId) {
  return `chatcmpl-${requestId}`
}

export function baseResponse(result, requestId) {
  return {
    id: completionId(requestId),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'dsh-default',
    choices: [{
      index: 0,
      message: { role: 'assistant', content: result.answer },
      finish_reason: result.finishReason ?? 'stop',
    }],
    ...(result.usage ? { usage: result.usage } : {}),
    dsh_session: {
      client_id: 'baibai-image',
      chat_id: result.chatId,
      task_id: 'default',
      session_id: result.sessionId,
    },
    bridge: {
      client_id: 'baibai-image',
      chat_id: result.chatId,
      task_id: 'default',
      session_id: result.sessionId,
      turn: result.turn,
      idempotent: result.idempotent === true,
      branch: result.branch === true,
    },
  }
}

export function dshResponse(result, requestId, scope) {
  const choices = result.action === 'generate'
    ? [{
      index: 0,
      message: { role: 'assistant', content: result.answer, ...(result.toolCalls ? { tool_calls: result.toolCalls } : {}) },
      finish_reason: result.finishReason ?? 'stop',
    }]
    : []
  return {
    id: completionId(requestId),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'dsh-default',
    choices,
    ...(result.usage ? { usage: result.usage } : {}),
    dsh_session: {
      client_id: scope.clientId,
      chat_id: scope.chatId,
      task_id: scope.taskId,
      request_id: requestId,
      session_id: result.sessionId,
      shared: scope.shared === true,
      ...(result.skill ? { skill_id: result.skill.id, skill_hash: result.skill.hash, skill_provider: result.skill.provider } : {}),
      ...(result.atlasHash ? { layout_atlas_hash: result.atlasHash } : {}),
      ...(scope.sessionMode === 'dedicated' ? { session_mode: 'dedicated', capabilities: ['dedicated-v1'] } : {}),
    },
    bridge: {
      ...(result.contextAudit ? { context: result.contextAudit } : {}),
      ...(result.preset ? { preset: result.preset } : {}),
      ...(result.inputCleanup ? { input_cleanup: result.inputCleanup } : {}),
      ...(result.dynamicDiff ? { dynamic_diff: result.dynamicDiff } : {}),
      client_id: scope.clientId,
      chat_id: scope.chatId,
      task_id: scope.taskId,
      session_id: result.sessionId,
      turn: result.turn,
      idempotent: result.idempotent === true,
      branch: false,
    },
  }
}

export async function handleStream(res, result, requestId, includeUsage) {
  if (!res.headersSent) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
  }
  const base = {
    id: completionId(requestId),
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'dsh-default',
  }
  sseChunk(res, { ...base, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
  sseChunk(res, { ...base, choices: [{ index: 0, delta: { content: result.answer }, finish_reason: null }] })
  sseChunk(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: result.finishReason ?? 'stop' }] })
  if (includeUsage && result.usage) {
    sseChunk(res, { ...base, choices: [], usage: result.usage })
  }
  if (!res.writableEnded && !res.destroyed) {
    try {
      res.write('data: [DONE]\n\n')
      res.end()
    } catch {
      // Client already disconnected.
    }
  }
}
