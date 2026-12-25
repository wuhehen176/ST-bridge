const { MIN_TIMEOUT_MS, MAX_TIMEOUT_MS } = require('./defaults.js')
const React = require('react')
const h = React.createElement
const { CSS } = require('./theme.js')
const { failureText, Field, Check, formFrom } = require('./helpers.js')
const { renderEndpoints } = require('./endpoints.js')

const { Sessions } = require('./sessions.js')
const { Context } = require('./context.js')

const errorText = err => err instanceof Error ? err.message : String(err)

function needsRestart(status) {
  if (!status?.active) return false
  const { active, service } = status
  return active.host !== service.host || (service.port !== 0 && active.port !== service.port)
}

function Panel(props) {
  const rpcRef = React.useRef(props.rpcCall)
  rpcRef.current = props.rpcCall
  const [status, setStatus] = React.useState(null)
  const [form, setForm] = React.useState(formFrom(null))
  const [sessionPlugin, setSessionPlugin] = React.useState('')
  const [tab, selectTab] = React.useState('general')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [notice, showNotice] = React.useState(null)
  const page = React.useRef(0)
  const revision = page.current
  const setTab = next => {
    if (next === tab) return
    page.current++
    showNotice(null)
    selectTab(next)
  }
  const setNotice = (text, pinned = false) => {
    if (revision === page.current) showNotice(text ? { text, pinned } : null)
  }
  React.useEffect(() => {
    if (!notice || notice.pinned) return
    const timer = setTimeout(() => showNotice(null), 4000)
    return () => clearTimeout(timer)
  }, [notice])
  const [rules, setRules] = React.useState(null)
  const rulesRef = React.useRef(null)
  const [dangerText, setDangerText] = React.useState('')
  const [rawText, setRawText] = React.useState('')
  const [rawLoaded, setRawLoaded] = React.useState(false)
  const [presets, setPresets] = React.useState(null)
  const [agentPresetOptions, setAgentPresetOptions] = React.useState(null)
  const [modelCatalog, setModelCatalog] = React.useState(null)
  const [workspaceOptions, setWorkspaceOptions] = React.useState(null)
  const [endpointBase, setEndpointBase] = React.useState('')
  const [savedFingerprint, setSavedFingerprint] = React.useState('')

  const rpc = React.useCallback(async (endpoint, payload = {}) => {
    const result = await rpcRef.current(endpoint, payload)
    if (!result || result.ok !== true) throw new Error(failureText(result))
    return result.value
  }, [])

  React.useEffect(() => {
    if (tab !== 'clients' && tab !== 'endpoints') return
    let cancelled = false
    rpc('status').then(value => {
      if (!cancelled) setStatus(current => ({ ...current, chats: value.chats, failures: value.failures }))
    }).catch(err => { if (!cancelled) setError(errorText(err)) })
    return () => { cancelled = true }
  }, [tab, rpc])

  const load = React.useCallback(async (keepDraft = false) => {
    try {
      const value = await rpc('status')
      const next = formFrom(value)
      setStatus(value)
      if (!keepDraft) {
        setForm(next)
        setSavedFingerprint(JSON.stringify(next))
      }
      setError('')
    } catch (err) {
      setError(errorText(err))
    }
  }, [rpc])

  React.useEffect(() => { void load() }, [load])

  React.useEffect(() => {
    rulesRef.current?.scrollIntoView({ block: 'nearest' })
  }, [rules, tab])

  React.useEffect(() => {
    if (tab !== 'general' || !status?.pairing?.invite) return
    let cancelled = false
    let timer
    const poll = async () => {
      try {
        const value = await rpc('status')
        if (!cancelled) setStatus(value)
      } catch { /* keep the last known pairing state */ }
      if (!cancelled) timer = setTimeout(poll, 3000)
    }
    timer = setTimeout(poll, 3000)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [tab, status?.pairing?.invite?.code, rpc])

  React.useEffect(() => {
    if (tab !== 'advanced' || rawLoaded) return
    let cancelled = false
    void (async () => {
      try {
        const value = await rpc('raw')
        if (!cancelled) {
          setRawText(JSON.stringify(value.settings, null, 2))
          setRawLoaded(true)
        }
      } catch (err) {
        if (!cancelled) setError(errorText(err))
      }
    })()
    return () => { cancelled = true }
  }, [tab, rawLoaded, rpc])

  React.useEffect(() => {
    if (tab !== 'endpoints') return
    let cancelled = false
    void (async () => {
      const [presets, models, workspaces] = await Promise.allSettled([
        rpc('agent_presets'), rpc('model_catalog'), rpc('workspaces'),
      ])
      if (cancelled) return
      const catalog = ({ status, value, reason }, fallback) => status === 'fulfilled' ? value
        : { available: false, ...fallback, error: reason?.message ?? String(reason ?? '') }
      setAgentPresetOptions(presets.status === 'fulfilled' ? presets.value : {
        available: false, presets: [], error: failureText({ error: { message: presets.reason?.message ?? presets.reason } }),
      })
      setModelCatalog(catalog(models, { providers: [], default: null }))
      setWorkspaceOptions(catalog(workspaces, { current: '', workspaces: [] }))
    })()
    return () => { cancelled = true }
  }, [tab, rpc])

  const setField = (key, value) => setForm(current => ({ ...current, [key]: value }))

  const run = async (label, operation, saved = false) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const message = await operation()
      if (typeof message === 'string' && message) setNotice(message)
      await load(!saved && dirty)
      return true
    } catch (err) {
      setError(`${label}失败：${errorText(err)}`)
      return false
    } finally {
      setBusy(false)
    }
  }

  const save = () => run('保存设置', async () => {
    const payload = {
      host: form.host.trim(),
      port: Number(form.port),
      toolWaitTimeoutMs: Number(form.toolWaitTimeoutMs),
      requestTimeoutMs: Number(form.requestTimeoutMs),
      maxBodyBytes: Number(form.maxBodyBytes),
      allowLegacyPlain: form.allowLegacyPlain,
      sessionOnStale: form.sessionOnStale ? 'recreate' : 'error',
      sessionOnArchived: form.sessionOnArchived ? 'recreate' : 'error',
      contextOverflow: form.contextOverflow ? 'recreate' : 'error',
      transientRetry: Number(form.transientRetry) || 0,
      allowRemote: form.allowRemote,
      allowExtensionOrigins: form.allowExtensionOrigins,
      allowNullOrigin: form.allowNullOrigin,
      corsOrigins: form.corsText.split(/[\n,]+/).map(item => item.trim()).filter(Boolean),
      allowedClientIds: form.allowedClientsText.split(/[\n,]+/).map(item => item.trim()).filter(Boolean),
      clientEndpoints: form.clientEndpoints.map(entry => ({
        ...entry,
        provider: String(entry.provider ?? '').trim(),
        model: String(entry.model ?? '').trim(),
        agentPreset: String(entry.agentPreset ?? '').trim(),
        cwd: String(entry.cwd ?? '').trim(),
        maxTokens: entry.maxTokens === '' || entry.maxTokens == null ? null : Number(entry.maxTokens),
      })),
      plainCompat: {
        enabled: form.plainCompatEnabled,
        clientId: form.plainCompatClientId.trim() || 'yuzi-phone',
        chatId: form.plainCompatChatId.trim() || 'yuzi-phone',
        taskId: form.plainCompatTaskId.trim() || 'default',
        fixedMessageCount: Number(form.plainCompatFixedCount) || 0,
        fixedMessageTypes: form.plainCompatFixedTypes.split(/[\n,]+/).map(item => item.trim()).filter(Boolean),
      },
      inputCleanup: {
        enabled: form.inputCleanupEnabled,
        tags: form.inputCleanupTags
          .split(/[\n,，、;；]+/)
          .map(item => item.trim().replace(/^<\/?/, '').replace(/\/?>$/, ''))
          .filter(Boolean),
      },
      snapshotDiff: {
        enabled: form.snapshotEnabled,
        matchContent: form.snapshotMatchContent,
        mode: form.snapshotMode === 'marker' ? 'marker' : 'auto',
        maxBlockChars: Number(form.snapshotMaxBlockChars) || 2000,
        marker: form.snapshotMarker.trim(),
        clients: form.snapshotClientsText.split(/[\n,]+/).map(item => item.trim()).filter(Boolean),
      },
      systemSnapshot: { mode: form.systemSnapshotMode },
      appendFormat: form.appendFormat === 'tagged' ? 'tagged' : 'nonce',
      appendNonce: form.appendNonce.trim(),
    }
    if (!Number.isInteger(payload.port) || payload.port < 1 || payload.port > 65535) {
      throw new Error('端口必须是 1-65535 的整数')
    }
    if (form.authToken.trim() !== '') payload.authToken = form.authToken.trim()
    if (form.clearAuthToken) payload.clearAuthToken = true
    const result = await rpc('save', { settings: payload })
    setRawLoaded(false)
    const edited = payload.clientEndpoints.filter(entry => {
      const old = status.service.clientEndpoints?.find(item => item.id === entry.id)
      return old && ['model','provider','agentPreset','cwd','skillId'].some(key => (old[key] || '') !== (entry[key] || ''))
    })
    const affected = result.status.chats.filter(chat => chat.changes?.length && edited.some(entry => entry.id === chat.client_id))
    if (affected.length) {
      setSessionPlugin(edited.length === 1 ? edited[0].id : '')
      setTab('clients')
      showNotice({ text: `已保存。${affected.length} 个会话沿用旧配置，按需选择「应用新配置」。` })
      return ''
    }
    return needsRestart(result.status) ? '' : '设置已保存。'
  }, true)

  const callAction = (action, payload) => rpc('action', { action, ...payload })
  const action = (name, payload) => run(`操作 ${name}`, async () => {
    await callAction(name, payload)
    if (payload?.rebuild) return '已解除旧绑定，下次请求将使用新配置。'
    return name === 'restart' ? '桥接已重启。' : '操作完成。'
  })

  const saveAndRestart = async () => {
    const ok = await save()
    if (ok) await action('restart')
  }

  const viewRules = async (chat) => {
    try {
      const value = await rpc('rules', {
        client_id: chat.client_id,
        chat_id: chat.chat_id,
        task_id: chat.task_id,
      })
      setRules({ ...value, tab })
      setError('')
    } catch (err) {
      setError(`读取规则失败：${errorText(err)}`)
    }
  }

  const loadPresets = async () => {
    try {
      setPresets(await rpc('presets', {}))
      setError('')
    } catch (err) {
      setError(`读取固定预设失败：${errorText(err)}`)
    }
  }

  const rotateSnapshotMarker = () => run('生成快照标记', async () => {
    const value = await callAction('rotate_snapshot_marker')
    setForm(current => ({ ...current, snapshotMarker: value.marker, snapshotEnabled: true }))
    return `已生成新标记 ${value.marker}；旧快照已失效，请把它更新到模板。`
  })

  const rotateAppendNonce = () => run('生成追加标记', async () => {
    const value = await callAction('rotate_append_nonce')
    setForm(current => ({ ...current, appendNonce: value.nonce }))
    return `已生成新的追加分隔标记 ${value.nonce}。`
  })

  const enableMobile = () => run('启用局域网访问', async () => {
    const value = await callAction('enable_mobile_access')
    const urls = (value.urls || []).join('  ')
    setNotice(value.token
      ? `地址：${urls}\n令牌：${value.token}（离开此页后隐藏，请立即保存）`
      : `已开启并重启。地址：${urls}，沿用现有令牌。`, true)
  })

  const disableMobile = () => run('关闭局域网访问', async () => {
    await callAction('disable_mobile_access')
    return '已关闭局域网访问并恢复仅本机监听。'
  })

  const rotateAuthToken = () => run('生成桥接令牌', async () => {
    const value = await callAction('rotate_auth_token')
    setNotice(`新令牌：${value.token}（离开此页后隐藏，请立即保存）`, true)
  })

  const startPairing = () => run('生成配对码', async () => {
    await callAction('pair_start')
    return '配对码已生成。'
  })

  const approvePairing = pairId => run('批准设备', async () => {
    await callAction('pair_approve', { pairId })
    return '已批准。客户端会自动领取设备令牌。'
  })

  const rejectPairing = pairId => run('拒绝设备', async () => {
    await callAction('pair_reject', { pairId })
    return '已拒绝该配对申请。'
  })

  const revokeDevice = deviceId => run('撤销设备', async () => {
    await callAction('device_revoke', { deviceId })
    return '设备已撤销，设备令牌立即失效。'
  })

  const showLogPath = async () => {
    try {
      const value = await callAction('open_log')
      setNotice(`日志路径：${value.path}`, true)
      setError('')
    } catch (err) {
      setError(`读取日志路径失败：${errorText(err)}`)
    }
  }

  const clearRules = async () => {
    if (!rules) return
    const ok = await action('clear_rules', {
      client_id: rules.client_id,
      chat_id: rules.chat_id,
      task_id: rules.task_id,
    })
    if (ok) setRules(null)
  }

  const saveRaw = () => run('保存原始配置', async () => {
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch {
      throw new Error('不是合法 JSON')
    }
    const result = await rpc('save_raw', { settings: parsed })
    setRawLoaded(false)
    return needsRestart(result.status) ? '' : '已保存原始配置。'
  }, true)

  const chats = status?.chats ?? []
  const dirty = savedFingerprint !== '' && JSON.stringify(form) !== savedFingerprint
  const restartPending = needsRestart(status)
  const addressChanged = status && (form.host.trim() !== status.service.host || Number(form.port) !== status.service.port)
  const agentPresetField = ({ value, onChange, label = 'Agent 预设' }) => {
    const info = agentPresetOptions
    const rows = Array.isArray(info?.presets) ? info.presets : []
    const selected = rows.find(row => row.id === value)
    if (info?.available === false) {
      return h(Field, { label, hint: '无法读取宿主预设列表，可直接填写预设 ID。' },
        h('input', { className: 'bbh-input', value, onChange: e => onChange(e.target.value) }))
    }
    const hint = value === ''
      ? ''
      : selected?.broken
        ? `当前预设不可用：${selected.broken}`
        : selected?.description || (info === null
            ? '正在读取可用预设…'
            : rows.length === 0
              ? '宿主没有返回可用预设。'
              : '')
    const options = [h('option', { key: 'empty', value: '' }, '跟随 DSH 默认')]
    if (value && !selected) {
      options.push(h('option', { key: 'current', value }, `${value}（当前）`))
    }
    for (const row of rows) {
      const suffix = row.broken ? '（不可用）' : row.id === info?.defaultId ? '（默认）' : ''
      options.push(h('option', {
        key: row.id,
        value: row.id,
        disabled: Boolean(row.broken) && row.id !== value,
        title: row.broken || row.description || undefined,
      }, `${row.name || row.id}${suffix}`))
    }
    return h(Field, { label, hint },
      h('select', { className: 'bbh-select', value, onChange: e => onChange(e.target.value) }, ...options))
  }

  const tabs = [
    ['general', '服务'],
    ['endpoints', '插件接入'],
    ['clients', '会话管理'],
    ['context', '上下文'],
    ['advanced', '高级'],
  ]

  return h('section', { className: 'bbh' },
    h('style', null, CSS),
    h('header', { className: 'bbh-head' },
      h('h2', { className: 'bbh-title' }, 'ST-bridge'),
    ),

    status === null
      ? h('div', { className: 'bbh-actions' },
          h('span', { className: 'bbh-note' }, error ? '读取失败，请重试。' : '读取中…'),
          h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void load() }, '重试'),
        )
      : h('div', { className: 'bbh-status' },
          h('span', { className: status.running ? 'bbh-dot' : 'bbh-dot off' }),
          h('strong', null, status.running ? '运行中' : '未运行'),
          h('span', { className: 'bbh-status-meta' }, status.active ? `${status.active.host}:${status.active.port}` : '未监听'),
          h('span', { className: 'bbh-status-meta' }, `v${status.version}`),
          h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void load(dirty) }, '刷新'),
        ),

    h('nav', { className: 'bbh-tabs', role: 'tablist' },
      tabs.map(([key, label]) => h('button', {
        key,
        type: 'button',
        role: 'tab',
        'aria-selected': tab === key,
        className: tab === key ? 'bbh-tab is-on' : 'bbh-tab',
        onClick: () => {
          setSessionPlugin('')
          setTab(key)
        },
      }, label)),
    ),

    error ? h('div', { className: 'bbh-actions bbh-error', role: 'alert' }, error,
      h('button', { type: 'button', className: 'bbh-btn secondary', onClick: () => setError('') }, '关闭提示')) : null,
    notice ? h('p', { className: 'bbh-notice', role: 'status' }, notice.text) : null,

    dirty || restartPending ? h('div', { className: 'bbh-savebar' },
      h('span', { className: 'bbh-savebar-state' }, dirty
        ? '有未保存的修改' : '设置已保存，重启后生效'),
      h('div', { className: 'bbh-actions' },
        dirty ? h('button', { type: 'button', className: 'bbh-btn', disabled: busy, onClick: () => void save() }, busy ? '保存中…' : '保存设置') : null,
        dirty && (addressChanged || restartPending)
          ? h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void saveAndRestart() }, '保存并重启') : null,
        !dirty && restartPending
          ? h('button', { type: 'button', className: 'bbh-btn', disabled: busy, onClick: () => void action('restart') }, '重启桥接') : null,
      ),
    ) : null,

    status === null ? null : tab === 'general' ? h('div', { className: 'bbh-card' },
      h('h3', { className: 'bbh-card-title' }, '服务与安全'),
      h(Field, { label: '桥接令牌', hint: form.clearAuthToken ? '保存设置后清除现有令牌。' : '手动填写后保存生效。生成或更换会立即生效，请更新客户端的 API Key。' },
        h('div', { className: 'bbh-actions' },
          h('input', {
            className: 'bbh-input',
            type: 'password',
            placeholder: status.service.authTokenSet ? '已设置，留空不修改' : '可选',
            value: form.authToken,
            onChange: e => setForm(current => ({ ...current, authToken: e.target.value, clearAuthToken: false })),
          }),
          h('button', {
            type: 'button',
            className: 'bbh-btn secondary',
            disabled: busy || (!status.service.authTokenSet && !form.authToken && !form.clearAuthToken),
            onClick: () => setForm(current => ({ ...current, authToken: '', clearAuthToken: true })),
          }, form.clearAuthToken ? '待清除' : '保存后清除'),
          h('button', {
            type: 'button',
            className: 'bbh-btn secondary',
            disabled: busy,
            onClick: () => void rotateAuthToken(),
          }, status.service.authTokenSet ? '更换令牌' : '生成令牌'),
        ),
      ),
      h('details', { className: 'bbh-fold', open: Boolean(status.pairing?.invite || status.pairing?.requests?.length) },
        h('summary', null, '设备配对'),
          h('p', { className: 'bbh-note' }, '在客户端输入配对码并提交，再回到这里批准。撤销设备后，设备令牌立即失效。'),
          h('div', { className: 'bbh-actions' },
            h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void startPairing() }, '生成配对码'),
          ),
          status.pairing?.invite
            ? h('p', { className: 'bbh-notice' }, `当前配对码：${status.pairing.invite.code}（${new Date(status.pairing.invite.expiresAt).toLocaleTimeString()} 过期）`)
            : null,
          status.pairing?.requests?.length
            ? status.pairing.requests.map(request => h('div', { className: 'bbh-actions', key: request.pairId },
              h('span', null, `${request.deviceName || '未命名设备'}  ${request.ip || ''}  ${new Date(request.createdAt).toLocaleTimeString()}`),
              request.status === 'approved_pending_delivery'
                ? h('span', { className: 'bbh-note' }, '已批准，等待客户端领取令牌')
                : h('div', { className: 'bbh-actions' },
                  h('button', { type: 'button', className: 'bbh-btn', disabled: busy, onClick: () => void approvePairing(request.pairId) }, '允许'),
                  h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void rejectPairing(request.pairId) }, '拒绝'),
                ),
            ))
            : null,
          status.pairing?.devices?.length
            ? status.pairing.devices.map(device => h('div', { className: 'bbh-actions', key: device.id },
              h('span', null, `${device.name}  ${device.ip || ''}  最近 ${device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleTimeString() : '未使用'}`),
              h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void revokeDevice(device.id) }, '撤销'),
            ))
            : h('p', { className: 'bbh-note' }, '还没有已配对设备。'),
      ),
      h('details', { className: 'bbh-fold', open: status.network?.mobileEnabled },
        h('summary', null, '局域网访问'),
        status.network?.mobileEnabled ? h('div', null,
          h('p', { className: 'bbh-note' }, `当前局域网地址：${(status.network.urls || []).join('  ') || '未检测到 IPv4 地址'}；令牌${status.network.tokenSet ? '已设置' : '未设置'}。`),
          h('div', { className: 'bbh-actions' },
            h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void disableMobile() }, '关闭局域网访问'),
          ),
        ) : h('div', { className: 'bbh-box' },
          h('p', { className: 'bbh-note' }, '开启局域网访问会重启桥接，并在缺少令牌时生成令牌。手机连接时，请在防火墙放行端口。'),
          h('div', { className: 'bbh-actions' },
            h('button', { type: 'button', className: 'bbh-btn', disabled: busy, onClick: () => void enableMobile() }, '启用局域网访问'),
          ),
        ),
        h(Check, { checked: form.allowRemote, onChange: value => setField('allowRemote', value), label: '允许绑定非本机地址', hint: '仅在设置了桥接令牌且网络隔离时使用。' }),
      ),
      h('details', { className: 'bbh-fold' },
        h('summary', null, '网络与请求限制'),
        h('div', { className: 'bbh-grid2' },
          h(Field, { label: '监听地址', hint: '默认仅本机可访问。' },
            h('input', { className: 'bbh-input', value: form.host, onChange: e => setField('host', e.target.value) })),
          h(Field, { label: '端口', hint: '修改后请重启桥接并更新客户端的 API 地址。' },
            h('input', { className: 'bbh-input', type: 'number', min: 1, max: 65535, value: form.port, onChange: e => setField('port', e.target.value) })),
        ),
        h('div', { className: 'bbh-grid2' },
          h(Field, { label: '请求超时（毫秒）' },
            h('input', { className: 'bbh-input', type: 'number', min: MIN_TIMEOUT_MS, value: form.requestTimeoutMs, onChange: e => setField('requestTimeoutMs', e.target.value) })),
          h(Field, { label: '外部工具回填超时（毫秒）', hint: '每次调用独立计时，留空沿用请求超时。' },
            h('input', { className: 'bbh-input', type: 'number', min: MIN_TIMEOUT_MS, max: MAX_TIMEOUT_MS, value: form.toolWaitTimeoutMs, onChange: e => setField('toolWaitTimeoutMs', e.target.value) })),
          h(Field, { label: '请求体上限（字节）' },
            h('input', { className: 'bbh-input', type: 'number', min: 1024, value: form.maxBodyBytes, onChange: e => setField('maxBodyBytes', e.target.value) })),
        ),
        h(Field, { label: 'CORS 额外 Origin', hint: '每行一个，或逗号分隔。默认允许本机页面与浏览器扩展。' },
          h('textarea', { className: 'bbh-textarea', rows: 3, value: form.corsText, onChange: e => setField('corsText', e.target.value) })),
        h(Field, { label: '允许的 client_id', hint: '每行一个，留空允许所有插件；写入后其它 client_id 会返回 403。' },
          h('textarea', { className: 'bbh-textarea', rows: 3, value: form.allowedClientsText, onChange: e => setField('allowedClientsText', e.target.value) })),
      ),
    ) : null,

    status === null ? null : tab === 'endpoints' ? renderEndpoints({
      Field, Check, status, form, endpointBase, setEndpointBase, setField,
      modelCatalog, workspaceOptions, agentPresetField, setNotice, setError,
      showSessions: id => { setSessionPlugin(id); setTab('clients') },
    }) : null,

    status && tab === 'clients' && h(Sessions, { initialPlugin: sessionPlugin, chats, busy, action, viewRules, rpc, dirty }),
    status && tab === 'context' && h(Context, {
      form, setField, busy, rotateSnapshotMarker, presets, loadPresets, action, viewRules,
    }),

    rules?.tab === tab ? h('div', { className: 'bbh-card', ref: rulesRef },
      h('h3', { className: 'bbh-card-title' }, '固定规则'),
      h('p', { className: 'bbh-item-sub' }, `${rules.client_label} / ${rules.chat_id}${rules.task_id !== 'default' ? ` / ${rules.task_id}` : ''}`),
      rules.fixed_rules.length === 0
        ? h('p', { className: 'bbh-note' }, '当前绑定没有固定规则。')
        : h('pre', { className: 'bbh-pre' }, rules.fixed_rules.map(rule => `[${rule.type}] (${rule.role})\n${rule.text}`).join('\n\n')),
      h('div', { className: 'bbh-actions' },
        h('button', {
          type: 'button',
          className: 'bbh-btn danger',
          disabled: busy || rules.fixed_rules.length === 0,
          onClick: () => {
            if (!window.confirm('清除当前绑定的固定规则？下次生成前需要重新同步。')) return
            void clearRules()
          },
        }, '清除规则'),
        h('button', { type: 'button', className: 'bbh-btn secondary', onClick: () => setRules(null) }, '关闭'),
      ),
    ) : null,

    status === null ? null : tab === 'advanced' ? h('div', { className: 'bbh-box' },
      h('h3', { className: 'bbh-card-title' }, '高级'),
      h('details', { className: 'bbh-fold' },
        h('summary', null, '会话恢复与重试'),
        h(Check, { checked: form.sessionOnStale, onChange: value => setField('sessionOnStale', value), label: '失效 session_id 自动新建会话', hint: '仅在该作用域已无绑定时生效；避免重置后插件仍发旧 ID 导致 410。' }),
        h(Check, { checked: form.sessionOnArchived, onChange: value => setField('sessionOnArchived', value), label: '绑定会话归档后自动新建' }),
        h(Check, { checked: form.contextOverflow, onChange: value => setField('contextOverflow', value), label: '上下文超限重建会话', hint: '收到 413 context_length_exceeded 时清空绑定并新建；仍有单轮正文超限的可能。' }),
        h(Field, { label: '瞬时错误重试次数', hint: '429/5xx/超时，且本轮尚未产生 user 消息时重试；0 关闭。' },
          h('input', { className: 'bbh-input', type: 'number', min: 0, max: 2, value: form.transientRetry, onChange: e => setField('transientRetry', e.target.value) })),
      ),
      h('details', { className: 'bbh-fold' },
        h('summary', null, '追加消息格式'),
        h('div', { className: 'bbh-grid2' },
          h(Field, { label: '追加包装格式' },
            h('select', { className: 'bbh-select', value: form.appendFormat, onChange: e => setField('appendFormat', e.target.value) },
              h('option', { value: 'nonce' }, '短分隔符'),
              h('option', { value: 'tagged' }, '消息标签'))),
          form.appendFormat === 'nonce' && h(Field, { label: '追加分隔 nonce', hint: '8-32 位十六进制，只用于追加包装。' },
            h('div', { className: 'bbh-actions' },
              h('input', { className: 'bbh-input', value: form.appendNonce, onChange: e => setField('appendNonce', e.target.value) }),
              h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void rotateAppendNonce() }, '生成'),
            )),
        ),
      ),
      h('details', { className: 'bbh-fold' },
        h('summary', null, '旧插件兼容'),
          h(Check, { checked: form.plainCompatEnabled, onChange: value => setField('plainCompatEnabled', value), label: '启用普通请求兼容模式' }),
        form.plainCompatEnabled && h(React.Fragment, null,
          h('p', { className: 'bbh-note' }, '通用地址缺少 dsh_session 时使用以下设置。请求自带的聊天 ID 优先。'),
          h('div', { className: 'bbh-grid2' },
            h(Field, { label: 'client_id' },
              h('input', { className: 'bbh-input', value: form.plainCompatClientId, onChange: e => setField('plainCompatClientId', e.target.value) })),
            h(Field, { label: 'task_id' },
              h('input', { className: 'bbh-input', value: form.plainCompatTaskId, onChange: e => setField('plainCompatTaskId', e.target.value) })),
          ),
          h(Field, { label: 'chat_id', hint: '请求缺少聊天 ID 时使用。' },
            h('input', { className: 'bbh-input', value: form.plainCompatChatId, onChange: e => setField('plainCompatChatId', e.target.value) })),
          h('div', { className: 'bbh-grid2' },
            h(Field, { label: '固定规则条数', hint: '0=不固定；1=第一条 system 作为固定规则。' },
              h('input', { className: 'bbh-input', type: 'number', min: 0, max: 4, value: form.plainCompatFixedCount, onChange: e => setField('plainCompatFixedCount', e.target.value) })),
            h(Field, { label: '固定规则类型', hint: '与条数逐条对应，用逗号分隔：prefix,spec,contract,check' },
              h('input', { className: 'bbh-input', value: form.plainCompatFixedTypes, onChange: e => setField('plainCompatFixedTypes', e.target.value) })),
          ),
        ),
        h(Check, { checked: form.allowLegacyPlain, onChange: value => setField('allowLegacyPlain', value), label: '允许不带 dsh_session 的旧式普通补全', hint: '默认关闭，避免健康检查创建正式会话。' }),
      ),
      h('details', { className: 'bbh-fold', open: true },
        h('summary', null, '运行诊断'),
        h('div', { className: 'bbh-card' },
          h('div', { className: 'bbh-kv' },
            h('span', null, '版本'), h('span', null, status.version),
            h('span', null, '运行状态'), h('span', null, status.running ? '运行中' : '未运行'),
            h('span', null, '监听'), h('span', null, status.active ? `${status.active.host}:${status.active.port}` : '未监听'),
            h('span', null, '作用域 / 会话'), h('span', null, `${status.counts.scopes} / ${status.counts.sessions}`),
            h('span', null, '设置文件'), h('span', null, status.settings_file),
            h('span', null, '日志'), h('span', null, status.log_file),
          ),
          h('div', { className: 'bbh-actions' },
            h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void showLogPath() }, '显示日志路径'),
          ),
          h('details', { className: 'bbh-fold' },
            h('summary', null, '能力'),
            h('pre', { className: 'bbh-pre' }, JSON.stringify(status.capabilities, null, 2)),
          ),
          h('details', { className: 'bbh-fold' },
            h('summary', null, '最近日志'),
            h('pre', { className: 'bbh-pre' }, status.log_tail?.trim() || '（暂无日志）'),
          ),
        ),
      ),
      h('details', { className: 'bbh-fold' },
        h('summary', null, '危险操作'),
        h('div', { className: 'bbh-card bbh-danger-card' },
          h('p', { className: 'bbh-note' }, '这些操作只影响桥接服务与绑定，不删除 DSH 会话历史。'),
          h('div', { className: 'bbh-actions' },
            h('button', {
              type: 'button',
              className: 'bbh-btn secondary',
              disabled: busy || !status.running,
              onClick: () => {
                if (!window.confirm('停止桥接会中断正在进行的请求，但不会删除 DSH 会话。继续？')) return
                void action('stop')
              },
            }, '停止桥接'),
            h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy || status.running, onClick: () => void action('start') }, '启动桥接'),
            restartPending ? null : h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void action('restart') }, '重启桥接'),
          ),
          h('div', { className: 'bbh-box' },
            h('h4', { className: 'bbh-card-title' }, '清空全部绑定'),
            h('p', { className: 'bbh-note' }, '移除所有 client/chat/task 的映射。下次请求会重新创建会话。输入 RESET 确认。'),
            h('div', { className: 'bbh-actions' },
              h('input', { className: 'bbh-input', style: { maxWidth: '220px' }, placeholder: 'RESET', value: dangerText, onChange: e => setDangerText(e.target.value) }),
              h('button', {
                type: 'button',
                className: 'bbh-btn danger',
                disabled: busy || dangerText !== 'RESET',
                onClick: () => {
                  void action('clear_bindings', { confirm: dangerText }).then(ok => { if (ok) setDangerText('') })
                },
              }, '清空全部绑定'),
            ),
          ),
        ),
      ),
      h('details', { className: 'bbh-fold' },
        h('summary', null, '原始设置 JSON'),
        h('div', { className: 'bbh-card' },
          h('p', { className: 'bbh-note' }, '对应 ~/.dsh/st-bridge/settings.json。authToken 留空表示保持现有值；host/port 修改后需要重启桥接；stateDir 只能在 cordis.patch.yml 中修改。'),
          h('textarea', { className: 'bbh-textarea', style: { minHeight: '300px' }, value: rawText, onChange: e => setRawText(e.target.value), spellCheck: false }),
          h('div', { className: 'bbh-actions' },
            h('button', { type: 'button', className: 'bbh-btn', disabled: busy, onClick: () => void saveRaw() }, busy ? '保存中…' : '保存原始配置'),
            h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => { setRawLoaded(false) } }, '重新读取'),
          ),
        ),
      ),
    ) : null,
  )
}

module.exports = { Panel }
