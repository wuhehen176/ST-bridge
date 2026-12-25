import { completedRequest, failedRequest } from '../store.js'
import { resolveLayoutAnswer } from '../layout-delivery.js'
import { layoutHint } from '../layout-inputs.js'
import { applyContextProfile, contextAudit as buildContextAudit } from '../context-policy.js'
import { cleanMessagesForProjection } from '../input-cleanup.js'
import { normalizeSnapshotMarker, stripMarkersInMessages } from '../snapshot-diff.js'
import { composeAppendPrompt, composeInitialPrompt } from '../context.js'
import { BridgeError, badRequest, conflict, asBridgeError, emptyAnswerError } from '../errors.js'
import { parseFixedRules, scopedTitle, sessionIdFor } from '../session-protocol.js'
import { nowIso } from '../util.js'
import { leadingSystemMessages } from './helpers.js'

function prepareInput(engine, { scope, chat, messages, fixedCount, fixedTypes, contextProfile, contextRequest, layoutAtlas }) {
  const sourceRules = fixedCount > 0
    ? parseFixedRules(messages, fixedCount, fixedTypes)
    : (chat.sourceFixedRules ?? chat.fixedRules ?? [])
  if (scope.sessionMode === 'dedicated' && sourceRules.length === 0) {
    throw conflict('专属会话缺少固定协议，请重新发送宿主协议后重试', 'fixed_rules_required')
  }
  const rulesWithMarkers = applyContextProfile(sourceRules, contextProfile)
  const markerForRules = normalizeSnapshotMarker(engine.config.snapshotDiff?.marker)
  // Fixed rules can also carry transport markers when the client wraps the
  // whole message; strip them before they enter the system section.
  const rules = markerForRules
    ? rulesWithMarkers.map(rule => ({
      ...rule,
      text: stripMarkersInMessages([{ role: 'system', text: rule.text }], markerForRules)[0].text,
    }))
    : rulesWithMarkers
  const contextAudit = contextRequest ? buildContextAudit(messages, fixedCount, contextRequest, contextProfile, sourceRules, rules) : undefined
  // Bridge-side fallback for callers that bypass the browser adapter. Only
  // dynamic messages are projected; fixed rules and the original audit stay
  // intact, so the receipt digest still describes the real input.
  const atlasIndices = new Set(layoutAtlas?.indices ?? [])
  const storyMessages = messages.filter((_, index) => index >= fixedCount && !atlasIndices.has(index))
  const images = storyMessages.flatMap(message => message.images ?? [])
  const projection = cleanMessagesForProjection(storyMessages, engine.config.inputCleanup ?? {})
  const dynamicRaw = projection.messages
  if (dynamicRaw.length === 0) throw badRequest('generate 至少需要一条动态消息', 'empty_dynamic_group')
  return { sourceRules, rules, contextAudit, images, projection, dynamicRaw }
}

async function selectSession(engine, { scope, chat, fixedCount, sessionId, maxTokens }, { sourceRules, rules, dynamicRaw }) {
  const chatId = scope.chatId
  const rulesChanged = fixedCount > 0
    && JSON.stringify(sourceRules) !== JSON.stringify(chat.sourceFixedRules ?? chat.fixedRules ?? [])
  let targetSessionId = sessionId
  if (!targetSessionId && (!rulesChanged || scope.reuseBinding)) targetSessionId = chat.sessionId
  let resumedFromChat = !scope.reuseBinding && !sessionId && Boolean(targetSessionId) && targetSessionId === chat.sessionId
  let createdNew = false
  const createFresh = async () => {
    targetSessionId = sessionIdFor(scope.scopeKey, scope.requestKey, 'generate', chat?.bindingSeed)
    await engine.createOrResumeSession(chat, {
      sessionId: targetSessionId,
      title: scopedTitle(chatId, dynamicRaw, undefined, scope.clientId, scope.taskId),
      maxTokens,
      fixedRules: rules,
      reason: 'generate',
    })
    createdNew = true
    resumedFromChat = false
  }
  if (!targetSessionId) {
    await createFresh()
  } else {
    try {
      await engine.ensureSession(chat, maxTokens, { sessionId: targetSessionId, fixedRules: rules, missingStatus: 410 })
    } catch (error) {
      if (!sessionId && error instanceof BridgeError && error.status === 410) {
        // A static preset has no way to send a replacement session_id; drop
        // the stale local binding and rebuild instead of failing forever.
        await createFresh()
      } else if (error instanceof BridgeError && error.code === 'session_archived' && engine.config.sessionOnArchived === 'recreate') {
        engine.log(`[dsh-session] 会话 ${targetSessionId} 已归档，按配置新建`)
        await createFresh()
      } else {
        throw error
      }
    }
  }
  return { targetSessionId, resumedFromChat, createdNew, rulesChanged }
}

async function sendTurn(engine, targetSessionId, requestId, prompt, images) {
  const retryTimes = Number.isInteger(engine.config.transientRetry) && engine.config.transientRetry > 0
    ? engine.config.transientRetry
    : 0
  let attempt = 0
  for (;;) {
    const sent = await engine.sendPrompt(targetSessionId, requestId, prompt, images)
    try {
      const result = await engine.waitForTurn(targetSessionId, requestId, sent?.baselineEventCount)
      if (!result.ok) throw engine.turnFailure(result, targetSessionId)
      return { sent, result }
    } catch (error) {
      const retryable = error instanceof BridgeError
        && error.code !== 'provider_session_blocked'
        && [429, 500, 502, 503, 504].includes(error.status)
      // Only retry when the prompt never produced a user message. Once the
      // session contains the turn, resending would duplicate it.
      if (attempt < retryTimes && retryable && !(await engine.sessionHasMessage(targetSessionId, sent?.messageId))) {
        attempt += 1
        engine.log(`[dsh-session] 瞬时错误 ${error.code}，重试 ${attempt}/${retryTimes} request=${requestId}`)
        continue
      }
      throw error
    }
  }
}

export async function generateDsh(input) {
  const { scope, chat, requestId, sessionId, fixedCount, target, maxTokens, params, requestHash, skill, layoutAtlas, layoutInputs } = input
  const chatId = scope.chatId
  const prepared = prepareInput(this, input)
  const { sourceRules, rules, contextAudit, images, projection, dynamicRaw } = prepared
  const { targetSessionId, resumedFromChat, createdNew, rulesChanged } = await selectSession(this, input, prepared)

  // Snapshot diff only runs against the session that actually serves this
  // turn. A recreated/compacted session must never receive a trimmed body.
  // A combined first turn follows sync_rules semantics for shared snapshots.
  const resetShared = scope.shared && scope.reuseBinding && (rulesChanged || createdNew)
  const sharedState = scope.shared && !resetShared ? (chat.sharedChats?.[scope.chatId] ?? null) : null
  const sharedTurns = scope.shared ? ((sharedState?.turns ?? 0) + 1) : 0
  const diffed = scope.sessionMode === 'dedicated'
    ? { messages: dynamicRaw, diagnostic: { status: 'dedicated-full-snapshot' } }
    : await this.applySnapshotDiff({ scope, chat, sessionId: targetSessionId, messages: dynamicRaw, snapshotState: sharedState, turns: sharedTurns })
  // Markers are transport-only: always strip them before the model sees the
  // text, even when no snapshot existed or the diff was skipped.
  const marker = this.config.snapshotDiff?.marker
  const dynamic = stripMarkersInMessages(diffed.messages, marker)
  const dynamicSystem = leadingSystemMessages(dynamicRaw, marker)
  // Content matching leaves the original system prefix intact. An inline
  // system message may move to the front when earlier history is removed.
  let leadingSystem = diffed.diagnostic?.match_content ? dynamicSystem.length : 0
  if (!diffed.diagnostic?.match_content) {
    while (leadingSystem < dynamic.length && dynamic[leadingSystem].role === 'system') leadingSystem += 1
  }
  const dynamicBody = dynamic.slice(leadingSystem)
  if (dynamicBody.length === 0 || !dynamicBody.some(message => message.role === 'user')) {
    throw badRequest('generate 的动态组必须包含 user 消息', 'missing_user_message')
  }

  // Fixed-preset separation runs only after scope + messages are validated and
  // never touches requestHash, so retries stay idempotent.
  const presetPlan = this.planPreset({ scope, chat, dynamicSystem })

  const runtime = this.runtimeFor(targetSessionId, rules)
  runtime.params = params
  runtime.dynamicSystem = presetPlan.dynamicSystem
  runtime.managedPreset = presetPlan.managedPreset
  runtime.protocol = true
  runtime.skillText = skill?.text ?? ''
  runtime.skillHash = skill?.hash ?? ''
  runtime.skillId = skill?.id ?? ''
  const append = scope.sessionMode !== 'dedicated' && Boolean(targetSessionId)
    && (resumedFromChat || Boolean(sessionId && fixedCount === 0))
  let prompt = append
    ? composeAppendPrompt(dynamicBody, { format: this.config.appendFormat, nonce: this.config.appendNonce })
    : composeInitialPrompt(dynamicBody)
  let delivery
  if (layoutInputs || (scope.clientId === 'baibaohui' && skill?.id === 'moss-layout-spec' && target)) {
    const cwd = this.endpointConfig(scope.clientId)?.cwd
    const workspace = cwd && this.effectiveCwd(cwd) === cwd && cwd === chat.cwd ? cwd : undefined
    prompt += await layoutHint(layoutInputs, {
      cwd: workspace, scope, chatId, requestId, requestHash, target, skill, messages: dynamicRaw,
      onDelivery: value => { delivery = value },
      report: status => this.log(`[layout_inputs] ${status} request=${requestHash.slice(0, 12)}`),
    })
  }

  this.store.updateChat(scope.scopeKey, {
    clientId: scope.clientId,
    taskId: scope.shared ? 'shared' : scope.taskId,
    scopeKey: scope.scopeKey,
    sessionId: targetSessionId,
    fixedRules: rules,
    sourceFixedRules: sourceRules,
    knownMessages: [],
    skillId: skill?.id ?? '',
    skillHash: skill?.hash ?? '',
    skillProvider: skill?.provider ?? '',
    skillText: skill?.text ?? '',
    title: scopedTitle(chatId, dynamicBody, undefined, scope.clientId, scope.taskId),
    protocol: 1,
    ...(resetShared ? { sharedChats: {} } : {}),
    lastTarget: target ?? chat.lastTarget ?? null,
    ...(scope.sessionMode === 'dedicated' ? { sessionMode: 'dedicated', lastSourceChatId: scope.sourceChatId ?? null } : {}),
    ...(createdNew ? {
      previousSessions: this.previousSessions(chat, targetSessionId, 'generate'),
      generation: (chat.generation ?? 0) + 1,
    } : {}),
  })

  const snapshotConfig = this.config.snapshotDiff ?? {}
  const snapshotMode = snapshotConfig.mode === 'marker' ? 'marker' : 'auto'
  const snapshotMarker = snapshotConfig.enabled === true ? normalizeSnapshotMarker(snapshotConfig.marker) : ''
  const snapshotClients = Array.isArray(snapshotConfig.clients) ? snapshotConfig.clients : []
  const snapshotEnabled = snapshotConfig.enabled === true
    && (snapshotMode === 'auto' || Boolean(snapshotMarker))
    && (snapshotClients.length === 0 || snapshotClients.includes(scope.clientId))

  const diagnostics = {
    ...(skill ? { skill: { id: skill.id, hash: skill.hash, provider: skill.provider } } : {}),
    ...(contextAudit ? { contextAudit } : {}),
    ...(presetPlan.diagnostic ? { preset: presetPlan.diagnostic } : {}),
    ...(projection.diagnostic ? { inputCleanup: projection.diagnostic } : {}),
    ...(diffed.diagnostic ? { dynamicDiff: diffed.diagnostic } : {}),
  }
  const pending = {
    status: 'pending',
    ...(delivery ? { delivery } : {}),
    action: 'generate',
    requestHash,
    requestId,
    chatId: scope.chatId,
    shared: scope.shared === true,
    sessionId: targetSessionId,
    skillSnapshot: skill?.hash ?? null,
    fixedRules: rules,
    ...diagnostics,
    target: target ?? null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }
  this.store.putRequest(scope.scopeKey, scope.requestKey, pending)

  try {
    const retainedAtlas = await this.prepareLayoutAtlas(targetSessionId, layoutAtlas, chat)
    if (retainedAtlas) pending.atlasHash = retainedAtlas.hash
    this.store.updateChat(scope.scopeKey, { layoutAtlas: retainedAtlas })
    this.log(`[dsh-session] generate ${scope.clientId}/${chatId}/${scope.taskId} request=${requestId} session=${targetSessionId} fixed=${fixedCount} dynamic=${dynamic.length}`)
    if (scope.sessionMode === 'dedicated') this.clearDedicatedHistory(targetSessionId, retainedAtlas?.messageId)
    const { sent, result } = await sendTurn(this, targetSessionId, requestId, prompt, images)
    if (!result.answer || result.answer.trim() === '') {
      throw emptyAnswerError()
    }
    if (delivery) result.answer = await resolveLayoutAnswer(delivery, result.answer, this.endpointConfig('baibaohui')?.cwd)
    const snapshot = snapshotEnabled ? this.buildSnapshot({
      sessionId: targetSessionId,
      turn: result.turn,
      generation: (chat.generation ?? 0) + (createdNew ? 1 : 0),
      requestId,
      messageId: sent?.messageId,
      messages: dynamicRaw,
      marker: snapshotMarker,
      mode: snapshotMode,
      maxBlockChars: snapshotConfig.maxBlockChars,
    }) : undefined
    if (snapshot && diffed.dependencies) snapshot.dependencies = diffed.dependencies
    const currentShared = scope.shared ? (this.store.getChat(scope.scopeKey)?.sharedChats ?? {}) : null
    this.store.updateChat(scope.scopeKey, {
      clientId: scope.clientId,
      taskId: scope.shared ? 'shared' : scope.taskId,
      scopeKey: scope.scopeKey,
      sessionId: targetSessionId,
      fixedRules: rules,
      knownMessages: [],
      lastTurn: result.turn,
      lastTarget: target ?? chat.lastTarget ?? null,
      protocol: 1,
      ...(presetPlan.diagnostic ? { presetDiagnostic: presetPlan.diagnostic } : {}),
      ...(scope.shared ? {
        sharedChats: {
          ...currentShared,
          [scope.chatId]: {
            ...(snapshot ? { snapshot } : (sharedState?.snapshot ? { snapshot: sharedState.snapshot } : {})),
            lastTurn: result.turn,
            turns: sharedTurns,
          },
        },
      } : snapshot ? { snapshot } : {}),
    })
    this.confirmPresetInstall(scope.scopeKey, targetSessionId, presetPlan.install, presetPlan.diagnostic)
    this.store.putRequest(scope.scopeKey, scope.requestKey, completedRequest(pending, result))
    return {
      action: 'generate',
      answer: result.answer,
      usage: result.usage,
      finishReason: result.finishReason ?? 'stop',
      sessionId: targetSessionId,
      turn: result.turn,
      idempotent: false,
      ...(retainedAtlas ? { atlasHash: retainedAtlas.hash } : {}),
      ...diagnostics,
    }
  } catch (error) {
    const bridgeError = asBridgeError(error)
    if (bridgeError.code === 'unsupported_reasoning_effort') {
      // The failed turn produced no assistant output, so dropping the
      // request record lets the client retry the same request_id after it
      // fixes the thinking setting. Other failures stay cached.
      this.store.removeRequest(scope.scopeKey, scope.requestKey)
    } else {
      try {
        this.store.putRequest(scope.scopeKey, scope.requestKey, failedRequest(pending, bridgeError))
      } catch (persistError) {
        this.log(`[dsh-session] 保存失败请求记录失败: ${persistError.message}`)
      }
    }
    throw bridgeError
  } finally {
    // Dynamic system material and sampling overrides belong only to this
    // turn. Clearing them keeps a later manual turn in the DSH UI from
    // inheriting a stale worldbook or the bridge's temperature/max_tokens.
    runtime.dynamicSystem = []
    runtime.params = {}
  }
}
