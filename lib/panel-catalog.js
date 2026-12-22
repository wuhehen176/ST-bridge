import { clientLabel } from './session-protocol.js'

export async function agentPresets(panel) {
  const current = panel.config.agentPreset ?? ''
  const unavailable = error => ({
    available: false,
    current,
    defaultId: '',
    presets: [],
    error: error instanceof Error ? error.message : String(error ?? ''),
  })
  let service
  try {
    service = panel.ctx?.get?.('agentPresets') ?? panel.engine?.getService?.('agentPresets')
  } catch (error) {
    return unavailable(error)
  }
  if (typeof service?.list !== 'function') return unavailable('')
  try {
    const rows = await service.list()
    let defaultId = ''
    try {
      defaultId = typeof service.defaultId === 'string' ? service.defaultId : ''
    } catch {
      // A missing default must not hide the usable preset list.
    }
    return {
      available: true,
      current,
      defaultId,
      presets: (Array.isArray(rows) ? rows : [])
        .filter(row => row && typeof row.id === 'string' && row.id !== '')
        .map(row => ({
          id: row.id,
          name: typeof row.name === 'string' && row.name !== '' ? row.name : row.id,
          description: typeof row.description === 'string' ? row.description : '',
          broken: typeof row.broken === 'string' ? row.broken : '',
        })),
    }
  } catch (error) {
    return unavailable(error)
  }
}

export async function modelCatalog(panel) {
  const unavailable = error => ({
    available: false,
    providers: [],
    default: null,
    error: error instanceof Error ? error.message : String(error ?? ''),
  })
  let llm
  try {
    llm = panel.ctx?.llm ?? panel.engine?.getService?.('llm')
  } catch (error) {
    return unavailable(error)
  }
  if (typeof llm?.listProviders !== 'function' || typeof llm?.listModels !== 'function') {
    return unavailable('DSH 模型目录不可用')
  }
  let defaultSelection = null
  try {
    const defaults = panel.ctx?.get?.('agentDefaultModel') ?? panel.engine?.getService?.('agentDefaultModel')
    const selected = await defaults?.currentSelection?.()
    if (selected?.provider && selected?.model) {
      defaultSelection = { provider: selected.provider, model: selected.model }
    }
  } catch {
    // The DSH default is optional; the catalog remains usable without it.
  }
  try {
    const listed = await llm.listProviders()
    const providers = Array.isArray(listed) ? listed : (Array.isArray(listed?.providers) ? listed.providers : [])
    const groups = []
    for (const provider of providers) {
      if (!provider || typeof provider.id !== 'string' || !provider.id) continue
      let models = []
      try {
        const rows = await llm.listModels(provider.id)
        models = (Array.isArray(rows) ? rows : [])
          .filter(row => row && typeof row.id === 'string' && row.id !== '')
          .map(row => ({
            id: row.id,
            name: typeof row.name === 'string' && row.name !== '' ? row.name : row.id,
            description: typeof row.description === 'string' ? row.description : '',
            reasoning: row.reasoning === true,
          }))
      } catch {
        models = []
      }
      groups.push({
        id: provider.id,
        name: typeof provider.name === 'string' && provider.name !== '' ? provider.name : provider.id,
        models,
      })
    }
    return { available: true, providers: groups, default: defaultSelection, error: '' }
  } catch (error) {
    return unavailable(error)
  }
}

export async function workspaces(panel) {
  const unavailable = error => ({
    available: false,
    current: panel.config.cwd ?? '',
    workspaces: [],
    error: error instanceof Error ? error.message : String(error ?? ''),
  })
  let registry
  try {
    registry = panel.ctx?.get?.('workspaceRegistry') ?? panel.engine?.getService?.('workspaceRegistry')
  } catch (error) {
    return unavailable(error)
  }
  if (typeof registry?.list !== 'function') return unavailable('DSH 工作区列表不可用')
  try {
    const rows = await registry.list()
    const seen = new Set()
    const workspaces = []
    for (const row of Array.isArray(rows) ? rows : []) {
      const path = typeof row?.path === 'string' ? row.path.trim() : ''
      if (!path || seen.has(path)) continue
      seen.add(path)
      workspaces.push({
        path,
        name: typeof row.name === 'string' && row.name !== ''
          ? row.name
          : (typeof row.title === 'string' && row.title !== '' ? row.title : path),
      })
    }
    return { available: true, current: panel.config.cwd ?? '', workspaces, error: '' }
  } catch (error) {
    return unavailable(error)
  }
}

export function presets(panel) {
  const configs = panel.engine.presetConfigs.list()
  const chats = panel.store.listChats()
  return {
    ...configs,
    // Per-scope install state, hashes only. No preset body and no chat text.
    installs: chats
      .filter(chat => chat.presetManagement || chat.presetDiagnostic)
      .map(chat => ({
        client_id: chat.clientId ?? 'baibai-image',
        client_label: clientLabel(chat.clientId),
        chat_id: chat.chatId,
        task_id: chat.taskId ?? 'default',
        session_id: chat.sessionId ?? '',
        preset_id: chat.presetManagement?.presetId ?? null,
        rule_hash: chat.presetManagement?.hash ?? null,
        installed_at: chat.presetManagement?.installedAt ?? null,
        last_status: chat.presetDiagnostic?.status ?? null,
        last_reason: chat.presetDiagnostic?.reason ?? null,
        original_chars: chat.presetDiagnostic?.original_chars ?? null,
        deduped_chars: chat.presetDiagnostic?.deduped_chars ?? null,
      })),
  }
}
