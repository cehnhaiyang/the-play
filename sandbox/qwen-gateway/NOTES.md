# Qwen 网关

把 `chat.qwen.ai` 包装成 OpenAI 兼容接口，任何 OpenAI SDK / 客户端都能直接用。

```
OpenAI 客户端
   ↓  POST /v1/chat/completions
网关  127.0.0.1:8790          (Node，无第三方依赖)
   ↓  任务队列 + 长轮询
浏览器 chat.qwen.ai 标签页     (扩展自动注入的页面脚本)
   ↓  页面内 fetch（自带全套 WAF 指纹）
上游 /api/v2/chat/completions
   ↓  SSE 帧回传
网关 → 转成 OpenAI SSE → 客户端
```

**为什么必须由浏览器发请求**：阿里云 WAF 的 `bx-ua` / `bx-umidtoken` / `isg` / `tfstk` / `ssxmod_itna`
等指纹由页面 JS SDK 在内存中生成并随请求发出，Node 端无法复现，纯服务端请求只会拿到
`aliyun_waf_aa` 挑战页。页面内 fetch 天然携带这些指纹，实测不手写任何 `bx-*` 头也能返回 200。

---

## 首次使用：装一次扩展

1. 打开 `chrome://extensions`
2. 右上角开启「开发者模式」
3. 点「加载已解压的扩展程序」，选本目录下的 **`extension`** 文件夹
4. 完成。以后只要 chat.qwen.ai 的标签页开着，脚本就自动注入

装好之后**再也不用粘贴任何代码**，刷新页面、关掉浏览器重开都会自动恢复。

> Edge 用 `edge://extensions`，操作相同。其他 Chromium 内核浏览器（Brave、Vivaldi）同理。

## 日常启动

双击 **`start-gateway.bat`**。它会：

1. 检查 Node.js 与必需文件
2. 结束占用 8790 端口的旧网关
3. 用默认浏览器打开 https://chat.qwen.ai/
4. 前台运行 `node server.js`，日志持续输出；崩溃自动重启，最多 5 次

也可以命令行后台启动（日志写入 `gateway.log`）：

```bash
node restart.js
```

---

## 控制台日志

网关运行时，`.bat` 窗口里持续输出网关与网站交互的日志。每行格式 `时间戳 [标签] 内容`，带 ANSI 颜色（重定向到文件时自动关闭）。

| 标签 | 颜色 | 含义 |
|---|---|---|
| `[SYS]` | 青 | 启动信息、30 秒心跳、状态变化 |
| `[PAGE]` | 紫 | 页面脚本连上来了 |
| `[REQ]` | 白 | 收到客户端请求（模型、流式、消息数） |
| `[JOB]` | 青 | 页面领取任务、帧回传结束 |
| `[ OK]` | 绿 | 任务完成（耗时、字数、tokens） |
| `[WRN]` | 黄 | 任务过期、额度不足等提醒 |
| `[ERR]` | 红 | 上游报错、凭证过期、服务异常 |

样例：

```
09:37:44.896 [SYS]    监听地址    http://127.0.0.1:8790
09:37:52.082 [PAGE] 页面脚本已连上，可以开始接收任务
09:37:59.009 [REQ] 模型 qwen3.7-plus · 非流式 · 1 条消息 → 16 字
09:37:59.011 [JOB] 页面领取 job_1_1pvhnb · 模型 qwen3.7-plus · 提示词 16 字
09:38:03.206 [JOB] job_1_1pvhnb 回传结束，共 5 帧
09:38:03.207 [ OK] job_1_1pvhnb 完成（4197ms）· 回答 1 字 · tokens 1006
```

心跳（每 30 秒，保证控制台不静默）：

```
[ SYS] 心跳 · 排队 0 · 进行中 0 · 请求 1（成功 1 / 失败 0）· 累计 5 帧
```

启动首屏：

```
================================================================
   Qwen Gateway  ·  OpenAI 兼容接口
================================================================
[SYS]    监听地址    http://127.0.0.1:8790
[SYS]    默认模型    qwen3.8-max
[SYS]    健康检查    http://127.0.0.1:8790/health
[SYS]    页面脚本    由浏览器扩展注入 chat.qwen.ai 页面

[SYS] 首次使用需在 chrome://extensions 加载一次 extension 文件夹：
[SYS] 开启「开发者模式」→「加载已解压的扩展程序」→ 选 extension
[SYS] 网关与脚本的状态看工具栏的 Qwen Gateway 图标

[SYS] 网关已就绪（Ctrl+C 停止）
```

凭证过期时会给出可操作提示：

```
[ ERR] 上游拒绝：登录凭证已过期（2900ms）
[ WRN] 处理办法：到 chat.qwen.ai 按 F5 刷新页面，扩展会自动重新注入
```

---

## 状态检测

检测方向只有一个：**扩展探测网关，网关不探测扩展**。

| 检测项 | 谁发起 | 怎么判 |
|---|---|---|
| 网关是否启动 | 扩展弹窗 | 能不能连上 `/health` |
| 脚本是否注入 | 扩展弹窗 | 页面主上下文里有没有 `window.__qwenPage` |
| 页面是否在领任务 | 网关 | 只记录轮询事实，不打在线/离线判定 |

网关重启后记不住「上一次谁连过」，因此任何由网关侧发起的在线判定都只是猜测。
`/health` 只返回 `queue`、`stats`、`model`，不含页面状态。

## 扩展面板

点浏览器工具栏里的 Qwen Gateway 图标，可以看到：

- 网关是否在线（扩展主动请求 `/health`）
- 页面脚本是否已注入（扩展读页面主上下文的 `window.__qwenPage`）
- 排队 / 进行中任务数、请求成功失败数、默认模型
- 「重新注入页面脚本」按钮（页面脚本意外停止时点一下即可，不用刷新页面）

---

## 对外接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/models` | 模型列表 |
| POST | `/v1/chat/completions` | 对话，支持 `stream: true/false` |
| GET | `/health` | 队列、统计、默认模型 |

内部接口（页面脚本使用）：`GET /page/client.js`、`GET /page/poll`、`POST /page/chunk`。

非标准扩展：`thinking: true` / `enable_thinking: true` / `reasoning_effort` 控制思考模式；
思考内容通过 `delta.reasoning_content` 与 `message.reasoning_content` 返回。

调用示例：

```bash
curl http://127.0.0.1:8790/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen3.7-plus","messages":[{"role":"user","content":"你好"}]}'
```

---

## 上游协议要点

### 必需请求头

```
Authorization: Bearer <localStorage['qwen_access_token_state'].token>
Version: 0.3.67
source: web
Accept: application/json
Content-Type: application/json
X-Request-Id: <uuid>
X-Accel-Buffering: no
Timezone: Sun Dec 20 2026 08:19:15 GMT+0800
```

`bx-ua` / `bx-umidtoken` / `bx-v` 由页面 SDK 自动附加，**不要手写**。

### 建会话

`POST /api/v2/chats/new`，body：

```json
{"title":"gateway","models":["qwen3.8-max"],"chat_mode":"normal","chat_type":"t2t","timestamp":1797725954,"project_id":""}
```

返回 `data.id`。

### 对话

`POST /api/v2/chat/completions?chat_id=<id>`，关键字段见 `extension/content.js` 的 `chatRequestBody()`。

### 两个坑

**1. 上游只接受单条 message。** 多条会返回：

```json
{"success":false,"data":{"code":"Bad_Request","details":"Invalid input too many messages."}}
```

所以多轮上下文必须折叠进单条 content（网关 `buildPrompt()` 已实现）：

```
【系统指令】
...
【历史对话记录】
用户: ...
助手: ...
【当前问题】
...
```

另外 content 可能是 OpenAI 多模态的分段数组 `[{"type":"text","text":"..."}]`，
直接 `String(content)` 会得到 `[object Object]`，`buildPrompt()` 已按 `part.text` 提取。

**2. 思考内容要 `thinking_format: "summary"`。** 只设 `thinking_enabled: true` +
`thinking_mode: "Thinking"` 不会返回 `thinking_summary` 帧。

### SSE 帧

OpenAI 风格，但多一个 `phase` 字段，两种 phase 的增量语义不同：

| phase | status | content 语义 | 处理方式 |
|---|---|---|---|
| `thinking_summary` | `typing` | `extra.summary_thought.content` 是**全文快照**，会重复 | 取最长者，diff 出增量 |
| `thinking_summary` | `finished` | 空 | 跳过 |
| `answer` | `typing` | **真增量** | 直接拼接 |
| `answer` | `finished` | 空 | 跳过 |

首帧是 `{"response.created":{chat_id,parent_id,response_id}}`。

**额度用尽也走 `phase=answer` + `status=finished`，但 content 非空**：

```
Qwen3.8-Max 对话已达上限，将于 {time} 恢复。请升级会员或切换其他模型继续使用。
```

伴随 `extra.update_member: true` 和 `extra.recovery_time`（毫秒时间戳）。
网关会把 `{time}` 占位符替换成可读时间，并作为 502 返回而不是静默返回空字符串。

---

## 已知限制

1. **依赖浏览器标签页常开** —— 标签关闭后页面脚本失效，排队中的任务在 120 秒后过期。
   重新打开 chat.qwen.ai 即自动恢复。
2. **access_token 15 分钟过期** —— 页面会自动续期，页面脚本每次请求都现读 localStorage，
   能自动跟随。但标签页长时间不活动则不会续期，表现为 `Token has expired`，
   此时 F5 刷新页面即可。实测直接调 `/api/v2/auths/refresh` 会被 `Invalid request header`
   拒绝，只能靠页面自身续期。
3. **每轮新建会话** —— 不复用 chat_id，上下文靠折叠 prompt，避免污染网页端历史。
   注意：每次调用都会在你的账号里留下一条 `gateway` 会话。
4. **并发** —— 页面脚本不 await 任务，支持并发，但同一账号高频请求容易触发 WAF 滑块。
5. **模型额度** —— `qwen3.8-max` 每日有上限，用尽后需换 `qwen3.7-plus` 等模型，
   或修改 `config.json` 的 `upstream.model`。
