import { bindingInfo, recentFailures } from './session-health.js'
import * as catalog from './panel-catalog.js'
import { sanitizeSettings, panelSettingsPath, persistedSettings, saveSettings } from './panel-settings.js'
import { toolDetails } from './tool-diagnostics.js'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { BridgeError, badRequest, conflict } from './errors.js'
import { clientLabel, normalizeClientId, normalizeTaskId, resolveScope } from './session-protocol.js'
import { normalizeSystemSnapshotMode } from './system-snapshot.js'
import { clientEndpoints } from './client-endpoints.js'
import { DEFAULT_INPUT_CLEANUP_TAGS, SYSTEM_SNAPSHOT_MODES } from './defaults.js'
import { isPlainObject } from './util.js'

export { sanitizeSettings, panelSettingsPath, applyPersistedSettings } from './panel-settings.js'

function lanBridgeUrls(port) {
  const urls = []
  for (const addresses of Object.values(networkInterfaces())) {
    for (const item of addresses ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue
      urls.push(`http://${item.address}:${port}/v1`)
    }
  }
  return [...new Set(urls)]
}

function readTail(file, maxBytes = 32 * 1024) {
  try {
    const text = readFileSync(file, 'utf8')
    const tail = text.length > maxBytes ? text.slice(-maxBytes) : text
    return tail.split(/\r?\n/).slice(-120).join('\n')
  } catch {
    return ''
  }
}

/**
 * Host-side controller for the DSH settings panel. The browser half calls
 * these endpoints through connection.rpc.
 */
export class PanelController {
  constructor({ ctx, config, store, engine, serverControl, pairing, log, version }) {
    this.ctx = ctx
    this.config = config
    this.store = store
    this.engine = engine
    this.serverControl = serverControl
    this.pairing = pairing
    this.log = log
    this.version = version
    this.stateDir = config.stateDir
    this.settingsFile = panelSettingsPath(config.stateDir)
    this.logFile = join(config.stateDir, 'bridge.log')
  }

  async call(endpoint, payload) {
    try {
      if (endpoint === 'save' || endpoint === 'save_raw') this.log(`[panel] 收到 ${endpoint} 请求`)
      switch (endpoint) {
        case 'status': return { ok: true, value: this.status() }
        case 'save': return { ok: true, value: this.save(payload) }
        case 'raw': return { ok: true, value: this.raw() }
        case 'save_raw': return { ok: true, value: await this.saveRaw(payload) }
        case 'action': return { ok: true, value: await this.action(payload) }
        case 'tool_details': return { ok: true, value: await toolDetails(this.engine, this.toolChat(payload)) }
        case 'rules': return { ok: true, value: this.rules(payload) }
        case 'agent_presets': return { ok: true, value: await this.agentPresets() }
        case 'model_catalog': return { ok: true, value: await this.modelCatalog() }
        case 'workspaces': return { ok: true, value: await this.workspaces() }
        case 'presets': return { ok: true, value: this.presets() }
        case 'save_presets': return { ok: true, value: this.engine.presetConfigs.save(payload) }
        default:
          return { ok: false, error: { code: 'not-found', message: `未知设置接口 ${JSON.stringify(endpoint)}`, details: {} } }
      }
    } catch (error) {
      if (endpoint === 'save' || endpoint === 'save_raw') {
        this.log(`[panel] ${endpoint} 失败: ${error instanceof Error ? error.message : String(error)}`)
      }
      return {
        ok: false,
        error: {
          code: typeof error?.code === 'string' ? error.code : 'panel-error',
          message: error instanceof Error ? error.message : String(error),
          details: {},
        },
      }
    }
  }

  status() {
    const endpoints = new Map((this.config.clientEndpoints ?? []).map(item => [item.id, item]))
    const defaults = {}
    try {
      Object.assign(defaults, this.engine.getService?.('agentDefaultModel')?.currentSelection?.())
      defaults.cwd = this.engine.effectiveCwd?.()
    } catch { /* Optional catalogs can be unavailable during startup. */ }
    const chats = this.store.listChats()
      .slice()
      .sort((left, right) => String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? '')))
      .map(chat => ({
        client_id: chat.clientId ?? 'baibai-image',
        client_label: clientLabel(chat.clientId),
        chat_id: chat.chatId,
        task_id: chat.taskId ?? 'default',
        session_id: chat.sessionId,
        ...bindingInfo(this.engine, chat, endpoints.get(chat.clientId), defaults),
        title: chat.title,
        fixed_rule_types: chat.fixedRules?.map(rule => rule.type) ?? [],
        tool_state: this.engine.externalTools?.state(chat) ?? (chat.lastExternalTool?.sessionId === chat.sessionId ? chat.lastExternalTool?.state : undefined),
        has_snapshot: Boolean(chat.snapshot || Object.values(chat.sharedChats ?? {}).some(item => item?.snapshot)),
        known_messages: chat.knownMessages?.length ?? 0,
        protocol: chat.protocol ?? null,
        last_target: chat.lastTarget ?? null,
        previous_sessions: chat.previousSessions?.length ?? 0,
        updated_at: chat.updatedAt,
      }))
    const sessions = new Set(chats.map(chat => chat.session_id).filter(Boolean))
    return {
      running: this.serverControl.isRunning(),
      active: this.serverControl.address?.() ?? null,
      version: this.version,
      state_dir: this.stateDir,
      settings_file: this.settingsFile,
      log_file: this.logFile,
      service: {
        host: this.config.host,
        port: this.config.port,
        toolWaitTimeoutMs: this.config.toolWaitTimeoutMs ?? 0,
        requestTimeoutMs: this.config.requestTimeoutMs,
        maxBodyBytes: this.config.maxBodyBytes,
        authTokenSet: Boolean(this.config.authToken),
        allowLegacyPlain: this.config.allowLegacyPlain === true,
        sessionOnStale: this.config.sessionOnStale ?? 'error',
        sessionOnArchived: this.config.sessionOnArchived ?? 'error',
        contextOverflow: this.config.contextOverflow ?? 'error',
        transientRetry: this.config.transientRetry ?? 0,
        appendFormat: this.config.appendFormat ?? 'nonce',
        appendNonce: this.config.appendNonce ?? '7F3A9C2E',
        allowRemote: this.config.allowRemote === true,
        allowExtensionOrigins: this.config.allowExtensionOrigins !== false,
        allowNullOrigin: this.config.allowNullOrigin === true,
        corsOrigins: this.config.corsOrigins ?? [],
        allowedClientIds: this.config.allowedClientIds ?? [],
        clientEndpoints: clientEndpoints(this.config.clientEndpoints),
        plainCompat: this.config.plainCompat ?? { enabled: false, clientId: 'yuzi-phone', chatId: 'yuzi-phone', taskId: 'default', fixedMessageCount: 0, fixedMessageTypes: [] },
        inputCleanup: this.config.inputCleanup ?? { enabled: true, tags: [...DEFAULT_INPUT_CLEANUP_TAGS] },
        snapshotDiff: this.config.snapshotDiff ?? { enabled: false, mode: 'auto', marker: '', maxBlockChars: 2000, clients: ['shujuku', 'yuzi-phone'], onDivergence: 'full' },
        systemSnapshot: { mode: normalizeSystemSnapshotMode(this.config.systemSnapshot?.mode), modes: [...SYSTEM_SNAPSHOT_MODES] },
        defaults: { inputCleanupTags: [...DEFAULT_INPUT_CLEANUP_TAGS] },
      },
      network: {
        mobileEnabled: !['127.0.0.1', 'localhost', '::1'].includes(this.config.host),
        urls: lanBridgeUrls(this.config.port),
        tokenSet: Boolean(this.config.authToken),
      },
      pairing: {
        invite: this.pairing?.currentInvite() ?? null,
        requests: this.pairing?.listRequests() ?? [],
        devices: this.pairing?.listDevices() ?? [],
        corrupt: this.pairing?.corrupt === true,
      },
      model: {
        provider: this.config.provider ?? '',
        model: this.config.model ?? '',
        agentPreset: this.config.agentPreset ?? '',
        cwd: this.config.cwd ?? '',
        maxTokens: this.config.maxTokens ?? null,
      },
      counts: {
        scopes: chats.length,
        sessions: sessions.size,
        fixed_rules: chats.reduce((sum, chat) => sum + chat.fixed_rule_types.length, 0),
      },
      chats,
      failures: recentFailures(this.engine),
      capabilities: this.engine.capabilities(),
      log_tail: readTail(this.logFile),
    }
  }

  save(payload) {
    const input = isPlainObject(payload?.settings) ? payload.settings : payload
    const before = { ...this.config }
    const { settings, warnings } = sanitizeSettings(input, this.config)
    const previousEndpoints = new Map(clientEndpoints(before.clientEndpoints ?? []).map(entry => [entry.id, entry]))
    const nextEndpoints = new Map(clientEndpoints(settings.clientEndpoints ?? before.clientEndpoints ?? []).map(entry => [entry.id, entry]))
    const sharedChanged = [...nextEndpoints.values()]
      .filter(entry => (previousEndpoints.get(entry.id)?.persistentSession === true) !== (entry.persistentSession === true))
      .map(entry => entry.id)
    for (const id of sharedChanged) {
      const sharedKey = this.engine.sharedKeyFor?.(id)
      const busy = this.engine.queues?.has(sharedKey)
        || this.store.listChats().some(chat =>
          (chat.clientId === id || chat.scopeKey === sharedKey)
          && this.engine.queues?.has(chat.scopeKey || chat.chatId))
      if (busy) throw conflict(`插件 ${id} 还有请求未结束，不能切换持续会话`, 'chat_busy')
    }
    Object.assign(this.config, settings)
    try {
      saveSettings(this.settingsFile, this.config)
    } catch (error) {
      Object.assign(this.config, before)
      throw error
    }
    for (const id of sharedChanged) this.engine.resetClient?.(id)
    const restartRequired = before.host !== this.config.host || before.port !== this.config.port
    this.log(`[panel] 设置已保存${restartRequired ? '（host/port 需重启桥接服务）' : ''}`)
    return {
      ok: true,
      applied: Object.keys(settings),
      restart_required: restartRequired,
      warnings,
      status: this.status(),
    }
  }

  raw() {
    return {
      settings_file: this.settingsFile,
      settings: { ...persistedSettings(this.config), authToken: '' },
      authTokenSet: Boolean(this.config.authToken),
      effective: {
        ...persistedSettings(this.config),
        authToken: this.config.authToken ? '<set>' : '',
        stateDir: this.config.stateDir,
      },
      restart_required: false,
    }
  }

  async saveRaw(payload) {
    if (!isPlainObject(payload)) throw badRequest('原始配置必须是 JSON 对象', 'invalid_settings')
    const settings = isPlainObject(payload.settings) ? payload.settings : payload
    const result = this.save({ settings })
    if (payload.restart === true) {
      await this.serverControl.restart()
      return { ...result, restarted: true }
    }
    return result
  }

  async action(payload) {
    if (!isPlainObject(payload)) throw badRequest('action 必须是对象', 'invalid_action')
    const action = String(payload.action ?? '')
    if (action === 'enable_mobile_access') {
      const generated = !this.config.authToken
      if (generated) this.config.authToken = randomBytes(24).toString('hex')
      this.config.allowRemote = true
      this.config.host = '0.0.0.0'
      saveSettings(this.settingsFile, this.config)
      await this.serverControl.restart()
      this.log(`[panel] 已开启局域网访问 port=${this.config.port}`)
      return {
        ok: true,
        restarted: true,
        token: generated ? this.config.authToken : null,
        tokenSet: true,
        urls: lanBridgeUrls(this.config.port),
      }
    }
    if (action === 'disable_mobile_access') {
      this.config.allowRemote = false
      this.config.host = '127.0.0.1'
      saveSettings(this.settingsFile, this.config)
      await this.serverControl.restart()
      this.log('[panel] 已关闭局域网访问')
      return { ok: true, restarted: true }
    }
    if (action === 'pair_start') {
      if (!this.pairing) throw new BridgeError(503, 'pairing_unavailable', '配对服务未启动')
      const invite = this.pairing.startInvite()
      const urls = lanBridgeUrls(this.config.port)
      const base = urls[0] ?? `http://127.0.0.1:${this.config.port}/v1`
      return {
        ok: true,
        ...invite,
        urls,
        pairUrl: `${new URL(base).origin}/pair?code=${invite.code}`,
      }
    }
    if (action === 'pair_list') {
      if (!this.pairing) throw new BridgeError(503, 'pairing_unavailable', '配对服务未启动')
      return {
        ok: true,
        requests: this.pairing.listRequests(),
        devices: this.pairing.listDevices(),
        corrupt: this.pairing.corrupt === true,
      }
    }
    if (action === 'pair_approve') {
      if (!this.pairing) throw new BridgeError(503, 'pairing_unavailable', '配对服务未启动')
      const pairId = String(payload.pairId ?? payload.pair_id ?? '')
      if (!pairId) throw badRequest('缺少 pairId', 'missing_pair_id')
      return { ok: true, ...this.pairing.approve(pairId) }
    }
    if (action === 'pair_reject') {
      if (!this.pairing) throw new BridgeError(503, 'pairing_unavailable', '配对服务未启动')
      const pairId = String(payload.pairId ?? payload.pair_id ?? '')
      if (!pairId) throw badRequest('缺少 pairId', 'missing_pair_id')
      return { ok: true, ...this.pairing.reject(pairId) }
    }
    if (action === 'device_revoke') {
      if (!this.pairing) throw new BridgeError(503, 'pairing_unavailable', '配对服务未启动')
      const deviceId = String(payload.deviceId ?? payload.device_id ?? '')
      if (!deviceId) throw badRequest('缺少 deviceId', 'missing_device_id')
      return this.pairing.revoke(deviceId)
    }
    if (action === 'device_clear') {
      if (!this.pairing) throw new BridgeError(503, 'pairing_unavailable', '配对服务未启动')
      this.pairing.clearDevices()
      return { ok: true }
    }
    if (action === 'rotate_auth_token') {
      const token = randomBytes(24).toString('hex')
      this.config.authToken = token
      saveSettings(this.settingsFile, this.config)
      this.log('[panel] 已生成新的桥接访问令牌')
      return { ok: true, token }
    }
    if (action === 'rotate_append_nonce') {
      const nonce = randomBytes(6).toString('hex').toUpperCase()
      this.config.appendNonce = nonce
      saveSettings(this.settingsFile, this.config)
      this.log(`[panel] 已生成新的追加分隔标记 ${nonce}`)
      return { ok: true, nonce }
    }
    if (action === 'rotate_snapshot_marker') {
      const marker = randomBytes(6).toString('hex').toUpperCase()
      const current = this.config.snapshotDiff ?? {}
      this.config.snapshotDiff = { ...current, enabled: true, marker }
      saveSettings(this.settingsFile, this.config)
      this.log(`[panel] 已生成新的快照标记 ${marker}`);
      return { ok: true, marker }
    }
    if (action === 'reset_preset') {
      const scope = this.scopeFrom(payload)
      const chat = this.store.getChat(scope.scopeKey)
      if (!chat) return { ok: false, reason: 'no-binding' }
      this.store.updateChat(scope.scopeKey, { presetManagement: null, presetDiagnostic: null })
      this.log(`[panel] 清除固定预设安装状态 ${scope.clientId}/${scope.chatId}/${scope.taskId}`)
      return { ok: true, action }
    }
    if (action === 'recover_tool') return this.engine.externalTools.recover(this.toolChat(payload), payload)
    if (action === 'reset_binding') {
      const scope = this.scopeFrom(payload)
      if (payload.session_id) {
        const chat = this.toolChat(payload)
        if (payload.rebuild && chat.externalToolPending) throw conflict('请先核对未完成的工具调用，再重建绑定', 'tool_result_required')
        scope.scopeKey = chat.scopeKey || chat.chatId
        if (payload.rebuild) scope.rebuild = true
      }
      return { ...this.engine.resetScoped(scope), action }
    }
    if (action === 'clear_rules') {
      const scope = this.scopeFrom(payload)
      return { ...this.engine.clearRules(scope), action }
    }
    if (action === 'clear_bindings') {
      if (payload.confirm !== 'RESET') {
        throw conflict('清空全部绑定需要输入确认词 RESET', 'confirmation_required')
      }
      if (this.engine.queues?.size > 0) {
        throw conflict('仍有请求正在处理，请等待完成后再清空绑定', 'chat_busy')
      }
      const removed = this.store.clearAll()
      this.log(`[panel] 清空全部绑定 ${removed} 个 scope`)
      return { ok: true, action, removed }
    }
    if (action === 'stop') {
      await this.serverControl.stop()
      return { ok: true, action, running: false }
    }
    if (action === 'start') {
      await this.serverControl.start()
      return { ok: true, action, running: true }
    }
    if (action === 'restart') {
      await this.serverControl.restart()
      return { ok: true, action, running: true, status: this.status() }
    }
    if (action === 'open_log') {
      return { ok: true, action, path: this.logFile }
    }
    throw badRequest(`未知 action ${JSON.stringify(action)}`, 'invalid_action')
  }

  rules(payload) {
    const scope = this.scopeFrom(payload)
    const chat = this.store.getChat(scope.scopeKey)
    return {
      client_id: scope.clientId,
      client_label: clientLabel(scope.clientId),
      chat_id: scope.chatId,
      task_id: scope.taskId,
      session_id: chat?.sessionId ?? '',
      title: chat?.title ?? '',
      fixed_rules: (chat?.fixedRules ?? []).map(rule => ({ type: rule.type, role: rule.role, text: rule.text })),
    }
  }

  async agentPresets() { return catalog.agentPresets(this) }
  async modelCatalog() { return catalog.modelCatalog(this) }
  async workspaces() { return catalog.workspaces(this) }
  presets() { return catalog.presets(this) }

  // Match the stored binding, even if the plugin has since changed its sharing policy.
  toolChat(payload) {
    const chat = this.store.listChats().find(row => row.sessionId && row.sessionId === payload?.session_id &&
      (row.clientId ?? 'baibai-image') === payload.client_id && row.chatId === payload.chat_id &&
      (row.taskId ?? 'default') === payload.task_id)
    if (!chat) throw badRequest('会话绑定已变化，请刷新', 'tool_state_changed')
    return chat
  }

  scopeFrom(payload) {
    const chatId = String(payload?.chat_id ?? payload?.chatId ?? '').trim()
    if (!chatId) throw badRequest('缺少 chat_id', 'missing_chat_id')
    const clientId = normalizeClientId(payload?.client_id ?? payload?.clientId)
    const taskId = normalizeTaskId(payload?.task_id ?? payload?.taskId)
    return this.engine.scopeFor?.({ clientId, chatId, taskId }) ?? resolveScope({ clientId, chatId, taskId })
  }
}

const CHANNEL = '/st-bridge'
const RPC_BODY_LIMIT = 1024 * 1024

function rejectRequest(ctx, req) {
  try {
    const rejection = ctx.connection?.requestRejection?.({ headers: req.headers })
    if (rejection !== undefined) return rejection
    if (typeof ctx.connection?.requestRejection === 'function') return undefined
  } catch {
    // Fall through to the loopback rule.
  }
  const host = String(req.headers.host ?? '').replace(/:\d+$/u, '').replace(/^\[|\]$/gu, '')
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' ? undefined : 403
}

async function readRpcBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > RPC_BODY_LIMIT) throw badRequest('设置请求体过大', 'payload_too_large')
    chunks.push(chunk)
  }
  if (size === 0) return undefined
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw badRequest('设置请求体不是合法 JSON', 'invalid_json')
  }
}

function sendRpcJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/**
 * Register the browser settings channel. Prefer DSH's own connection RPC
 * registry (it applies the browser trust fence); fall back to a guarded Web
 * route with the same envelope.
 */
export function registerPanelRpc(ctx, panel, log) {
  try {
    const handle = ctx.connection?.rpc?.handle
    if (typeof handle === 'function') {
      const dispose = handle.call(ctx.connection.rpc, CHANNEL, (endpoint, payload) => panel.call(endpoint, payload))
      if (typeof dispose === 'function') return dispose
    }
  } catch (error) {
    log(`[panel] connection.rpc.handle 不可用，改用 Web 路由: ${error instanceof Error ? error.message : String(error)}`)
  }

  const webServer = ctx.webServer
  if (!webServer?.register) {
    log('[panel] webServer 不可用，设置页无法连接 Host')
    return undefined
  }
  const route = {
    kind: 'prefix',
    path: CHANNEL,
    handler: async (req, res) => {
      try {
        const rejection = rejectRequest(ctx, req)
        if (rejection !== undefined) {
          res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('method not allowed')
          return
        }
        const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
        const endpoint = decodeURIComponent(pathname.slice(CHANNEL.length).replace(/^\/+/u, ''))
        const message = await readRpcBody(req)
        const rpcId = typeof message?.rpcId === 'string' ? message.rpcId : 'invalid-request'
        if (message?.type !== 'client-request' || message.method !== endpoint) {
          sendRpcJson(res, 400, {
            type: 'server-response',
            rpcId,
            result: { ok: false, error: { code: 'bad-request', message: '请求信封与 endpoint 不匹配', details: {} } },
          })
          return
        }
        sendRpcJson(res, 200, { type: 'server-response', rpcId, result: await panel.call(endpoint, message.payload) })
      } catch (error) {
        log(`[panel] RPC 失败: ${error instanceof Error ? error.message : String(error)}`)
        if (!res.headersSent) {
          sendRpcJson(res, 500, {
            type: 'server-response',
            rpcId: 'invalid-request',
            result: { ok: false, error: { code: 'internal', message: error instanceof Error ? error.message : String(error), details: {} } },
          })
        } else {
          res.destroy()
        }
      }
    },
  }
  return webServer.register(route)
}
