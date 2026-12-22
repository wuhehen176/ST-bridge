import { join } from 'node:path'
import { badRequest } from './errors.js'
import { normalizeClientId, normalizeTaskId } from './session-protocol.js'
import { normalizeSnapshotMarker } from './snapshot-diff.js'
import { normalizeSystemSnapshotMode } from './system-snapshot.js'
import { clientEndpoints } from './client-endpoints.js'
import { DEFAULT_INPUT_CLEANUP_TAGS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS } from './defaults.js'
import { ensureDir, isPlainObject, readJsonFile, writeJsonAtomic } from './util.js'

const SETTINGS_FILE = 'settings.json'
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])
const EDITABLE_KEYS = [
  'host',
  'port',
  'provider',
  'model',
  'agentPreset',
  'cwd',
  'maxTokens',
  'requestTimeoutMs',
  'toolWaitTimeoutMs',
  'maxBodyBytes',
  'authToken',
  'allowLegacyPlain',
  'sessionOnStale',
  'sessionOnArchived',
  'contextOverflow',
  'transientRetry',
  'appendFormat',
  'appendNonce',
  'allowExtensionOrigins',
  'allowNullOrigin',
  'allowRemote',
  'corsOrigins',
  'allowedClientIds',
  'clientEndpoints',
  'plainCompat',
  'inputCleanup',
  'snapshotDiff',
  'systemSnapshot',
]

function optionalString(value, name, maxLength = 1024) {
  if (value === undefined) return undefined
  if (value === null) return ''
  if (typeof value !== 'string') throw badRequest(`${name} 必须是字符串`, 'invalid_settings')
  if (value.length > maxLength) throw badRequest(`${name} 过长`, 'invalid_settings')
  return value.trim()
}

function optionalBoolean(value, name) {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw badRequest(`${name} 必须是布尔值`, 'invalid_settings')
  return value
}

function optionalInteger(value, name, min, max, allowNull = false) {
  if (value === undefined) return undefined
  if (value === null && allowNull) return null
  if (!Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`${name} 必须是 ${min}-${max} 之间的整数`, 'invalid_settings')
  }
  return value
}

function parseOrigins(value) {
  if (value === undefined) return undefined
  if (value === null || value === '') return []
  if (Array.isArray(value)) {
    if (!value.every(item => typeof item === 'string')) throw badRequest('corsOrigins 必须是字符串数组', 'invalid_settings')
    return value.map(item => item.trim()).filter(Boolean)
  }
  if (typeof value === 'string') return value.split(/[\n,]+/).map(item => item.trim()).filter(Boolean)
  throw badRequest('corsOrigins 必须是数组或逗号/换行分隔的字符串', 'invalid_settings')
}

/**
 * Validate and normalize panel-editable settings against the current config.
 * Only safe, known keys are accepted; stateDir is deliberately not editable.
 */
export function sanitizeSettings(input, current) {
  if (!isPlainObject(input)) throw badRequest('设置必须是 JSON 对象', 'invalid_settings')
  const allowRemote = optionalBoolean(input.allowRemote, 'allowRemote') ?? current.allowRemote === true
  const next = {}

  if (input.host !== undefined) {
    const host = optionalString(input.host, 'host', 255)
    if (!LOCAL_HOSTS.has(host) && !allowRemote) {
      throw badRequest('host 只允许 127.0.0.1 / localhost / ::1；需要局域网时请同时开启 allowRemote', 'invalid_settings')
    }
    next.host = host
  }
  {
    const effectiveHost = next.host ?? current.host ?? '127.0.0.1'
    if (!LOCAL_HOSTS.has(effectiveHost) && !allowRemote) {
      throw badRequest('当前 host 不是本机地址，但 allowRemote 未开启', 'invalid_settings')
    }
  }
  if (input.port !== undefined) next.port = optionalInteger(input.port, 'port', 0, 65535)
  if (input.provider !== undefined) next.provider = optionalString(input.provider, 'provider', 128)
  if (input.model !== undefined) next.model = optionalString(input.model, 'model', 256)
  {
    const provider = next.provider ?? current.provider ?? ''
    const model = next.model ?? current.model ?? ''
    if (Boolean(provider) !== Boolean(model)) {
      throw badRequest('provider 和 model 需要同时填写，或同时留空跟随 DSH 默认', 'invalid_settings')
    }
  }
  if (input.agentPreset !== undefined) {
    const preset = optionalString(input.agentPreset, 'agentPreset', 128)
    if (preset === '') throw badRequest('agentPreset 不能为空', 'invalid_settings')
    next.agentPreset = preset
  }
  if (input.cwd !== undefined) next.cwd = optionalString(input.cwd, 'cwd', 2048)
  if (input.maxTokens !== undefined) next.maxTokens = optionalInteger(input.maxTokens, 'maxTokens', 1, Number.MAX_SAFE_INTEGER, true)
  if (input.toolWaitTimeoutMs !== undefined) {
    next.toolWaitTimeoutMs = input.toolWaitTimeoutMs === 0 ? 0 : optionalInteger(input.toolWaitTimeoutMs, 'toolWaitTimeoutMs', MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
  }
  if (input.requestTimeoutMs !== undefined) {
    next.requestTimeoutMs = optionalInteger(input.requestTimeoutMs, 'requestTimeoutMs', MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
  }
  if (input.maxBodyBytes !== undefined) {
    next.maxBodyBytes = optionalInteger(input.maxBodyBytes, 'maxBodyBytes', 1024, 256 * 1024 * 1024)
  }
  if (input.allowRemote !== undefined) next.allowRemote = allowRemote
  if (input.allowLegacyPlain !== undefined) next.allowLegacyPlain = optionalBoolean(input.allowLegacyPlain, 'allowLegacyPlain')
  if (input.sessionOnStale !== undefined) {
    next.sessionOnStale = input.sessionOnStale === 'recreate' || input.sessionOnStale === true ? 'recreate' : 'error'
  }
  if (input.sessionOnArchived !== undefined) {
    next.sessionOnArchived = input.sessionOnArchived === 'recreate' || input.sessionOnArchived === true ? 'recreate' : 'error'
  }
  if (input.contextOverflow !== undefined) {
    next.contextOverflow = input.contextOverflow === 'recreate' || input.contextOverflow === true ? 'recreate' : 'error'
  }
  if (input.transientRetry !== undefined) {
    next.transientRetry = optionalInteger(input.transientRetry, 'transientRetry', 0, 2)
  }
  if (input.appendFormat !== undefined) {
    next.appendFormat = input.appendFormat === 'tagged' ? 'tagged' : 'nonce'
  }
  if (input.appendNonce !== undefined) {
    const raw = String(input.appendNonce ?? '').trim().toUpperCase().replace(/^STB-/, '')
    if (raw !== '' && !/^[A-F0-9]{8,32}$/.test(raw)) {
      throw badRequest('appendNonce 必须是 8-32 位十六进制', 'invalid_settings')
    }
    next.appendNonce = raw
  }
  if (input.allowExtensionOrigins !== undefined) {
    next.allowExtensionOrigins = optionalBoolean(input.allowExtensionOrigins, 'allowExtensionOrigins')
  }
  if (input.allowNullOrigin !== undefined) next.allowNullOrigin = optionalBoolean(input.allowNullOrigin, 'allowNullOrigin')
  if (input.corsOrigins !== undefined) next.corsOrigins = parseOrigins(input.corsOrigins)
  if (input.allowedClientIds !== undefined) {
    const raw = Array.isArray(input.allowedClientIds)
      ? input.allowedClientIds
      : String(input.allowedClientIds ?? '').split(/[\n,]+/)
    const list = raw.map(item => String(item).trim()).filter(Boolean)
    for (const item of list) normalizeClientId(item)
    next.allowedClientIds = [...new Set(list)]
  }
  if (input.clientEndpoints !== undefined) next.clientEndpoints = clientEndpoints(input.clientEndpoints)
  if (input.plainCompat !== undefined) {
    if (!isPlainObject(input.plainCompat)) throw badRequest('plainCompat 必须是对象', 'invalid_settings')
    const enabled = optionalBoolean(input.plainCompat.enabled, 'plainCompat.enabled')
      ?? (current.plainCompat?.enabled === true)
    const clientId = normalizeClientId(input.plainCompat.clientId ?? current.plainCompat?.clientId ?? 'yuzi-phone') ?? 'yuzi-phone'
    const chatId = optionalString(input.plainCompat.chatId ?? current.plainCompat?.chatId ?? 'yuzi-phone', 'plainCompat.chatId', 256)
    if (chatId === '') throw badRequest('plainCompat.chatId 不能为空', 'invalid_settings')
    const taskId = normalizeTaskId(input.plainCompat.taskId ?? current.plainCompat?.taskId ?? 'default')
    const fixedMessageCount = optionalInteger(
      input.plainCompat.fixedMessageCount ?? current.plainCompat?.fixedMessageCount ?? 0,
      'plainCompat.fixedMessageCount', 0, 4,
    )
    let fixedMessageTypes = input.plainCompat.fixedMessageTypes ?? current.plainCompat?.fixedMessageTypes ?? []
    if (!Array.isArray(fixedMessageTypes) || !fixedMessageTypes.every(type => typeof type === 'string')) {
      throw badRequest('plainCompat.fixedMessageTypes 必须是字符串数组', 'invalid_settings')
    }
    fixedMessageTypes = fixedMessageTypes.map(type => type.trim()).filter(Boolean)
    if (fixedMessageTypes.length !== fixedMessageCount) {
      throw badRequest('plainCompat.fixedMessageTypes 必须与 fixedMessageCount 逐条对应', 'invalid_settings')
    }
    if (new Set(fixedMessageTypes).size !== fixedMessageTypes.length) {
      throw badRequest('plainCompat.fixedMessageTypes 不能重复', 'invalid_settings')
    }
    for (const type of fixedMessageTypes) {
      if (!['prefix', 'spec', 'contract', 'check'].includes(type)) {
        throw badRequest(`plainCompat.fixedMessageTypes 只能是 prefix/spec/contract/check: ${type}`, 'invalid_settings')
      }
    }
    next.plainCompat = { enabled, clientId, chatId, taskId, fixedMessageCount, fixedMessageTypes }
  }
  if (input.inputCleanup !== undefined) {
    if (!isPlainObject(input.inputCleanup)) throw badRequest('inputCleanup 必须是对象', 'invalid_settings')
    const enabled = optionalBoolean(input.inputCleanup.enabled, 'inputCleanup.enabled')
      ?? (current.inputCleanup?.enabled !== false)
    const rawTags = input.inputCleanup.tags ?? current.inputCleanup?.tags ?? [...DEFAULT_INPUT_CLEANUP_TAGS]
    if (!Array.isArray(rawTags) || rawTags.length === 0 || rawTags.length > 8) {
      throw badRequest('inputCleanup.tags 必须是 1-8 个标签名', 'invalid_settings')
    }
    const tags = [...new Set(rawTags
      .map(tag => String(tag).trim().replace(/^<\/?/, '').replace(/\/?>$/, ''))
      .filter(Boolean))]
    for (const tag of tags) {
      if (!/^[\p{L}\p{N}_.:-]{1,64}$/u.test(tag)) throw badRequest(`inputCleanup 标签名无效: ${tag}`, 'invalid_settings')
    }
    if (tags.length === 0) throw badRequest('inputCleanup.tags 不能为空', 'invalid_settings')
    next.inputCleanup = { enabled, tags }
  }
  if (input.snapshotDiff !== undefined) {
    if (!isPlainObject(input.snapshotDiff)) throw badRequest('snapshotDiff 必须是对象', 'invalid_settings')
    const enabled = optionalBoolean(input.snapshotDiff.enabled, 'snapshotDiff.enabled')
      ?? (current.snapshotDiff?.enabled === true)
    const rawMarker = input.snapshotDiff.marker ?? current.snapshotDiff?.marker ?? ''
    const marker = normalizeSnapshotMarker(rawMarker)
    if (String(rawMarker).trim() !== '' && marker === '') {
      throw badRequest('snapshotDiff.marker 必须是 8-32 位十六进制', 'invalid_settings')
    }
    const rawClients = input.snapshotDiff.clients ?? current.snapshotDiff?.clients ?? ['shujuku', 'yuzi-phone']
    if (!Array.isArray(rawClients) || rawClients.length > 32) {
      throw badRequest('snapshotDiff.clients 必须是数组（最多32个）', 'invalid_settings')
    }
    const clients = [...new Set(rawClients.map(client => String(client).trim()).filter(Boolean))]
    for (const client of clients) normalizeClientId(client)
    const onDivergence = input.snapshotDiff.onDivergence === 'branch'
      ? 'branch'
      : (input.snapshotDiff.onDivergence === 'full' ? 'full' : (current.snapshotDiff?.onDivergence ?? 'full'))
    const mode = input.snapshotDiff.mode === 'marker'
      ? 'marker'
      : (input.snapshotDiff.mode === 'auto' ? 'auto' : (current.snapshotDiff?.mode ?? 'auto'))
    const maxBlockChars = optionalInteger(
      input.snapshotDiff.maxBlockChars ?? current.snapshotDiff?.maxBlockChars ?? 2000,
      'snapshotDiff.maxBlockChars', 64, 20000,
    )
    const matchContent = optionalBoolean(input.snapshotDiff.matchContent, 'snapshotDiff.matchContent')
      ?? (current.snapshotDiff?.matchContent === true)
    next.snapshotDiff = { enabled, matchContent, mode, marker, maxBlockChars, clients, onDivergence }
  }
  if (input.systemSnapshot !== undefined) {
    if (!isPlainObject(input.systemSnapshot)) throw badRequest('systemSnapshot 必须是对象', 'invalid_settings')
    next.systemSnapshot = {
      mode: normalizeSystemSnapshotMode(input.systemSnapshot.mode ?? current.systemSnapshot?.mode),
    }
  }

  if (input.clearAuthToken === true) {
    next.authToken = ''
  } else if (input.authToken !== undefined) {
    // An empty field means "leave the stored token unchanged" so the panel
    // never needs to display a secret.
    const token = optionalString(input.authToken, 'authToken', 4096)
    if (token !== '' && token !== '<set>' && token !== '<redacted>') next.authToken = token
  }

  if (next.cwd !== undefined) {
    if (next.cwd === '') throw badRequest('cwd 不能为空', 'invalid_settings')
    ensureDir(next.cwd)
  }
  return { settings: next, warnings: [] }
}

export function panelSettingsPath(stateDir) {
  return join(stateDir, SETTINGS_FILE)
}

/** Apply persisted panel settings on Host boot. Invalid values are ignored. */
export function applyPersistedSettings(config) {
  const file = panelSettingsPath(config.stateDir)
  let raw
  try {
    raw = readJsonFile(file, undefined)
  } catch (error) {
    return { applied: false, warnings: [`设置文件无法解析，已忽略: ${error instanceof Error ? error.message : String(error)}`] }
  }
  if (!isPlainObject(raw)) return { applied: false, warnings: [] }
  try {
    const { settings } = sanitizeSettings(raw, config)
    Object.assign(config, settings)
    return { applied: true, warnings: [] }
  } catch (error) {
    return { applied: false, warnings: [error instanceof Error ? error.message : String(error)] }
  }
}

export function persistedSettings(config) {
  const settings = {}
  for (const key of EDITABLE_KEYS) {
    if (config[key] !== undefined) settings[key] = config[key]
  }
  // Empty authToken normally means "keep current" in the panel. Persisting an
  // explicit clear flag lets a boot with a token from cordis.patch.yml still
  // honor a later panel-side clear.
  settings.clearAuthToken = !config.authToken
  return settings
}

export function saveSettings(file, config) {
  ensureDir(config.stateDir)
  writeJsonAtomic(file, persistedSettings(config))
}
