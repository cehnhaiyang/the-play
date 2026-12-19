# 智谱清言本地网关

把 https://chatglm.cn 的对话接口包装成 **OpenAI 兼容 API**，通过一个 `.bat` 一键启动，
启动后常显命令行窗口，**命令行和日志文件里都保留完整交互日志**。

零第三方依赖，只用 Node 内置模块（`node:http` / `node:crypto` / `node:fs`）。需要 Node 18+。

---

## 快速开始

```
1. 安装 Node.js 18+                     https://nodejs.org/
2. 把凭证填进 data\credentials.json      （见下方「第 1 步」）
3. 双击 start-gateway.bat
4. 在菜单里选 [3] 启动网关
```

启动后是一个常显的命令行菜单，**不会直接连网关**：

```
────────────────────────────────────────────────────────────────────
  智谱清言本地网关 · 主菜单
────────────────────────────────────────────────────────────────────
  当前日志等级 : debug   （命令行实时输出；文件始终 trace）
  监听地址     : http://127.0.0.1:8787

  [1] 设置日志等级
  [2] 删除网页端通过该网关创建的所有会话
  [3] 启动网关
  [0] 退出
────────────────────────────────────────────────────────────────────
  请选择 [0-3]:
```

窗口不会自动关闭，退出时停在 `pause`，方便回看日志。

---

## 菜单三个选项

### [1] 设置日志等级

列出五档，选完立刻生效，并且**写回 `config.json`**，下次启动仍然保持：

| 档位 | 命令行显示什么 |
|---|---|
| `trace` | 最详细，连每一帧 SSE 原文都打印 |
| `debug` | 帧摘要 + 请求过程（默认） |
| `info` | 只打关键步骤 |
| `warn` | 只打警告和错误 |
| `error` | 只打错误 |

> 这里改的是**命令行**级别。**写文件始终是 trace**，不受影响 —— 所以即使把命令行调到 `error`，
> `logs\` 里仍然是全量交互日志。

### [2] 删除网页端通过该网关创建的所有会话

网关每新建一个上游 `conversation_id` 都会记进台账 `data\created-conversations.json`，
这个选项就是按台账把这些会话从 chatglm.cn 网页端删掉。

流程：

1. 列出所有会话（**标题直接从上游取**，所以你在网页端看到什么标题，这里就显示什么）
2. 顺带标出哪些「上游已不存在」（比如你在网页端手动删过了）
3. 要你输入 `y` 确认，其它任意键取消
4. 删除：`DELETE /chatglm/agent-api/conversation/delete`，`{"conversation_ids":[...]}`，每批 50 个
5. 本地记录同步清理（台账 + `sessions.json` 映射）

```
  共 6 个会话：
  [ 1] 6b23bac7e95d…  2026-12-17 18:34  「用户要求回复可用」
  [ 2] 6b23bb0f246b…  2026-12-17 18:36  「比较数字大小」
  ...

  确认删除以上所有会话？输入 y 确认，其它任意键取消: y
  · 已删除 6/6
  删除完成：成功 6 个，失败 0 个
  本地台账清掉 2 条，会话映射清掉 7 条
```

只删「通过本网关创建的」会话，你自己在网页端聊的不会动。

### [3] 启动网关

启动后进入运行态，**停止方式两个**：按 `Ctrl+C`，或输入 `q` 回车。
停下后回到主菜单，可以接着改配置或删会话。

> 为什么有 `q`：Windows 下外部进程没法给 Node 投递 `SIGINT`，
> 而且 TTY 里有时也不方便按 `Ctrl+C`，所以两条路都留。

---

## 命令行参数

```
node src\main.js            显示菜单（bat 用的就是这个）
node src\main.js --serve    跳过菜单，直接起网关（脚本 / 测试用）
```

---

## 第 1 步：导出凭证

浏览器登录 chatglm.cn 后，按 F12 打开控制台，执行：

```js
(() => {
  const get = n => (document.cookie.match(new RegExp(n + '=([^;]+)')) || [])[1] || '';
  const cred = {
    deviceId:     localStorage.getItem('chatglm-deid') || '',
    accessToken:  get('chatglm_token'),
    refreshToken: get('chatglm_refresh_token'),
  };
  console.log(JSON.stringify(cred, null, 2));
  return cred;
})()
```

把输出的 JSON 存成 `data\credentials.json`。

也可以先空着直接启动，然后用接口灌进去：

```bash
curl -X POST http://127.0.0.1:8787/admin/credentials ^
  -H "Content-Type: application/json" ^
  -d "{\"deviceId\":\"...\",\"accessToken\":\"...\",\"refreshToken\":\"...\"}"
```

**`accessToken` 会过期（约 6 天）。** 过期前网关会用 `refreshToken` 自动续期，
续期结果会写回 `data\credentials.json`，所以通常只需导出一次。

---

## 第 2 步：调用

### 流式（推荐，行为和 OpenAI 一致）

```bash
curl -N http://127.0.0.1:8787/v1/chat/completions ^
  -H "Content-Type: application/json" ^
  -d "{\"model\":\"glm-5.4\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"你好\"}]}"
```

### 非流式

```bash
curl http://127.0.0.1:8787/v1/chat/completions ^
  -H "Content-Type: application/json" ^
  -d "{\"model\":\"glm-5.4\",\"stream\":false,\"messages\":[{\"role\":\"user\",\"content\":\"你好\"}]}"
```

### 直接对接 OpenAI SDK

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="anything")
resp = client.chat.completions.create(
    model="glm-5.4",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)
```

`api_key` 随便填，除非你在 `config.json` 里设了 `server.apiKey`。

---

## 接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/chat/completions` | 对话，支持 `stream` |
| GET | `/v1/models` | 可用模型列表 |
| GET | `/health` | 健康检查 + 令牌状态 |
| GET | `/admin/credentials` | 查看当前凭证状态（不含明文） |
| POST | `/admin/credentials` | 更新凭证 |
| POST | `/admin/refresh` | 手动触发令牌刷新 |

---

## 模型与思考深度

实测上游可用的模型（来自 `/chatglm/agent-api/operation/detail?tag=available_models_v2`）：

| 模型 id | 显示名 |
|---|---|
| `glm-5.4` | GLM-5.4 |
| `glm-5.3` | GLM-5.3 |
| `glm-5.3-flash` | GLM-5.3-Flash |

`reasoning_effort` 三档：`low`（快速）/ `high`（深度）/ `max`（极致推理）。

两种指定方式，同时给出时以显式参数为准：

```
模型名后缀                 等价于
glm-5.4-fast   ──────────→  reasoning_effort = low
glm-5.4        ──────────→  reasoning_effort = high（默认）
glm-5.4-deep   ──────────→  reasoning_effort = max

{"model":"glm-5.4", "reasoning_effort":"low"}      // 显式指定
```

**思考内容**：上游 `think` 内容**默认**就会作为 `delta.reasoning_content` 输出
（DeepSeek 风格，多数客户端认这个字段），不需要额外参数。想关掉就传
`"include_reasoning": false`，或者把 `config.json` 的 `upstream.includeReasoning` 设为 `false`。

> 注意：上游只在模型真的「想」的时候才发 think。简单问题（比如「9.11 和 9.9 哪个大」）
> 即使 `max` 也可能完全没有 think，`reasoning_content` 就是空的，这不是网关的问题。
> 实测 `reasoning_effort=high` 经常不出 think、`max` 基本都有；
> 想稳定拿到思考过程就用 `-deep` / `reasoning_effort: "max"`。

---

## 会话 / 多轮

上游有个硬限制，网关已经处理掉了：

> `/chatglm/agent-api/chat/stream` 只认 **`messages` 里的最后一条 user 消息**
> 和 `conversation_id` 指向的服务端历史。把完整历史塞进 `messages` 是不生效的，
> `system` 角色也完全被无视。

**端点选择（重要）**：网关走 `/chatglm/agent-api/chat/stream`，
不是 `/chatglm/backend-api/assistant/stream`。

原因：两条线落的**不是同一个库**。用 `assistant/stream` 建的会话，网页端能列出来（有标题），
但点进去是空的 —— `page_messages_v2` / `detail.latest_message` / 列表里的 `latest_message`
全部为空（网页端自己 `deep_thinking` 模式建的会话也是同样的空）。
换成 `chat/stream` 后，网页端能正常看到完整的问答内容。

`config.json` 里 `upstream.chatPath` 可改（默认 `/chatglm/agent-api/chat/stream`）。

所以网关自己做会话管理。**默认每次请求都新建一个上游会话**（`conversation_id` 传空），
上下文完全靠把历史贴进 prompt：

1. 每个请求 `conversation_id` 都是空字符串 → 上游一定新建一条会话，
   网页端每次都出现一条干干净净的新会话，不会出现「续到旧会话里」。
2. 历史（`messages` 去掉最后一条）会被渲染成「上下文记录」贴到 prompt 前面（实测有效，
   多轮记忆正常）。
3. `system` 消息会被拼到 prompt 最前面（因为上游不认 system 角色）。

所以按正常 OpenAI 用法把完整历史传进来就行，**不需要手动管 `conversation_id`**。

> 注意代价：历史是靠 prompt 文本传递的，所以每一轮都会把整段历史重发一遍。
> 会话很长时 prompt 会越来越长（上游的 token 上限由它自己决定）。

### 想回到「复用同一个上游会话」？

两种方式，效果相同：

```jsonc
// 1) config.json 全局打开（老行为：用历史指纹去 data\sessions.json 里找 conversation_id 复用）
{ "upstream": { "reuseSession": true } }

// 2) 单次请求指定（优先级高于配置）
{"model":"glm-5.4", "reuse_session": true,  "messages":[...]}
{"model":"glm-5.4", "reuse_session": false, "messages":[...]}   // 强制新建
```

复用模式下还有一个显式绑定开关（给不同用户隔离用）：

```json
{"model":"glm-5.4", "session_id":"user-42", "reuse_session":true, "messages":[...]}
```

---

## 配置

`config.json`：

```json
{
  "server": {
    "host": "127.0.0.1",
    "port": 8787,
    "apiKey": ""
  },
  "upstream": {
    "defaultModel": "glm-5.4",
    "defaultReasoningEffort": "high",
    "chatPath": "/chatglm/agent-api/chat/stream",
    "networkSearch": false,
    "injectSystem": true,
    "injectHistory": true,
    "reuseSession": false,
    "includeReasoning": true,
    "requestTimeoutMs": 180000
  },
  "log": {
    "level": "debug",
    "fileLevel": "trace",
    "dir": "logs"
  }
}
```

各字段含义：

- `server.apiKey` — 非空则要求 `Authorization: Bearer <apiKey>`（网关自身的鉴权）
- `upstream.chatPath` — 上游对话端点（默认 `/chatglm/agent-api/chat/stream`）
- `upstream.networkSearch` — 联网搜索（`is_networking`）
- `upstream.injectSystem` — 把 `system` 消息拼到 prompt 前
- `upstream.injectHistory` — 新会话时把历史贴进 prompt
- `upstream.reuseSession` — 是否复用已有上游会话；**默认 `false` = 每次请求都新建**
  （上下文靠 `injectHistory`）。设为 `true` 则回到「历史指纹 → conversation_id」复用；
  单次请求可用 `reuse_session: true/false` 覆盖
- `upstream.includeReasoning` — 默认是否输出 `reasoning_content`（默认 `true`）
- `log.level` — 控制台级别；`log.fileLevel` — 文件级别（`trace` = 每一帧 SSE 原文都落盘）

环境变量也能覆盖：`CHATGLM_PORT` / `CHATGLM_HOST` / `CHATGLM_API_KEY` /
`CHATGLM_LOG_LEVEL` / `CHATGLM_UPSTREAM_BASE`。

`start-gateway.bat` 不再设置 `CHATGLM_LOG_LEVEL` —— 日志等级改由菜单 `[1]` 写入
`config.json`，环境变量会盖掉菜单的选择，所以留空让 `config.json` 说了算。

---

## 日志

两份输出：

| 位置 | 级别 | 内容 |
|---|---|---|
| 命令行窗口 | 菜单 `[1]` 设置（默认 `debug`） | 实时交互日志 |
| `logs\gateway-YYYYMMDD-HHMMSS.log` | `trace`（固定） | 全量落盘，含每一帧 SSE 原文 |

每个请求有编号 `r0001`，同一请求的所有日志共用这个前缀，方便追踪：

```
[r0003] ▶ POST /v1/chat/completions  from 127.0.0.1
[r0003] 模型解析: 请求="glm-5.4-fast" → 上游 glm-5.4 / reasoning_effort=low / stream=true
[r0003] 收到 1 条消息: user(9字)
[r0003] 每次请求都新建会话（reuseSession=false）→ conversation_id 留空，历史将注入 prompt
[r0003] 最终 prompt（9 字）：只回复两个字：测试
[r0003] → upstream POST https://chatglm.cn/chatglm/agent-api/chat/stream
[r0003]   请求头 {...签名已脱敏...}
[r0003]   请求体 {...}
[r0003] ← 200 text/event-stream; charset=utf-8
[r0003]   #001 ← {...原始 SSE 帧...}
[r0003]   #001 帧 status=init parts=1 增量=text+2 [快照]
[r0003] 上游完成：2 帧，模型内部代号=moe_54，conversation_id=6b23b492...，think=0字，正文=2字
[r0003] ✔ 流式响应已结束，总用时 1180ms
```

**敏感信息已脱敏**：`Authorization` / `X-Sign` / `X-Nonce` 在日志里都是
`eyJhb…KLPM(len=370)` 这种形式，不会把明文写进日志文件。

---

## 逆向出来的协议要点

### 1. WAF 签名头（每个请求一次性）

```js
// X-Timestamp：把毫秒时间戳的「倒数第二位」换成「其余各位数字之和 mod 10」
let ts = Date.now().toString();
const d = ts.split('').map(Number);
const chk = (d.reduce((a, b) => a + b, 0) - d[d.length - 2]) % 10;
ts = ts.slice(0, ts.length - 2) + chk + ts.slice(-1);

// X-Nonce：32 位十六进制（去横线的 uuid v4）
// X-Sign ：md5(`${ts}-${nonce}-8a1317a7468aa3ad86e997d08f3f31cb`)
```

必需头与缺失后果（逐项删过）：

| 头 | 缺失 |
|---|---|
| `X-Device-Id` | 40001 |
| `X-App-Platform` / `X-App-Version` | 40001 |
| `X-Timestamp` / `X-Nonce` / `X-Sign` | 40011 |
| `Authorization: Bearer` | 40003 |
| 签名重复使用 | **40014**（nonce 防重放） |

`App-Name`、`X-Request-Id` 可省；`X-Device-Id` 不与令牌绑定（随机值也行）；
平台值和版本号不校验。

### 2. 上游 SSE：增量 + 快照混在一起

这是最容易写错的地方：

- `part.status === 'init'` 且帧 `status === 'init'` → `content` 是**增量**，要累积
- `part.status === 'finish'` 或帧 `status === 'finish'` → `content` 是**全文快照**，且**会重复出现两次**

实测校验：某轮 24 帧，中间增量拼接 432 字，两个 finish 帧各 432 字，
`432 + 432 + 432 = 1296` 正好等于「无脑拼接每一帧」的长度 —— 证明快照是重复而非追加。

所以正确做法是：**delta 逐帧下发，finish 快照只用来校对全文**。

`think` 与 `text` 各自独立累积，互不干扰。

### 3. 两个对话端点不是同一个库

```
/chatglm/agent-api/chat/stream               网页端普通对话（chat_mode=main_chat）
/chatglm/backend-api/assistant/stream        网页端深度思考（chat_mode=deep_thinking）
```

用 `assistant/stream` 建的会话：

- `conversation/detail` → 有标题，但 `latest_message.content` 为空
- `conversation/page_messages_v2` → `list: []`
- `v2/conversation/list` → 能列出来，但 `latest_message.content` 为空
- 网页端 `/chat/general/<id>` → 只显示用户问的那句，回答是空的

用 `chat/stream` 建的会话：以上全部正常。所以网关改用 `chat/stream`。

### 4. 令牌刷新

```
POST /chatglm/user-api/user/refresh
Authorization: Bearer <chatglm_refresh_token>
+ 同一套签名头
body: {}
→ {status:0, result:{user_id, access_token, refresh_token}}
```

网关在令牌距过期 5 分钟内自动刷新；上游返回 40003 / 40102 时也会刷新后重试一次。

### 5. 删除会话（菜单 [2] 用）

```
DELETE /chatglm/agent-api/conversation/delete
body: {"conversation_ids":["6b23bac7...","6b23bb0f..."]}
→ {status:0, message:"success", result:null}
```

宽容：id 不存在、空数组都返回 `status:0`，所以批量删不用先确认哪些还在。

标题从这两个接口取：

```
GET /chatglm/agent-api/v2/conversation/list?page=1&page_size=30&query_mode=   → result.conversation_list[].title
GET /chatglm/agent-api/conversation/detail?conversation_id=<id>              → result.title（会话已删则 result:null）
```

前者一次 30 条适合批量，后者逐个查更准、还能当「会话是否还存在」的判断，所以两个都用：
先翻列表，剩下的逐个 detail 兜底。

---

## 目录结构

```
chatglm-gateway\
├─ start-gateway.bat        双击启动（常显命令行 + 保留日志）
├─ config.json              配置（日志等级由菜单 [1] 写回这里）
├─ package.json
├─ README.md
├─ data\
│   ├─ credentials.json     凭证（deviceId / accessToken / refreshToken）
│   ├─ sessions.json        会话映射（自动维护）
│   └─ created-conversations.json   通过网关创建的会话台账（菜单 [2] 用）
├─ logs\                    全量交互日志
├─ src\
│   ├─ main.js              入口（菜单 / --serve）
│   ├─ menu.js              控制台菜单（三个选项）
│   ├─ app.js               运行期组装（日志 + 鉴权 + 网关）
│   ├─ server.js            HTTP 服务 / SSE 双向转发
│   ├─ upstream.js          上游客户端（签名、重试、流读取、删会话）
│   ├─ sign.js              WAF 签名（X-Timestamp / X-Nonce / X-Sign）
│   ├─ auth.js              令牌管理 + 自动刷新
│   ├─ session.js           会话映射
│   ├─ created.js           会话台账
│   ├─ translate.js         OpenAI ⇄ 上游协议转换
│   ├─ sse.js               SSE 解析 + 增量累积器
│   ├─ config.js            配置与模型解析
│   └─ logger.js            双通道日志
└─ tools\
    ├─ lint.js              语法 / 导出检查
    ├─ self-test.js         离线自检
    ├─ e2e-test.js          端到端冒烟（自动用 --serve）
    ├─ menu-test.js         菜单渲染 + 日志等级写回
    ├─ menu-serve-test.js   菜单 [3] 启动网关全流程
    ├─ menu-delete-test.js  菜单 [2] 删会话（取消 / 确认）
    ├─ menu-ghost-test.js   「上游已不存在」的会话识别
    ├─ verify-advanced.js   多轮记忆（默认每轮新建）+ 深度思考通道
    ├─ verify-fix.js        回归：思考默认返回 + 会话在网页端有内容
    ├─ verify-reuse-opt.js  reuse_session:true 时仍能复用同一会话
    ├─ cleanup-old-endpoint.js  清掉旧端点（assistant/stream）留下的会话映射
    └─ make-bat.js          重新生成 bat
```

---

## 自检

```bash
node tools/lint.js                 # 语法 + 模块导出
node tools/self-test.js            # 离线：签名、SSE 累积、协议转换、会话映射
node tools/self-test.js --live     # 额外跑一次真实上游对话
node tools/e2e-test.js             # 端到端（自动用 --serve）
node tools/menu-test.js            # 菜单渲染 / 日志等级
node tools/menu-serve-test.js      # 菜单启动网关
node tools/menu-delete-test.js     # 菜单删会话
node tools/verify-fix.js           # 回归：思考默认返回 + 会话网页端可见
node tools/verify-idle-timeout.js  # 空闲超时：思考再久也不误判
node tools/verify-advanced.js      # 多轮记忆（默认每轮新建）+ 思考通道
node tools/verify-reuse-opt.js     # reuse_session:true 时复用同一会话
node tools/regress.js              # 一次跑完全套
```

---

## 已知限制

- **只支持纯文本**。`image_url` 等多模态输入会被丢弃（上游这条链路不吃）。
- **`tool_calls` 不转发**。普通对话里该字段恒为 `{}`；联网 / agent 模式才有实内容。
- **`is_networking`（联网搜索）默认关闭**，可在 config.json 打开，但返回结构里带
  引用块，网关目前不解析引用。
- 网关只在本机 `127.0.0.1` 监听。要对外暴露请自己加反代 + 设 `server.apiKey`。
- `conversation_id` 由上游维护上下文，网关不做裁剪。超长对话的 token 上限由上游决定。
- **默认每次请求都会在网页端多出一条新会话**（`reuseSession: false`）。
  想少一些会话就把它设成 `true`，或单次请求传 `reuse_session: true`。
  代价是：不复用时每轮都要把整段历史重发一次。
- **菜单 [2] 只认台账里的会话**。如果你手动清了 `data\created-conversations.json`，
  网关就不知道自己建过哪些会话了（`sessions.json` 里的映射还能救回一部分）。
  台账在每次新建会话时自动追加，不需要你管。
要你管。
ted-conversations.json`，
  网关就不知道自己建过哪些会话了（`sessions.json` 里的映射还能救回一部分）。
  台账在每次新建会话时自动追加，不需要你管。
�每次新建会话时自动追加，不需要你管。
