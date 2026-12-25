const { TOOL_POLICIES } = require('./defaults.js')
const React = require('react')
const h = React.createElement

function EndpointRow({ header, actions, added, children }) {
  const [open, toggle] = React.useState(added)
  return h('div', { className: 'bbh-box' },
    h('div', { className: 'bbh-endpoint' }, header,
      h('div', { className: 'bbh-actions' }, actions,
        h('button', { type: 'button', className: 'bbh-btn secondary', 'aria-expanded': open,
          onClick: () => toggle(!open) }, open ? '收起' : '编辑'))),
    open && h('div', { className: 'bbh-box' }, children))
}

function renderEndpoints(c) {
  const {
    Field, Check, status, form, endpointBase, setEndpointBase, setField,
    modelCatalog, workspaceOptions, agentPresetField, setNotice, setError,
  } = c
  return h('div', { className: 'bbh' },
    h(Field, { label: '地址类型', hint: '手机请选局域网地址，127.0.0.1 仅供本机使用。' },
      h('select', { className: 'bbh-select', value: endpointBase || status.network?.urls?.[0] || `http://127.0.0.1:${status.service.port}/v1`, onChange: e => setEndpointBase(e.target.value) },
        [...new Set([...(status.network?.urls ?? []), `http://127.0.0.1:${status.service.port}/v1`])].map(value => h('option', { key: value, value }, value)))),
    ...form.clientEndpoints.map((entry, index) => {
      const update = patch => setField('clientEndpoints', form.clientEndpoints.map((item, i) => i === index ? { ...item, ...patch } : item))
      const origin = (endpointBase || status.network?.urls?.[0] || `http://127.0.0.1:${status.service.port}/v1`).replace(/\/v1\/?$/, '')
      const address = `${origin}/clients/${entry.id}/v1`
      const modelValue = entry.provider && entry.model ? JSON.stringify({ provider: entry.provider, model: entry.model }) : ''
      const knownModel = (modelCatalog?.providers ?? []).some(provider =>
        provider.id === entry.provider && provider.models?.some(model => model.id === entry.model))
      const modelOptions = [
        h('option', { key: 'empty', value: '' }, '跟随 DSH 默认'),
        ...(modelValue && !knownModel
          ? [h('option', { key: 'current', value: modelValue }, `${entry.provider} / ${entry.model}（当前）`)]
          : []),
        ...(modelCatalog?.providers ?? []).map(provider => h('optgroup', {
          key: provider.id,
          label: provider.name || provider.id,
        }, ...(provider.models ?? []).map(model => h('option', {
          key: `${provider.id}/${model.id}`,
          value: JSON.stringify({ provider: provider.id, model: model.id }),
          title: model.description || undefined,
        }, model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id)))),
      ]
      const modelHint = modelCatalog === null
        ? '正在读取 DSH 模型列表…'
        : modelCatalog.available === false
          ? `无法读取 DSH 模型列表：${modelCatalog.error || '未知错误'}`
          : modelCatalog.default
            ? `当前默认模型为 ${modelCatalog.default.provider} / ${modelCatalog.default.model}。`
            : ''
      const knownWorkspace = (workspaceOptions?.workspaces ?? []).some(workspace => workspace.path === entry.cwd)
      const workspaceHint = workspaceOptions === null
        ? '正在读取 DSH 工作区…'
        : workspaceOptions.available === false
          ? `无法读取 DSH 工作区：${workspaceOptions.error || '未知错误'}`
          : ''
      const original = status.service.clientEndpoints?.[index]
      const failure = status.failures?.[entry.id]
      const header = h('div', null,
        h('strong', null, entry.label || entry.id || '新接入'),
        h('div', { className: 'bbh-item-sub' },
          [!entry.enabled && '已停用', entry.model || '默认模型', entry.agentPreset === 'ptc' ? 'PTC' : entry.agentPreset || '默认预设',
            entry.toolPolicy && entry.toolPolicy !== 'auto' && TOOL_POLICIES[entry.toolPolicy],
            entry.persistentSession && '共享会话', entry.fixedChatId && '固定聊天'].filter(Boolean).join(' · ')),
        failure && h('div', { className: 'bbh-error' },
          new Date(failure.at).toLocaleString(), ' · ', failure.status, ' ', failure.hint))
      const actions = h(React.Fragment, null,
        h('button', { type: 'button', className: 'bbh-btn secondary', disabled: !entry.id, onClick: async () => {
          try {
            await navigator.clipboard.writeText(address)
            setNotice(original?.id === entry.id ? '地址已复制' : '地址已复制，请先保存接入。')
          } catch { setError('请展开「编辑」手动复制地址。') }
        } }, '复制地址'),
        status.chats?.some(chat => chat.client_id === entry.id) &&
          h('button', { type: 'button', className: 'bbh-btn secondary', onClick: () => c.showSessions(entry.id) }, '会话'))
      return h(EndpointRow, { key: index, added: !original, header, actions },
        h(Field, { label: '插件 API 地址' }, h('input', { className: 'bbh-input', value: address, readOnly: true, onFocus: e => e.target.select() })),
        h(Field, { label: '工具策略', hint: entry.toolPolicy === 'native' ? '拒绝包含插件工具的请求。' : entry.toolPolicy === 'external' ? '请求必须声明插件工具。' : '' },
          h('select', { className: 'bbh-select', value: entry.toolPolicy ?? 'auto', onChange: e => update({ toolPolicy: e.target.value }) },
            ...Object.entries(TOOL_POLICIES).map(([value, label]) => h('option', { key: value, value }, label)))),
        entry.agentPreset === 'ptc' && entry.toolPolicy !== 'native' &&
          h('p', { className: 'bbh-note' }, 'PTC 可能只暴露 run_code。插件需要调用指定函数时，请选用标准预设。'),
        h(Check, { label: '启用此接入', checked: entry.enabled, onChange: enabled => update({ enabled }) }),
        h('div', { className: 'bbh-grid2' },
          h(Field, { label: '显示名称' }, h('input', { className: 'bbh-input', value: entry.label, onChange: e => update({ label: e.target.value }) })),
          h(Field, { label: '插件 ID', hint: original && original.id !== entry.id ? '修改 ID 将使用新会话，旧历史保留。' : '小写字母、数字、下划线或短横线。' }, h('input', { className: 'bbh-input', value: entry.id, onChange: e => update({ id: e.target.value }) }))),
        h('div', { className: 'bbh-grid2' },
          h(Field, { label: 'Skill', hint: original && (original.skillId || '') !== (entry.skillId || '') ? '已有会话需重建绑定才能切换。' : '' },
            h('input', { className: 'bbh-input', value: entry.skillId ?? '', onChange: e => update({ skillId: e.target.value.trim() }) })),
          h(Field, { label: '模型', hint: modelHint },
            h('select', {
              className: 'bbh-select',
              value: modelValue,
              onChange: e => {
                if (!e.target.value) return update({ provider: '', model: '' })
                try {
                  const selected = JSON.parse(e.target.value)
                  update({ provider: selected.provider, model: selected.model })
                } catch {
                  update({ provider: '', model: '' })
                }
              },
            }, ...modelOptions)),
        ),
        h('div', { className: 'bbh-grid2' },
          agentPresetField({
            value: entry.agentPreset ?? '',
            onChange: agentPreset => update({ agentPreset }),
          }),
          h(Field, { label: '工作区', hint: workspaceHint },
            h('select', {
              className: 'bbh-select',
              value: entry.cwd ?? '',
              onChange: e => update({ cwd: e.target.value }),
            },
            h('option', { value: '' }, '跟随 DSH 默认'),
            ...(entry.cwd && !knownWorkspace ? [h('option', { key: 'current', value: entry.cwd }, `${entry.cwd}（当前）`)] : []),
            ...(workspaceOptions?.workspaces ?? []).map(workspace => h('option', { key: workspace.path, value: workspace.path }, workspace.name || workspace.path)))),
        ),
        h('details', { className: 'bbh-fold' },
          h('summary', null, '高级设置'),
          h(Field, { label: '固定 chat_id（可选）', hint: '填写后覆盖请求中的聊天 ID。' },
            h('input', { className: 'bbh-input', value: entry.fixedChatId ?? '', onChange: e => update({ fixedChatId: e.target.value }) })),
          h(Field, { label: 'max_tokens', hint: '单次请求的参数优先。' },
            h('input', { className: 'bbh-input', type: 'number', min: 1, value: entry.maxTokens ?? '', onChange: e => update({ maxTokens: e.target.value }) })),
          h(Check, {
            label: '跨聊天共享会话',
            checked: entry.persistentSession === true,
            onChange: persistentSession => update({ persistentSession }),
          }),
          h('p', { className: 'bbh-note' }, '默认按聊天续用。开启后共用窗口，快照分开，规则以最近同步为准。切换清除绑定，保留历史。'),
          h('button', { type: 'button', className: 'bbh-btn danger', onClick: () => setField('clientEndpoints', form.clientEndpoints.filter((_, i) => i !== index)) }, '删除接入'),
        ),
      )
    }),
    h('div', { className: 'bbh-actions' },
      h('button', { type: 'button', className: 'bbh-btn secondary', onClick: () => setField('clientEndpoints', [...form.clientEndpoints, { id: '', label: '', taskId: 'default', fixedChatId: '', skillId: '', enabled: true, persistentSession: false }]) }, '新增插件接入')),
    h('p', { className: 'bbh-note' }, '停用或删除仅影响新请求，保留历史和运行中的任务。'),
  )
}

module.exports = { renderEndpoints }
