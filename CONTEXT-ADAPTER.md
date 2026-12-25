# 本机上下文适配 · 第一版

## 0.15.1 KEEP 快照保护修复

成对的 `<<<STB-KEEP>>>` / `<<<STB-/KEEP>>>` 同时阻止消息级和段落级的前后缀裁剪。此前整条消息完全相同时，会先被消息级差分移除，段落保护没有机会生效；例如世界书不变而本轮正文变化时，带 KEEP 的 system 也可能丢失。

客户端应先完成世界书激活、排除和渲染，再保护实际要发送的动态块。KEEP 不负责激活条目、不绕过显式世界书排除，也不授予系统或工具权限；控制符号在发送给模型前移除。没有 KEEP 的材料继续按原差分规则处理。更新桥接文件后重启 DSH 才会加载修复。

## 插件专属地址与聊天隔离（桥接 0.11.0／扩展 0.4.0）

扩展 0.4.7 修正显式聊天范围：插件已提供 `dsh_session.chat_id` 时，生成请求沿用
该 ID，与 `sync_rules/reset` 保持一致。仅开启“覆盖已有 chat_id”且列入覆盖名单
的静态预设客户端才替换为酒馆 ID；没有自行提供 ID 的插件继续自动注入。

专属地址确定来源插件；手机／酒馆扩展补充当前聊天 ID。最终仍按
`client_id + chat_id + task_id` 绑定 Agent。它与旧的「默认 client_id」不同：
旧选项只能给未标记请求填写一个共同身份，无法分辨玉子与数据库。

### 配置步骤

1. 更新电脑桥接和酒馆扩展。桥接代码部署后完全退出并重启 DSH，再执行
   `node deploy.mjs --verify-running`；手机更新扩展并刷新页面。只更新一端不够。
2. 电脑 DSH 的 ST-bridge 设置打开「插件接入」，默认已有玉子手机和数据库。
   选择手机能访问的电脑局域网地址，再复制各自 API 地址。新增／修改接入后点保存；
   登记表保存立即生效，不用再次重启。
3. 手机的「ST-bridge 本机上下文适配」桥接地址继续用通用
   `http://192.168.3.47:43121/v1`，保留设备配对，并开启自动聊天隔离。
   电脑 IP 不同请替换；`127.0.0.1` 只适用于电脑本机。
4. 玉子与数据库各建一个 API 预设，分别填写下表地址，模型填 `dsh-default`。
   扩展会将已配对设备令牌带到匹配的桥接请求中。玉子若要求密钥框非空，可填
   `paired-device` 作为本地占位；它不是桥接令牌，实际认证由已配对扩展完成。
   没有配对时必须使用有效桥接令牌。
5. 玉子选择自己的 API 预设，不要选择“使用数据库当前 API”。否则请求实际走的是
   数据库地址，地址无法再区分是谁借用了它。
6. 分别生成一次，在回执核对 `client_id` 与 `task_id`；切换酒馆聊天再次生成，
   `chat_id` 应随之变化。也可用扩展的「读取插件专属API地址」核对登记表。

| 插件 | API 地址示例 | client_id | 默认 task_id |
| --- | --- | --- | --- |
| 玉子手机 | `http://192.168.3.47:43121/clients/yuzi-phone/v1` | `yuzi-phone` | `phone` |
| 数据库 | `http://192.168.3.47:43121/clients/shujuku/v1` | `shujuku` | `database` |

这两个地址支持 `GET /models` 和 `POST /chat/completions`。
扩展兼容已核对的玉子 `openai + reverse_proxy` 和数据库 `custom + custom_url`
酒馆后端路径，以及匹配地址的直接请求；不承诺拦截所有第三方插件或原生网络通道。
原有柏宝绘 `/v1` 请求与固定规则协议继续保留。

### 后续添加插件

在酒馆「设备配对与令牌」完成配对后，可在「会话识别」调整聊天 ID。

在电脑「插件接入」点「新增插件接入」，填写唯一插件 ID、显示名称、默认任务类型，
启用并保存。例如 ID `summary-helper` 会得到 `/clients/summary-helper/v1`。
无需修改代码；若设置了允许的 `client_id` 名单，还需加入该 ID。
请求自带的有效 `task_id` 优先于登记的默认值。

登记表保存在桥接设置中，显式空数组代表没有接入项。改名、改默认任务可能进入新的
会话范围；旧 Agent 历史保留。停用／删除接入只拒绝该地址后续请求，不取消正在执行
的任务。旧的混用会话不会被自动拆分、删除或重放；需要重新绑定时在会话管理中手动操作。

### 边界与排错

- 未登记地址返回 `404 client_endpoint_not_found`；停用地址返回
  `403 client_endpoint_disabled`。
- 地址身份与请求声明的 `client_id` 冲突时返回
  `409 client_endpoint_conflict`。旧附加主体参数中写死的其它插件身份应删除或改正。
- 没有当前聊天 ID 时明确报错，不回退到全局 `plainCompat` 的固定聊天。
- 设备认证仍然必需；专属地址不是密码，也不赋予设备管理权限。
- 普通文字、JSON 和填表文本沿用原有能力；原生工具接入需桥接 0.12.0、扩展 0.4.4，详见 [外部工具接入](EXTERNAL-TOOLS.md)。
- `/v1/bridge/capabilities` 返回 `client_endpoints` 登记元数据，不含提示词和令牌。
  `health`、配对、自检与管理接口仍使用通用地址，不提供 `/clients/...` 管理别名。


这是一套独立酒馆扩展与桥接功能。它只匹配设置中的本机 ST-bridge 地址，
不改变其他 API、酒馆正文、世界书原件或数据库记录。

第一版提供来源标记、保留清单预览和手动规则档位。统一在发送副本剔除历史
`<bbi_image>…</bbi_image>`，其中的旧提示词与 Layout JSON 一并移除；其余材料
仍为 keep-all，不按语义删世界书、不摘要旧正文、不猜测哪些表格无用。
默认完整兼容档不改变规则。

## 固定预设分离（桥接 0.6.1）

酒馆插件每轮都会把整段固定预设重新送来。桥接可以把它识别为**受管固定预设**，
只在固定区保留一份有效副本，动态区不再重复追加。默认关闭，必须手动确认边界。

支持两种确认方式，均按 `client_id + task_id` 绑定：

- `exact`：登记固定预设消息的 sha256（含 role）；请求中必须连续出现且顺序一致。
- `marker`：登记一对起止标记，必须唯一、闭合，且位于 system 消息内。

行为约束：

- 未识别、部分匹配、多重匹配、边界越出动态 system 区、role 不是 system：
  一律**完整保留**并给出诊断，不删除、不改写。
- 首次安装与版本变化的那一轮仍然发送完整副本；只有该轮产生最终回答后才记录
  “已安装”。Hash 或 session 变化会重新安装。
- 只去重动态 system 里的副本；user 目标正文、当前表格、世界书、版式清单不动。
- 配置与诊断只存 Hash、字符数、状态，不存预设正文，也不写进日志。
- `request_id` 幂等身份不因去重改变；缓存回答返回新的收件回执并标记 `cached`。

接口：

```text
GET  /v1/bridge/fixed-presets          列出配置与安装状态（无正文）
POST /v1/bridge/fixed-presets          保存配置
POST /v1/bridge/fixed-presets/preview  只读预览，不安装
```

响应中的 `bridge.preset` 给出 `status`、`rule_hash`、`original_chars`、
`deduped_chars`、`kept_chars`，用于核对“本轮是否真的少发了副本”。

设置面板新增「固定预设」页，可查看已配置项、安装状态与命中统计，并对单个
scope 重新安装。

## 桥接侧兜底清理（0.6.4）

浏览器扩展只在请求带 `dsh_session` 时生效。玉子手机、或任何绕过页面 fetch 的
调用方会让 `<bbi_image>` 原样进入桥接。0.6.4 增加了桥接侧输入投影：

- 只处理**动态组**，固定规则整体保留；
- 只删除完整的同名成对标签 `<tag ...>…</tag>`，支持属性、大小写、嵌套、一条消息内多块；
- 孤立开/闭标签、跨消息、截断、转义文本一律**原样保留**并记录诊断；
- 不执行标签内文本，不猜测 JSON 结尾；
- 原始消息、`dsh_context.sources` 校验和 `request_id` 幂等身份不变；
- 响应 `bridge.input_cleanup` 与收件回执 `bridge_cleanup` 给出
  `removed_blocks / removed_chars / orphan_open / orphan_close / effective_messages_digest`。

默认开启，标签默认 `bbi_image`；可在设置面板「服务」页关闭或改标签：

```json
"inputCleanup": { "enabled": true, "tags": ["bbi_image"] }
```

## 快照差分

差分前用当前 DSH 会话的 `surface.nodes` 和 `eventAt` 核对上一轮消息及连续差分所依赖的消息。历史日志里仍有记录不代表模型当前可见。缺少节点时返回 `session-compacted`，接口不可用或读取异常分别返回 `surface-unavailable`、`surface-read-failed`。这些情况均发送全文。依赖超过 128 条时全量刷新一次，避免依赖列表无限增长。

开启按内容匹配时，普通文本按角色、名称和块内容与上一轮比较，跳过 system 和带图片的消息。成对 KEEP 只保护覆盖的块，建议用空行隔开保护区与可裁剪内容。

### 未开启按内容匹配时的标记模式

用专属随机标记切块，下一轮只删除与上一轮**开头/结尾完整相同**的块，中间保留。
没有标记时退化为消息级前后缀；任何不确定都整段发送。

标记格式（nonce 在面板生成，可复制）：

```text
<<<STB-9F3C7A1E5B2D:B>>>
这一段
<<<STB-9F3C7A1E5B2D:E>>>
```

模板写法：

```text
<<<STB-...:B>>>固定要求 A<<<STB-...:E>>>
<<<STB-...:B>>>动态正文<<<STB-...:E>>>
<<<STB-...:B>>>固定要求 B<<<STB-...:E>>>
```

白名单写法（auto 放在段落首行；marker 放在块内首行）：

```text
<<<STB-KEEP>>>
这段永不参与前后缀裁剪
```

单块固定也可以把同一个符号放在块首和块尾；块尾符号只负责剥掉，不扩大范围：

```text
<<<STB-KEEP>>>
固定人设
<<<STB-KEEP>>>   ← 可选，等价于只写块首
```

多段范围用成对的开/闭符号；开符号和闭符号之间的所有块一起固定：

```text
<<<STB-KEEP>>>
第一段固定要求

第二段固定要求

第三段固定要求
<<<STB-/KEEP>>>
```

```text
<<<STB-...:B>>>
<<<STB-KEEP>>>
固定人设
<<<STB-...:E>>>
<<<STB-...:B>>>
固定规则
<<<STB-...:E>>>
<<<STB-...:B>>>
<<<STB-/KEEP>>>
<<<STB-...:E>>>
```

行为：

- **auto 模式（默认）**：桥接自动按空行分段；长段落每行一块，单行仍超长时按句末标点/上限切；不需要模板加标记；
- **marker 模式**：按客户端 `B/E` 标记切块；
- 标记只在传输层存在，进模型前剥掉；
- 块首写 `<<<STB-KEEP>>>` 可把该块加入白名单：前后缀裁剪会停在它之前/之后，永不删除该块；符号同样在发送前剥掉；
- 配对写 `<<<STB-KEEP>>> ... <<<STB-/KEEP>>>` 可固定两者之间的全部块（可跨多个 auto 段落或 marker 块）；只有开符号时仍只固定开符号所在块，孤立闭符号只剥离、不固定；
- 默认只裁剪首尾。开启“按内容去重”（`matchContent: true`）后，在上一轮同一角色、同一名称的消息中按块哈希匹配，允许换位和跨消息移动。每份旧内容最多抵扣一次，保留新增副本及其原始顺序。
- 按内容去重时，system 消息、带图片的消息和最后一条 user 消息的最后一个段落（marker 模式为最后一个块）保留。其他位置的常驻指令请用 KEEP 保护。依赖顺序、删除或完整结构的材料请关闭按内容去重。
- 自动分段支持 LF 和 CRLF。旧快照缺少发言人哈希时先完整发送一轮。
- 孤立/嵌套/块外有正文 → 整条消息不参与，整段发送；
- 快照只存 Hash，不存正文；
- 只在同一 session、上一轮成功、上一条消息仍存在于 DSH 历史时启用；
- 压缩/重启/回退 → `session-compacted`，整段发送；
- 裁剪会移除本轮全部 user 消息 → `no-user-after-trim`，整段发送；
- 响应 `bridge.dynamic_diff` 给出 `status / mode / trimmed_messages / trimmed_blocks / trimmed_chars / kept_chars`。

配置：

```json
"snapshotDiff": {
  "enabled": true,
  "matchContent": false,
  "mode": "auto",
  "maxBlockChars": 2000,
  "marker": "9F3C7A1E5B2D",
  "clients": ["shujuku", "yuzi-phone"]
}
```

`mode: "auto"` 时 `marker` 可留空；`mode: "marker"` 时才需要 nonce。

## 安装与启用

先在源码目录运行既有部署脚本；退出、启动 DSH 由你手动操作：

```powershell
cd D:\AIGC\MOSS\ST-bridge
node deploy.mjs --check
# 没有生成任务时，从托盘完全退出 DSH
node deploy.mjs --apply
# 手动启动 DSH 后
node deploy.mjs --verify-running
```

安装酒馆扩展（不修改已有业务插件）：

```powershell
node install-tavern.mjs --extensions-dir "D:\download\SillyTavern-Launcher\SillyTavern\data\default-user\extensions"
# 上一步只读。确认路径后：
node install-tavern.mjs --extensions-dir "D:\download\SillyTavern-Launcher\SillyTavern\data\default-user\extensions" --apply
```

扩展目录为 `ST-Bridge-Context`，加载顺序为 1，早于本机已核对的柏宝绘、玉子和数据库。
更新时备份到用户 extensions 目录的 `.st-bridge-context-backups`；仅复制三个程序文件，
不自动启停酒馆或 DSH。刷新酒馆页面后，在扩展设置中打开 **ST-bridge 本机上下文适配**。

1. 地址填写实际桥接基址，例如 `http://127.0.0.1:43121/v1`。
2. 默认启用适配、使用“完整兼容”。先照常发送一次，查看请求范围与发送预览。
3. 点击“连接并读取规则档位”。令牌可从已观察到的匹配请求中在内存复用；
   如无法取得，可在密码框填写。扩展不会把令牌存入酒馆设置或预览。
4. 选择具体的 `client_id / task_id / chat_id` 范围，再选择并确认规则档位。
5. 新的请求采用所选档位；正在执行的请求和相同 request_id 的重试保持原结果。

`localhost`、`127.0.0.1`、`[::1]` 均可设置，但不互相当作同一目标。
端口、主机和 `/v1` 路径须与设置一致。其他本机服务（例如 8188、8317）不匹配。

## 预览怎么看

- 客户端预览：各条消息的角色、长度、已逐字匹配的世界书区间和拟选档位。
- 桥接确认：校验区间和整条消息 SHA-256，显示有效档位 Hash、规则前后长度及保留清单。
- 字符数按 JavaScript 字符串长度计算，**不是实测 token，也不用于宣称成本下降比例**。
- `adapter_cleanup`/`cleanup` 显示适配侧实际剔除的生图标记区间数、字符数及清理前后长度。
  桥接的 keep-all 是指保留收到的其余材料，不表示未经过适配侧的占位块清理。
- 来源标题来自客户端；服务器只确认区间/Hash，不把它冒充为酒馆的触发原因证明。
- 预览不包含正文、规则正文或密钥；浏览器只保留最近30个请求范围的统计。

扩展监听酒馆的 `WORLD_INFO_ACTIVATED`，只在当前聊天中将条目文本与实际发送文本逐字匹配。
不同条目有相同/重叠文本时不强行归属，仍显示未分类。宏可以展开，EJS 不会为了统计再执行。
某些插件使用 dry-run 激活世界书，不发该事件；渲染后的内容也可能与原条目不完全相同。
**未分类不等于没有世界书；第一版不会删除它。**

业务插件可以显式报告本轮条目对象，不需要改变业务提示词：

```js
window.STBridgeContextAdapter?.reportWorldInfo(entries, currentChatId)
```

报告对象可以包含 `content`、`uid`、`world`、`comment`。只能报告当前酒馆聊天，
内容仍须与实际发送文本逐字匹配。扩展不会重新扫描世界书，不改变递归触发状态。

## 手动规则档位

规则库在桥接 `stateDir/context-profiles.json`。它是本机私人数据，不在发布清单中，
也已加入 Git 忽略规则。第一版不内置或自动生成用户的精简规范。

在扩展设置中粘贴档位 JSON，点击“校验并覆盖桥接档位库”。覆盖前会备份已有文件。
结构如下，尖括号为填写说明，不能作为实际规则正文使用：

```json
{
  "version": 1,
  "profiles": [
    {
      "id": "manga-standard",
      "label": "漫画标准档",
      "client_id": "baibai-image",
      "task_id": "default",
      "replace": {
        "spec": "<你自行确认的完整精简规范正文>",
        "check": "<配套检查指导正文>"
      }
    }
  ]
}
```

可只替换 `spec` 或 `check`。原来的 `prefix`、`contract` 不允许替换，
除统一剔除生图占位块外，规则以外的目标正文、角色资料、世界书和状态表的其余文本保持不变。
替换 **整个** spec 时，必须自行保留适用的版式/槽位白名单等必要内容，
第一版不会猜测地从大段文本里拆出这些约束。

档位严格绑定客户端和任务；扩展的选择另外按聊天隔离。
档位内容改动后需重新读取并确认，旧 Hash 请求会被拒绝，不静默使用新内容。
切回“完整兼容”从原始客户端规则恢复，不从精简规则反向猜测原文。

**数据库/玉子等请求若 fixed_message_count=0 且从未明确提供 spec/check，
第一版只做来源预览和完整兼容。** 选择替换档会明确报错，而不是猜测哪条 system
是格式协议。后续需通过显式规则槽适配才能安全精简这些请求。

## 请求与兼容范围

### 按酒馆聊天自动隔离（扩展 0.3.1）

扩展现在可以在请求发往本机桥接时自动处理 `dsh_session`：

- 请求没有 `dsh_session` → 按配置注入一个，`chat_id = 前缀 + 当前酒馆聊天 ID`；
- 请求已有 `dsh_session`，且 `client_id` 在“覆盖的 client”名单里 → 把常量
  `chat_id` 改写为当前酒馆聊天 ID；
- 不在名单里的 client（例如柏宝绘）保持原样；
- 没有可用的酒馆聊天 ID 时不注入，请求按原样转发。

设置面板：

```text
自动注入 dsh_session / 改写 chat_id  ✔
默认 client_id        yuzi-phone
默认 task_id          default
chat_id 前缀          stb-
覆盖已有 chat_id      ✔
覆盖的 client_id      shujuku,yuzi-phone
固定规则条数          0
固定规则类型
```

效果：

```text
酒馆聊天 A → chat_id=stb-<A> → DSH 会话 A
酒馆聊天 B → chat_id=stb-<B> → DSH 会话 B
数据库 shujuku-db 常量 → 被改写为每个聊天独立
```

注意：

- 改写只对名单里的 client 生效；
- 旧 scope 的绑定和历史仍在，不会被删除；
- 更新扩展后需要刷新酒馆页面；
- 先把 `chat_id` 前缀留空或固定，观察回执确认聊天 ID 稳定后再批量使用。

### 失效 session_id 自动新建（0.7.0）

重置绑定后，插件可能仍保存并发送旧 `session_id`，桥接原本返回
`410 session_gone`。开启：

```json
"sessionOnStale": "recreate"
```

行为：

- 只对 `action=generate` 生效；
- 该 scope **没有任何绑定**：忽略旧 `session_id`，按新会话初始化；
- 旧 `session_id` **已归档**、但该 scope 已有新的有效绑定：使用当前绑定，不再 410；
- 旧 `session_id` 有效但不属于该 scope：仍然 410，不抢占会话。

面板位置：

```text
DSH 设置 → ST-bridge → 服务
  失效 session_id 自动新建会话  ✔
```

### 归档、超限与瞬时错误（0.8.0）

```json
"sessionOnArchived": "recreate",
"contextOverflow": "recreate",
"transientRetry": 1
```

- `sessionOnArchived`：绑定会话已归档时，不返回 409，直接新建；
- `contextOverflow`：收到 413 `context_length_exceeded` 时，清空绑定、新建会话并重发同一请求；单轮正文本身超限仍会失败；
- `transientRetry`：429/5xx/超时，且本轮**尚未产生 user 消息**时自动重试；最大 2 次，默认 0。

安全边界：

- 已有另一个有效绑定时不抢占；
- 一旦 DSH 会话记录了本轮 user 消息，就不再重试，避免重复回合；
- 重试使用同一个 `request_id`，幂等记录保留。

#### 提供方会话阻断（0.9.1）

`qoder: Session blocked, Please clear context try again (406/model_error)` 这类
错误不再被当成 DSH 上下文超限：

- 返回 `502 provider_session_blocked`；
- 不触发 `contextOverflow` 重建；
- 不纳入瞬时错误重试；
- 需要清理提供方会话、切换模型或重启 DSH 才能解除。

真正的上下文超限仍匹配 `context length`、`too many tokens`、`token limit`、
`上下文超限` 等明确措辞。

### 追加包装格式（0.9.0）

多消息追加默认使用短 nonce 分隔，避免与酒馆正文格式相撞：

```text
以下是追加到现有会话的新内容。
角色顺序：assistant、user。
请继续，不要重复已写内容，不要输出分隔标记。

<<<STB-724A02F1>>>
第一条

<<<STB-724A02F1>>>
第二条
```

配置：

```json
"appendFormat": "nonce",
"appendNonce": "724A02F1"
```

- `nonce`：短分隔符，正文几乎不可能自然出现；比 `ST_BRIDGE_MESSAGE` 少约 75% 字符；
- `tagged`：保留原 XML 包装；
- 单条无 name 的 user 仍然原文发送，不加包装；
- `appendNonce` 8–32 位十六进制，可在面板生成。

### TauriTavern 兼容（0.9.2）

TauriTavern 基于 SillyTavern 1.18.0 前端，并支持
`data/default-user/extensions/<folder>` 的第三方前端扩展，因此扩展可以按
SillyTavern 方式安装：

```powershell
node install-tavern.mjs --extensions-dir "<TauriTavern>/data/default-user/extensions" --apply
```

注意：

- TauriTavern 由宿主拦截 `fetch` / `jQuery.ajax`；扩展在宿主拦截器之上再包一层，
  仍能看到并改写 `custom_include_body`；
- 聊天 ID 读取兼容 `getCurrentChatId()`、`context.chatId`、`chatMetadata.chat_id`；
- 桥接接受 `tauri://localhost` 与 `http://tauri.localhost` 的 Origin；
- 若宿主 Rust 网络层禁止访问本机 `127.0.0.1:43121`，扩展会拿不到回执，此时只能用
  桥接 `plainCompat` 的共享会话兜底；
- 安装后刷新 TauriTavern 页面，再查回执是否为 `adapter_state: traced`。

### 配对核心（0.10.0）

本版先完成桥接侧状态机，不含面板二维码和扩展扫码。

接口：

```text
POST /v1/bridge/pair/request   { code, device_name }
GET  /v1/bridge/pair/status    X-STB-Pair-Request + X-STB-Poll-Token
POST /v1/bridge/pair/ack       X-STB-Pair-Request + X-STB-Poll-Token
```

状态：

```text
invite: active / consumed / expired / cancelled
request: pending / approved_pending_delivery / delivered / rejected / expired
device: pending_delivery / active / revoked
```

规则：

- 一个邀请只允许一个申请，先到先占；
- 批准后设备先进入 `pending_delivery`；
- 同一 pollToken 可重复领取同一个 token；
- ACK 后设备才 `active`；
- 未 ACK 时桥接重启，pending 设备丢弃，需要重新配对；
- `devices.json` 只存 token 哈希，读写原子替换；
- 文件损坏时设备 token 全部拒绝；
- 设备 token 只能调用 chat/models/capabilities/health，不能调用 status/receipts；
- 生成邀请、批准、撤销只走本机面板 RPC，不提供 HTTP 管理接口。

### 连接自检（0.9.7 / 扩展 0.3.2）

手机或 TauriTavern 上先点扩展里的：

```text
连接自检（手机 / LAN）
```

依次验证：

1. `GET /health`
2. `POST /v1/bridge/selftest`
   - JSON 请求
   - Authorization 是否到达
   - CORS 预检
3. `GET /v1/bridge/selftest/stream`
   - SSE 是否可读

自检接口不返回聊天内容，只返回方法、Origin、`auth_ok` 和测试头是否存在。

---

### 手机 / TauriTavern 访问（0.9.6）

面板「服务与安全」新增：

```text
[启用局域网访问]
```

点击后：

- 监听地址改为 `0.0.0.0`；
- 开启 `allowRemote`；
- 未设置 token 时自动生成一个；
- 重启桥接；
- 显示本机局域网 IPv4 地址，例如：

```text
http://192.168.1.20:43121/v1
```

手机端扩展填这个地址，并填入生成的 token。

注意：

- Windows 防火墙仍需手动放行 TCP 43121；
- 只建议在局域网或 Tailscale/ZeroTier 等私有网络使用；
- 不要直接暴露到公网；
- 点击「关闭局域网访问」会恢复 `127.0.0.1` 并重启。

### 工作区 cwd 兜底（0.9.4）

DSH Desktop 启动时的 `process.cwd()` 可能是 `...\dsh-desktop\launch-root`，
不等于用户真实工作区路径，导致：

```text
cannot attach session ... to workspace ...:
its cwd resolves to ...\launch-root
```

0.9.4 起：

- 如果配置的 `cwd` 不在 DSH 工作区列表里，自动改用第一个工作区路径；
- 会话创建和挂载都使用该路径；
- 只记录一次：

```text
[bridge] cwd ... 不是 DSH 工作区，改用 ...
```

仍然建议在面板里把「工作区 cwd」设成真实工作区，避免依赖兜底。

### 最终文本选择（0.9.5）

本轮回答按以下顺序取：

1. 从最后一条 assistant 往前找；
2. 取第一条**非空 text 块**；
3. 即使该消息同时带 `tool-call`，也保留可见 text；
4. 整个回合都没有 text 才返回 `empty_answer`。

这样解决：

```text
assistant: text = 本轮正文
assistant: tool-call = tableEdit
```

旧版会只看最后一条并返回空；0.9.5 会返回前一条的正文。

### 世界书排除与自定义清洗（扩展 0.4.1）

“全局世界书排除”可在尚无请求记录时设置，作用于本扩展适配到指定桥接的各插件、各聊天。
全局整本名单和备注名规则单独启用；“世界书与清洗设置”仍按客户端／聊天／任务独立启用。
有效排除是两层启用名单的并集，自动去重；关闭本范围设置不会关闭全局排除。
名单默认为空、排除默认关闭；内置 bbi_image 清理仍然启用。常驻世界书不在本版范围。
配置保存在当前酒馆／TauriTavern 扩展设置，不自动同步其它设备，也不处理未经过适配器的请求。

- **整本排除**：点击编辑名单，在弹窗中搜索、勾选并保存。
- **条目备注名过滤**：普通文字为不区分大小写的包含匹配；正则须写成 `/^规则/`
  或 `/表达式/i`。仅支持简单表达式，最多一个重复量词，不支持分组、分支和反向引用，
  避免在页面主线程执行失控正则。非法规则会提示而不会保存。
- **绿灯跟随酒馆**：移除旧的绿灯筛选界面和二次激活判断；旧 `green` 设置忽略，
  不转为排除名单。不重新执行扫描或 EJS，不补入未发送条目。其它插件自行拼入的条目
  也不会被猜测为“未激活”而删除，需使用显式排除名单。
- **自定义清洗标签**：填 `snow` 等标签名（不填尖括号），对应成对块连同内容移除；
  孤立开／闭标签只移除标签本身。支持不同标签嵌套和跨文本片段，不匹配名称相近的标签。
  自定义标签继续按请求范围保存；固定规则组中的示例不清理，sync_rules/reset 原样发送。

世界书目录使用酒馆 `getWorldInfoNames/loadWorldInfo` 读取，只展开普通宏；不修改原书。
默认只加载两层有效名单涉及的书，启用任一层备注名规则时读取目录候选，单次上限64本、4096条；
超限或读取失败会在预览里提示。与柏宝绘的配置独立，不自动继承排除名单。

过滤只在固定组之后的动态 system 材料中，按完整条目正文精确匹配；重叠、同文条目、
模板渲染后无法匹配的内容保留。user/assistant 会话正文即便碰巧包含相同文字，也不按
世界书名单删除。“全局”表示适用所有请求范围，仍遵守此内容匹配边界，并非“看见名字就删”。
空白包装文字可能仍留在消息里，系统消息角色、name、数组次序及文本片段元数据保留。

原始档位的 generate 只使用来源区间统计归属。若后续处理使消息缺失、区间越界或摘要过期，
桥接忽略对应标记，在 `bridge.context.ignored_sources` 报告数量，继续按原流程处理收到的正文。
这无法恢复上游已删除的文字。预览、规则替换档位和控制请求仍严格验证。无效结构、负坐标和有效区间重叠仍报错。

发送前先世界书过滤，再执行标签清洗，最后重新计算来源区间和摘要。
“本次发送预览”的 `worldbook_filter` 给出书名、条目ID、删除原因、字符数及保护／回退提示，
不记录条目正文；展开全文副本可核对 before/after。`cleanup` 单独统计标签清理量。
服务端 `bridge.context` 描述的是收到清理后的材料，不代表客户端原始正文未过滤。

这里只改变发出的副本，酒馆聊天、图片和世界书文件保留。已经写入 DSH 的旧历史不追溯删除。
本功能不需要新增 DSH 接口；收件回执核对仍需桥接0.6.0。

### 发送副本、差异与本次收件回执（桥接 0.6.0 / 扩展 0.2.0）

“请求范围”仍按客户端／聊天／任务保存档位。新增“本范围的发送记录”按每次尝试
分开选择：同一请求重试或同时执行，也各有独立 trace_id；原 request_id 和生成幂等语义不变。

- 展开“本次发送预览”查看消息字符数、来源统计、清理量、request_id 和回执。
- 展开“实际发送副本与清理差异”，查看 before_messages、after_messages、各消息变化区间
  以及 outgoing_body；可点击“复制已脱敏副本”。通过酒馆代理时 outgoing_body 是浏览器
  发给酒馆的封装，包含 custom_include_body；它不是 DSH 合并持久历史、替换规则后的模型输入。
- 密钥字段、显式请求头中的认证值、已识别的 Bearer／API Key 在显示副本里隐藏；
  脱敏不改真实请求。聊天、规则和世界书正文仍是私密内容，分享前应自行核对。
- 全文只在当前页面内存保留最近两份，每份最多 200 万字符；超限只留提示，不截断实际请求。
  统计保留最近 30 次。切换聊天清空全文，刷新页面清空扩展记录；不写设置、日志或磁盘。
- 点击“从桥接核对最近请求”可在生成完成前核对收件；不会触发模型调用。
  桥接内存保留最近 60 条已通过认证且请求体可解析的 completions 收件记录，重启即清空，
  不保留正文、回答、令牌和请求头。认证失败、非法 JSON 或尚未到桥接的请求不在其中。

只有本次 trace_id 对应且消息摘要一致，界面才显示收件已匹配。回执证明 HTTP 桥接收到的
messages 与客户端清理后的消息在文本、角色、name 上一致，不证明模型完全遵守提示词。
摘要按文本片段标准化后计算；不比较 temperature 等其他参数。
规则档位处理、DSH 会话历史和上游提示词缓存均不在这项确认范围。
`bridge.context` 可来自缓存；`bridge.receipt` 每次 HTTP 尝试重新生成，不会借旧审计充当新回执。

收件列表的 adapter_state：`traced` 表示携带新版追踪标记；`untraced-context` 表示有旧版
上下文元数据；`absent` 表示没有适配标记。后两者可能来自旧客户端、缺少 dsh_session、
独立 iframe 或绕过 fetch 入口等，单凭此状态不认定原因。消息摘要不一致会单独显示，
不会为诊断自动重发、切会话或改路由。

新增只读 `GET /v1/bridge/context/receipts`，共用现有认证和 Origin 校验；
支持 trace_id、client_id、chat_id、task_id 查询参数。持久会话 JSON 成功／错误响应
附带 `bridge.receipt`；旧式 legacy SSE 可在收件列表核对，不保证 SSE 自带回执。
运行旧版桥接时，扩展仍能清理与预览，但需部署新版并重启 DSH 才能核对收件。

适配范围：

- 酒馆同源 `POST /api/backends/chat-completions/generate`，custom_url 精确指向配置桥接；
- 直接 `POST <配置桥接>/chat/completions`；
- 都必须已有有效 `dsh_session` v1。缺少协议的请求原样放行，不自动猜身份；
- `sync_rules`、`reset` 原样发送；仅 `generate` 增加 `dsh_context` 元数据。

通过酒馆代理时，先按附加主体参数确定最终 messages，再清理占位块，并同时回填
顶层及附加参数中的 messages，避免旧副本覆盖回流。消息角色、顺序、文本片段结构
及其他正文保留，不修改调用插件持有的消息对象。元数据与原有参数一起写入 `custom_include_body`。
清理不区分客户端名称，数据库、玉子及以后接入的插件只要经过这个发送边界就共用。
明确标记为固定组的前 fixed_message_count 条规则保留格式示例；sync_rules/reset 仍原样发送。
跨文本片段的完整占位块同样可移除；孤立开/闭标记只移除标记本身，不吞掉随后正文。
柏宝绘自己的清理保留，供它走其他 API 时使用；重复清理不会再删其他内容。
已经写入 DSH 会话的旧内容不会因此从历史中消失。
现有 fetch 链继续调用；非目标请求以原 input/init 发送，不改 API 地址、请求头和参数。
如果某插件在本扩展加载前保存了 fetch，或使用 iframe、独立网络库等绕过入口，
它仍可能不被观察到；先刷新页面，再根据实际请求单独适配，不全局劫持所有网络请求。
若酒馆后处理改写了消息，来源 Hash 会拒绝过期标记；应核对该预设的后处理配置。

HTTP 接口使用与桥接相同的认证及 Origin 检查：

- `GET /v1/bridge/context/profiles`：只列档位名称、作用范围、槽和 Hash，不返回规则正文；
- `POST /v1/bridge/context/profiles`：校验并备份覆盖本机库；
- `POST /v1/bridge/context/preview`：使用 messages、dsh_session、dsh_context 返回统计，
  不创建 Agent、会话绑定或模型回合。

送入桥接的消息与实际规则选择用于幂等身份校验；来源元数据只校验区间并用于统计，
补充来源标记本身不会改变请求身份或导致重复生成。派生档位只作用于当前固定规则快照。
已经存下的会话历史不会被修改或截断。预览、换档、重试测试通过不代表已完成
所有实际插件与真实模型的联调，也不代表已经省下某个百分比的 token。


### 局域网 HTTP 页面兼容（扩展 0.4.2）

通过 `http://<局域网IP>:<端口>` 访问酒馆时，浏览器可能不提供 `crypto.subtle` 和 `crypto.randomUUID`。扩展现在按能力检测：优先原生 SHA-256，缺失时使用无依赖的标准 SHA-256 实现；追踪 ID 优先原生 UUID，其次使用随机字节，最后使用仅供关联日志的备用 ID。摘要格式和桥接校验保持不变，世界书来源哈希也采用同样的兼容路径。备用追踪 ID 不用于认证或请求幂等。

升级后刷新酒馆页面即可，无需重启 DSH 或更改令牌。此修复处理浏览器请求适配阶段的崩溃；不代替跨域配置，也不处理其他网络、混合内容或鉴权错误。


### 配对后的固定规范控制请求（扩展 0.4.3）

`sync_rules`（重新发送固定规范）和 `reset`（重建会话）现在同样使用已保存的配对设备令牌。直连请求替换 Authorization，酒馆代理请求通过自定义请求头传递；两者保留原会话标识、请求标识、操作类型与 messages，不执行生成专用的聊天 ID 改写、材料过滤、规则档位替换或正文清洗。未配对时继续使用调用方凭据，不为其他服务注入令牌。

扩展配对入口统一命名为“输入配对码”，电脑浏览器与手机均可使用。更新并刷新酒馆即可生效，无需重启 DSH；失效或未批准的设备令牌仍需重新配对。

## 插件专属 Skill（0.13.0）

在电脑「插件接入」中为每个条目填写可选 Skill：

```text
插件ID：yuzi-phone
专属 Skill：tavern-lite
```

桥接按最终 `client_id` 查找绑定，因此：

- `/clients/yuzi-phone/v1` 生效；
- 普通 `/v1` + `dsh_session.client_id=baibai-image` 也会读取 `baibai-image` 的绑定。

请求中的 `dsh_session.skill_id` 只能与管理员绑定核对，不能用来选择其他 Skill。

加载规则：

- 使用 DSH Skill 注册表和当前 `cwd`/scope 查询；
- 仅接受 `userInvocable` 的 Skill；
- 只注入自包含正文，不自动读取附属资源、脚本或工具；
- UTF-8 正文上限 64 KiB，查询超时 5 秒；
- 使用系统提示快照中的 `st-bridge:skill` 受管段。

版本：

- 会话记录保存 `skillId/skillHash/skillProvider/skillText`；
- 0.15.0 起，新请求读取最新 Skill；正文或已允许的绑定变化时替换唯一规则块，不再要求重置会话；
- `dsh_session.skill_enabled:false` 关闭本次 Skill，缺省跟随管理员绑定；`skill_id` 仍只允许指定管理员绑定的名称；
- 同一 `request_id` 重试沿用第一次接受的 Skill 版本，不重新读取或执行新版。历史版本按内容哈希保存一份，避免每条请求重复保存规范全文；
- 旧记录缺少可恢复的版本时明确报错，不擅自用新版重放。

错误：

```text
400 skill_not_found / skill_not_invocable / skill_too_large
409 skill_binding_mismatch / skill_changed_requires_reset
503 skill_timeout / skill_registry_unavailable / skill_load_failed
```

当前限制：附属资源和脚本不会自动加载；需要这些能力的 Skill 暂不完整可用。

## 输入图支持（0.14.0 / 扩展 0.4.5）

当前只支持“酒馆 → DSH”的输入图，不支持 DSH 生成图片回传。

请求格式：

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "看这张图" },
    { "type": "image_url", "image_url": { "url": "data:image/png;base64,..." } }
  ]
}
```

限制：

- 只接受 `data:` URL，不支持远程 `http(s)`；
- MIME：png/jpeg/webp/gif；
- 只允许 user 消息携带图片；
- 每条消息最多 20 张；
- 单图最大 10 MiB；
- 单请求图片总量最大 20 MiB；
- 图片 hash 进入消息 hash 和 request_id 幂等判断。

桥接通过 DSH `attachments.admitPromptContent` 准入图片，再把 text+image 一起交给 Agent。模型不支持视觉时会返回上游错误。

输出图尚未实现；assistant 的图片块仍不会回传给酒馆。

## 本轮 Layout 输入包 v1

仅在 generate 绑定 moss-layout-spec、桥接声明 layout_inputs.version 为 1 并且有本轮目标标识时发送。柏宝绘用当前清洗后的目标文本、固定角色库、完整相容图册和本轮选择范围组装独立字段。它不进入固定规则或消息正文。旧宿主以及普通 tag、nl 和其他 Skill 使用原协议。

图册图片会话前缀与本地文字缓存分别确认。首次传静态原文及 SHA-256，随后可仅传摘要。缓存缺失时 layout_inputs_required 允许用同一请求补发原内容一次。正文、动态许可、数量、方向和模式仍逐轮提供。冷却放宽重新生成白名单。只有宿主明确锁定画风才在输入包中提供 style，世界书画风仍由模型选择。

绑定的工作目录可用固定文件 `moss_capabilities.json` 声明 `{"layout_inputs":{"version":1,"enabled":true}}`。Bridge 还检查 moss_turn.py，只有文件声明缺失才兼容 Skill 正文中的 --bundle。禁用、配置无效或版本不符时不建包。诊断行 [layout_inputs] 只记录状态和请求摘要前缀。ready 表示成功，missing_payload、workspace_mismatch、unsupported、tool_missing、content_mismatch 分别表示缺请求字段、工作区不匹配、协议不可用、缺工具或消息不一致。无包时不可复用旧轮。

Bridge 在绑定端点的工作目录下生成 .moss 数据。turn 引用只用于当前请求，包含请求身份与输入指纹。不从历史记录恢复冷却，不自动继承临时衣着或动作。正文和角色库是本地明文，避免把 .moss、.moss_atlas、工作草稿和响应加入版本库。现阶段不自动清理。输入不一致时按原生格式返回全文。

## MOSS 原生成品直交 v1

仅柏宝绘 generate 在绑定目录、Skill 标记和输入包都有效且 moss_capabilities.json 的 layout_delivery 明确启用 version 1 时生效。直交声明不从聊天内容推断。其余任务继续走原协议。

每次生成独立随机标识，和作用域、目标、请求与各输入摘要一起确定目录。命令 check --publish 只校验本轮 response.txt，成功原子写入 ready.sha256。可选 dialogues.json 用于按读序独立对照发言。重查先废止旧回执。失败不发布，不使用最新文件猜测结果。

短回执 MOSS_OK 后跟冒号和 16 位小写十六进制字符。Bridge 使用待处理记录中的标识和当前端点目录，调用用户目录下 .dsh/skills/moss-layout-spec/scripts/moss_native.py 复验。Windows 使用用户目录下 miniconda3/python.exe，其他系统使用 /usr/bin/python3。仅用固定路径和隔离模式，不接受请求中的脚本或成品路径。超时 15 秒，单文件上限 2,000,000 字节。

首次请求和恢复均经复验后写入完整结果缓存。重复成功请求复用该结果。回执、文件或校验异常返回 502，不将错误标记当成成品。DSH 会话内保留短回执，API 返回原生内容，usage 保留模型实际消耗。文件以本地明文保存。
