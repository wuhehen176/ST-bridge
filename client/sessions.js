const React = require('react')
const h = React.createElement
const { ToolDetails, stateLabels } = require('./tools.js')
const PAGE_SIZE = 20

function Sessions({ initialPlugin, chats, busy, action, viewRules, rpc, dirty }) {
  const [filter, setFilter] = React.useState('')
  const [plugin, setPlugin] = React.useState(initialPlugin || '')
  const [pendingOnly, setPendingOnly] = React.useState(false)
  const [page, setPage] = React.useState(0)
  const plugins = [...new Map(chats.map(chat => [chat.client_id, chat.client_label]))]
  const needle = filter.trim().toLowerCase()
  const filtered = chats.filter(chat => {
    if (pendingOnly && !['timed_out', 'interrupted', 'waiting', 'received'].includes(chat.tool_state)) return false
    if (plugin && plugin !== chat.client_id) return false
    if (!needle) return true
    return [chat.client_label, chat.client_id, chat.chat_id, chat.task_id, chat.title, chat.session_id, chat.model, chat.agent_preset, chat.cwd]
      .some(value => String(value ?? '').toLowerCase().includes(needle))
  })
  filtered.sort((a, b) => Number(!!b.changes?.length) - Number(!!a.changes?.length))
  const pages = Math.ceil(filtered.length / PAGE_SIZE)
  const current = Math.min(page, Math.max(0, pages - 1))

  return h('div', { className: 'bbh-card' },
    h('h3', { className: 'bbh-card-title' }, `会话管理（${filtered.length}）`),
    h('div', { className: 'bbh-grid2' },
      h('select', { className: 'bbh-select', 'aria-label': '筛选插件', value: plugin,
        onChange: e => { setPlugin(e.target.value); setPage(0) } },
        h('option', { value: '' }, '全部插件'),
        ...plugins.map(([id, label]) => h('option', { key: id, value: id }, label || id))),
      h('input', { className: 'bbh-input', 'aria-label': '筛选会话绑定', placeholder: '搜索聊天、任务或标题', value: filter,
        onChange: e => { setFilter(e.target.value); setPage(0) } }),
    ),
    h('label', { className: 'bbh-check' },
      h('input', { type: 'checkbox', checked: pendingOnly, onChange: e => { setPendingOnly(e.target.checked); setPage(0) } }),
      '只看未完成的外部调用'),
    pages > 1 && h('div', { className: 'bbh-actions' },
      h('button', { className: 'bbh-btn secondary', disabled: !current, onClick: () => setPage(current - 1) }, '上一页'),
      h('span', null, `${current + 1} / ${pages}`),
      h('button', { className: 'bbh-btn secondary', disabled: current + 1 >= pages, onClick: () => setPage(current + 1) }, '下一页'),
    ),
    filtered.length === 0
      ? h('p', { className: 'bbh-note' }, chats.length === 0 ? '还没有会话绑定。通过插件发起生成后可在这里查看。' : '没有匹配的绑定。')
      : h('div', { className: 'bbh-list' },
          filtered.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE).map(chat => h('div', { key: `${chat.client_id}\u0000${chat.chat_id}\u0000${chat.task_id}`, className: 'bbh-item' },
            h('div', { className: 'bbh-item-main' },
              h('div', { className: 'bbh-item-title' }, chat.title || '未命名聊天'),
              h('div', { className: 'bbh-item-sub' },
                [chat.client_label, chat.model, chat.agent_preset === 'ptc' ? 'PTC' : chat.agent_preset, !chat.session_id && '未绑定',
                  chat.task_id === 'shared' && '共享会话', stateLabels[chat.tool_state]].filter(Boolean).join(' · ')),
              !!chat.changes?.length && h('div', { className: 'bbh-error' },
                '新配置：', chat.changes.join('，'), ' ',
                h('button', { className: 'bbh-btn secondary', disabled: busy || dirty,
                  onClick: () => {
                    const impact = chat.task_id === 'shared' ? '该插件的所有共享聊天' : chat.chat_id
                    if (window.confirm(`重建 ${chat.client_label} / ${impact} 的绑定？下次请求使用新配置，旧 DSH 历史保留。`)) {
                      void action('reset_binding', { client_id: chat.client_id, chat_id: chat.chat_id, task_id: chat.task_id, session_id: chat.session_id, rebuild: true })
                    }
                  },
                }, '应用新配置')),
              chat.session_id && h(ToolDetails, { key: chat.session_id, chat, rpc, busy, action, dirty }),
              h('details', { className: 'bbh-fold' },
                h('summary', null, '更多操作'),
                h('div', { className: 'bbh-item-meta' },
                  ...['聊天 ID · ' + chat.chat_id, chat.session_id && '会话 ID · ' + chat.session_id,
                    chat.task_id && '任务 · ' + chat.task_id, chat.cwd && '工作区 · ' + chat.cwd,
                    chat.updated_at && '更新于 ' + new Date(chat.updated_at).toLocaleString(),
                    chat.has_snapshot && '有快照', chat.fixed_rule_types.length && '固定规则 · ' + chat.fixed_rule_types.join('、')]
                    .filter(Boolean).map(text => h('div', { key: text }, text))),
                h('div', { className: 'bbh-actions' },
                  h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void viewRules(chat) }, '查看固定规则'),
                  h('button', {
                    type: 'button',
                    className: 'bbh-btn secondary',
                    disabled: busy,
                    onClick: () => {
                      const shared = chat.task_id === 'shared' || String(chat.chat_id).startsWith('shared:')
                      const message = shared
                        ? `该插件跨聊天共享会话。解除 ${chat.client_label} 的共享绑定将影响所有聊天，DSH 历史保留。继续？`
                        : `解除 ${chat.client_label} / ${chat.chat_id} 的桥接绑定？DSH 历史会保留。`
                      if (!window.confirm(message)) return
                      void action('reset_binding', { client_id: chat.client_id, chat_id: chat.chat_id, task_id: chat.task_id, session_id: chat.session_id })
                    },
                  }, '解除会话绑定')),
              ),
            ),
          )),
        ),
  )
}

module.exports = { Sessions }
