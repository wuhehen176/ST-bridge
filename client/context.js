const React = require('react')
const h = React.createElement
const { Check, Field } = require('./helpers.js')

function Context({ form, setField, busy, rotateSnapshotMarker, presets, loadPresets, action, viewRules }) {
  return h('div', { className: 'bbh-card' },
    h('h3', { className: 'bbh-card-title' }, '消息去重'),
    h(Check, { checked: form.snapshotEnabled, onChange: value => setField('snapshotEnabled', value), label: '启用快照差分' }),
    form.snapshotEnabled && h(React.Fragment, null,
      h(Check, { checked: form.snapshotMatchContent, onChange: value => setField('snapshotMatchContent', value), label: '按内容去重（跨消息匹配同一发言人）' }),
      h('p', { className: 'bbh-note' }, '默认只裁剪首尾。按内容匹配会忽略段落移位，保留最后一个用户段落。'),
      h('details', { className: 'bbh-fold' },
        h('summary', null, '分块与适用范围'),
        h(Field, { label: '切块模式' },
          h('select', { className: 'bbh-select', value: form.snapshotMode, onChange: e => setField('snapshotMode', e.target.value) },
            h('option', { value: 'auto' }, '自动分段'),
            h('option', { value: 'marker' }, '手动标记'))),
        form.snapshotMode === 'auto' ?
        h(Field, { label: '单块上限（字符）', hint: '超长段落先按行拆分，单行超长再按上限拆分。' },
          h('input', { className: 'bbh-input', type: 'number', min: 64, max: 20000, value: form.snapshotMaxBlockChars, onChange: e => setField('snapshotMaxBlockChars', e.target.value) }))
        : h(React.Fragment, null,
          h('div', { className: 'bbh-actions' },
            h('input', { className: 'bbh-input', readOnly: true, value: form.snapshotMarker || '（尚未生成）' }),
            h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void rotateSnapshotMarker() }, '生成标记'),
            h('button', {
              type: 'button',
              className: 'bbh-btn secondary',
              disabled: busy || !form.snapshotMarker,
              onClick: () => { if (form.snapshotMarker) void navigator.clipboard?.writeText(`<<<STB-${form.snapshotMarker}:B>>> ... <<<STB-${form.snapshotMarker}:E>>>`) },
            }, '复制标记'),
          ),
          h('p', { className: 'bbh-note' }, '模板写法：每段用 B/E 包起来。标记只在传输层存在，进模型前剥掉。块首写 <<<STB-KEEP>>> 可固定该块；配对的 <<<STB-/KEEP>>> 可把中间所有块一起固定。'),
        ),
        h(Field, { label: '适用的 client_id', hint: '逗号分隔；留空表示所有客户端。' },
          h('input', { className: 'bbh-input', value: form.snapshotClientsText, onChange: e => setField('snapshotClientsText', e.target.value) })),
      ),
    ),
    h('h3', { className: 'bbh-card-title' }, '内容清理'),
    h(Check, { checked: form.inputCleanupEnabled, onChange: value => setField('inputCleanupEnabled', value), label: '桥接侧清理完整标签块', hint: '兜底处理绕过浏览器适配的请求；只删完整成对标签，孤立/跨消息保留并记录。' }),
    form.inputCleanupEnabled && h(Field, { label: '清理标签', hint: `用逗号分隔，支持中文标签。默认 ${form.defaultInputCleanupTags.join(', ') || '由服务端提供'}。` },
      h('input', { className: 'bbh-input', value: form.inputCleanupTags, onChange: e => setField('inputCleanupTags', e.target.value) })),
    h('details', { className: 'bbh-fold', open: form.systemSnapshotMode !== 'native' },
      h('summary', null, '系统段更新方式'),
      h('p', { className: 'bbh-note' }, 'native 由 DSH 维护系统段，只在发现旧版遗留空节点时补写；filled 每轮写入完整系统段。'),
      h(Field, { label: '模式', hint: '默认 native。若新激活的世界书仍不更新，测试 filled。' },
        h('select', { className: 'bbh-input', value: form.systemSnapshotMode, onChange: e => setField('systemSnapshotMode', e.target.value) },
          (form.systemSnapshotModes.length ? form.systemSnapshotModes : [form.systemSnapshotMode]).filter(mode => mode && (mode !== 'empty' || form.systemSnapshotMode === mode)).map(mode =>
            h('option', { value: mode }, mode === 'native' ? 'native（默认，交给 DSH）' : mode === 'filled' ? 'filled（桥接写入完整系统段）' : mode === 'empty' ? 'empty（仅诊断，会清空系统段）' : mode)),
        )),
    ),
    h('details', { className: 'bbh-fold', onToggle: e => {
      if (e.currentTarget.open && presets === null) void loadPresets()
    } },
      h('summary', null, '固定预设'),
      h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void loadPresets() }, '刷新'),
      h('p', { className: 'bbh-note' }, '只对完整且唯一匹配的预设内容去重。其余内容原样保留。配置保存哈希和标记。'),
      presets === null
      ? h('p', { className: 'bbh-note' }, '尚未读取。')
      : [
          h('p', { className: 'bbh-note' }, `已配置 ${presets.presets.length} 条，已安装 ${presets.installs.length} 个作用域。`),
          ...presets.presets.map(item => h('div', { className: 'bbh-item', key: item.id },
            h('div', null,
              h('strong', null, item.label),
              h('div', { className: 'bbh-note' }, `${item.client_id} / ${item.task_id} · ${item.mode} · ${item.hash.slice(0, 12)}`),
            ),
          )),
          ...presets.installs.map(chat => h('div', { className: 'bbh-item', key: `${chat.client_id}:${chat.chat_id}:${chat.task_id}` },
            h('div', null,
              h('strong', null, `${chat.client_label} / ${chat.chat_id}${chat.task_id !== 'default' ? ` / ${chat.task_id}` : ''}`),
              h('div', { className: 'bbh-note' }, `${chat.last_status ?? '未知'}${chat.last_reason ? ` · ${chat.last_reason}` : ''} · 省 ${chat.deduped_chars ?? 0} / 原 ${chat.original_chars ?? 0} 字符`),
            ),
            h('div', { className: 'bbh-item-actions' },
              h('button', { type: 'button', className: 'bbh-btn secondary', disabled: busy, onClick: () => void viewRules(chat) }, '查看规则'),
              h('button', {
                type: 'button',
                className: 'bbh-btn secondary',
                disabled: busy,
                onClick: () => {
                  if (!window.confirm(`清除 ${chat.client_label} / ${chat.chat_id} 的固定预设安装状态？下次生成会重新安装。`)) return
                  void action('reset_preset', { client_id: chat.client_id, chat_id: chat.chat_id, task_id: chat.task_id })
                },
              }, '重置安装状态'),
            ),
          )),
        ],
    ),
  )
}

module.exports = { Context }
