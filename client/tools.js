const { TOOL_POLICIES } = require('./defaults.js')
const React = require('react')
const h = React.createElement
const stateLabels = {
  waiting: '等待回填', received: '已接收结果', timed_out: '回填超时',
  interrupted: '等待中断', completed: '已完成', reconciled: '已人工核对',
  failed: '失败', ok: '成功', unknown: '未见结果',
}

function ToolDetails({ chat, rpc, busy, action, dirty }) {
  const [info, setInfo] = React.useState(null)
  const [error, setError] = React.useState('')
  const [loading, setLoading] = React.useState(false)
  const { client_id, chat_id, task_id, session_id } = chat
  const scope = { client_id, chat_id, task_id, session_id }
  async function refresh() {
    setLoading(true)
    setError('')
    try { setInfo(await rpc('tool_details', scope)) }
    catch (err) { setInfo(null); setError(err.message) }
    finally { setLoading(false) }
  }
  async function recover() {
    if (!window.confirm(`已核对 ${info.name} 的实际执行结果？这会终止该次等待，旧请求不能重放。不会撤销外部操作。`)) return
    if (await action('recover_tool', { ...scope, confirm: 'RECONCILED', call_id: info.callId, created_at: info.since })) await refresh()
  }
  const hint = info?.names?.includes('run_code') ? 'PTC 入口可见，内部函数按 DSH 权限分派。' : ''
  return h('details', { className: 'bbh-fold', onToggle: e => { if (e.currentTarget.open) void refresh() } },
    h('summary', null, '工具详情'),
    error && h('p', { className: 'bbh-error' }, error),
    h('button', { type: 'button', className: 'bbh-btn secondary', disabled: loading, onClick: refresh }, loading ? '读取中…' : '刷新工具'),
    info && h('div', { className: 'bbh-box' },
      info.state && h('div', null, ['外部调用', info.name, stateLabels[info.state], info.since && new Date(info.since).toLocaleString()].filter(Boolean).join(' · ')),
      info.state === 'waiting' && info.deadline && h('div', null, '截止 ', new Date(info.deadline).toLocaleString()),
      info.recoverable && h('div', null,
        h('p', null, info.resultReceived ? '已收到回填，请核对后续生成状态。' : '未确认回填，请先核对插件是否已执行。'),
        h('p', null, '调用 ID ', info.callId),
        h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy || dirty || loading, onClick: recover },
          dirty ? '请先保存设置' : '确认并结束等待')),
      h('div', null, '策略 · ', TOOL_POLICIES[info.policy], info.external ? ' · 外部工具已注册' : ''),
      h('div', null, '当前 Agent · ', info.names ? info.names.join('、') || '无可见工具' :
        info.registryError ? '注册表读取失败' : '未取得实时清单'),
      hint && h('div', { className: 'bbh-note' }, hint),
      h('div', null, info.count == null ? '调用记录不可用' : `已记录 ${info.count} 次调用，最多显示最近 20 次`),
      ...info.recent.map((call, i) => h('div', { className: 'bbh-item-sub', key: i },
        [call.name, stateLabels[call.status], call.ms != null && `${call.ms} ms`].filter(Boolean).join(' · '))),
    ))
}
module.exports = { ToolDetails, stateLabels }
