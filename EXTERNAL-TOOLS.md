# 外部工具接入（桥接 0.20.1／酒馆扩展 0.4.4 起）

数据库把 OpenAI function tools 的定义发给桥接；桥接在当前真实 DSH Agent
作用域注册这些工具。DSH 原生工具执行器等待客户端结果，客户端回填后，原来的
Agent 回合继续。桥接不执行数据库操作，也不从最终正文猜测工具调用。

## 支持范围

- `stream:false`；`tool_choice` 省略或为 `auto`；`parallel_tool_calls` 省略或为 `false`。
- 每次请求的 `tools` 数组最多包含 128 个函数，名称唯一，采用 object 根 JSON Schema，`strict:true` 暂不支持。
  参数仍由 DSH 原生执行器校验；不支持的 schema 关键字可能被 DSH 明确拒绝。
- 每次向客户端返回一个工具调用。原生模型同一步给出多个调用时，DSH 依次执行和回填。
- 客户端负责实际执行、审批和按 `tool_call_id` 去重；桥接的重试缓存不等于数据库写入事务。
- 不加载继承的终端、文件系统或其他 DSH 工具；只有本次客户端定义的函数可见、可执行。
- 暂不支持旧 `functions/function_call`、强制指定函数、`required/none`、严格 JSON
  约束采样或外部工具流式响应。普通文本能力不受影响。

省略 `tools`、传入 `null` 或空数组均表示本次不声明新工具。普通文本请求照常处理，
回填时沿用该回合已注册的函数。超过 128 个工具或传入非数组值时返回
`400 invalid_tools`，提示实际数量或收到的类型。单项错误用从 0 开始的数组下标定位。
桥接不会自动截断清单。请求体大小限制和模型自身限制仍然生效。

## 工具策略与诊断

在「插件接入」按插件设置 `toolPolicy`，已有配置默认使用自动模式。

| 策略 | 新生成请求 |
| --- | --- |
| 自动 `auto` | 按请求有无外部函数选择工具模式 |
| 仅原生 `native` | 使用 DSH 预设，拒绝客户端工具声明 |
| 仅外部 `external` | 要求客户端提供外部函数 |

策略冲突返回 `409 tool_policy_conflict`。修改策略不阻止已发出调用的回填。
工具策略不授予额外权限，也不会把原生和外部工具合并。

「会话管理 → 工具详情」按需读取当前 Agent 的工具清单和最近 20 次调用。
面板显示名称、状态和耗时，不返回参数和结果正文。未取得实时清单时，历史调用仅供参考。
PTC 预设可能只列出 `run_code`，内部函数由 DSH 管理。
外部请求开始时，桥接屏蔽继承工具，在当前 Agent 注册客户端函数。若仍有额外工具，
桥接在支持隔离的 DSH NEXT 宿主上临时过滤清单和按名查询，并复核执行入口。
只有客户端声明的函数可以执行。结束或失败后撤销临时注册与过滤，其他会话不受影响。

遇到 `409 tool_registry_mismatch` 时，先看提示中的工具数量和名称（每类最多列出 6 个）。
缺少函数时核对预设和工作区，同名冲突时更名或更换预设。如果仅有 PTC 入口或无法确认隔离，
请为该插件选择独立的原生工具预设并新建会话。桥接不会自动切换预设或放开额外工具。

## 数据库设置

使用独立地址 `http://电脑IP:43121/clients/shujuku/v1`，模型 `dsh-default`，
填写该设备的桥接令牌。酒馆扩展继续按当前聊天注入 `dsh_session`、配对认证和
独立范围；选择原生工具模式时关闭流式和并行。若数据库强制发送 `tool_choice:required`
或 `strict:true`，需要数据库一侧调整；桥接会明确报错。

工具模式不进行世界书筛选、自定义标签清洗、固定规则档位替换或消息内容改写，
避免破坏 `assistant.tool_calls` 与 `role:tool` 的关联。动态前置 system 保持快照替换，
完整已确认工具历史的正文前缀不会重复追加。当前状态仍须每轮由客户端提供。

## HTTP 往返

首次请求示例（Authorization 使用桥接设备令牌，不是上游模型的 API Key）：

```json
{
  "model": "dsh-default",
  "stream": false,
  "tool_choice": "auto",
  "parallel_tool_calls": false,
  "tools": [{"type":"function","function":{
    "name":"insertRow",
    "description":"Insert a database row",
    "parameters":{"type":"object","properties":{"value":{"type":"string"}},"required":["value"],"additionalProperties":false}
  }}],
  "messages": [{"role":"user","content":"Call insertRow with value fixture."}],
  "dsh_session": {
    "protocol_version":1,"client_id":"shujuku","chat_id":"test-chat","task_id":"database",
    "request_id":"request-1","action":"generate","fixed_message_count":0,"fixed_message_types":[]
  }
}
```

DSH 决定调用工具时返回：

```json
{
  "choices":[{"index":0,"message":{"role":"assistant","content":null,
    "tool_calls":[{"id":"actual-call-id","type":"function","function":{"name":"insertRow","arguments":"{\"value\":\"fixture\"}"}}]},
    "finish_reason":"tool_calls"}],
  "dsh_session":{"client_id":"shujuku","chat_id":"test-chat","task_id":"database","session_id":"actual-session-id","request_id":"request-1"}
}
```

客户端校验函数与参数、执行并保存去重结果，然后再次请求。同一范围、同一
`session_id`，使用新的 `request_id`；保留 tools，messages 原文之后追加刚收到的
assistant message，再追加：

```json
{"role":"tool","tool_call_id":"actual-call-id","content":"{\"inserted\":true}"}
```

桥接回填等待中的原生执行器，不再调用第二次 `followup`。下一次响应要么继续返回
一个 `tool_calls`，要么返回最终 `content` 与 `finish_reason:"stop"`。
工具响应阶段不伪造 usage；最终响应中的 usage 汇总整个 Agent 回合。
工具回填期间不能更改定义、ID 或参数。下一轮正文可以换工具定义。

网络重试必须复用该 HTTP 阶段原来的 `request_id` 与相同请求内容。换了结果内容
却沿用旧 request_id 会返回 409；不能把旧结果改一个 ID 再执行。
请求记录沿用现有最多 200 条的保留策略，长期执行去重须由客户端持久保存。
完整工具历史若引用已过期或其他会话的调用，将拒绝并要求核对后重建。

## 中断处理

在「服务 → 网络与请求限制」设置外部工具回填超时（`toolWaitTimeoutMs`）。
每次调用独立计时，可填 5000 至 86400000 毫秒。留空或配置为 0 时沿用请求超时。

桥接保存待回填调用和结果哈希，等待器只保存在内存中。正常等待时应由客户端回填，
同一范围的普通生成和规则同步会被拦截。超时返回 `409 tool_result_timeout`，
取消、重启或 Agent 丢失后回填返回 `409 tool_continuation_unavailable`。

1. 在「会话管理」勾选「只看未完成的外部调用」，展开对应会话的「工具详情」。
2. 根据调用 ID 核对插件日志和实际写入结果。如果已收到回填，还要核对后续生成状态。
3. 仅当等待已超时或中断且会话空闲时，点「已核对，解除等待」并确认。状态变化时请先刷新。

解除等待保留会话绑定，结束本次等待。桥接不会撤销外部操作、补造结果或自动重发请求。
受影响的已缓存请求再提交会返回 `409 tool_reconciled`。客户端仍须按调用 ID 去重。
确认后按实际状态发起新请求。如需丢弃原上下文，可另行重建会话。

## 验收与部署

回归测试：`node --test test/*.test.mjs`。
已安装 DSH 的原生工具运行时可单独验证（不调用模型、不写数据库）：

```powershell
node tools/probe-native-tools.mjs 'C:\Users\你的用户名\AppData\Local\Programs\DSH Desktop\resources\app\node_modules\@deepseek-ai'
```

DSH NEXT 可传入从对应版本 app.asar 解包的 node_modules/@deepseek-ai 目录，
保留同级依赖。探测脚本使用真实 ToolRuntime、ToolStep、SystemPrompt 和临时 Agent 作用域，
检查 128 个函数、额外工具隔离、异步回填、冲突回滚、运行中清单变化及 PTC 拒绝。

部署前确认所有生成和待回填工具已结束：

```powershell
cd D:\AIGC\MOSS\ST-bridge
node deploy.mjs --check
# 先从托盘完全退出 DSH；部署脚本发现进程仍在运行时会拒绝同步
node deploy.mjs --apply
# 重新启动 DSH Desktop
node deploy.mjs --verify-running
```

酒馆扩展至少需要 0.4.4，更新后请刷新。不要只更新 Host 就认为旧浏览器适配器支持工具消息。
本机安装可使用 `node install-tavern.mjs --extensions-dir <酒馆用户extensions目录> --apply`，
该脚本自动备份原扩展，不修改设置。
更新后可运行 `tools/smoke-external-tools.mjs`；它创建独立测试会话，只回传模拟结果，
不会调用真实数据库。通过后再用数据库插件的测试表验收，不直接在正式表上首次试跑。
