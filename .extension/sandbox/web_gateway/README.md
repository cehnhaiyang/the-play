# Web Gateway

把 **chat.qwen.ai** 和 **chatglm.cn** 两家的对话接口，统一包装成一个 **OpenAI 兼容 API**。
一个端口、一套配置、一份日志，模型名决定走哪条上游：

```
                              ┌─ 模型 qwen*  → chat.qwen.ai   页内转发（浏览器标签页里的脚本发请求）
OpenAI 客户端 ──► 127.0.0.1:8790 ┤
                              └─ 模型 glm-*   → chatglm.cn     Node 直连（签名头纯算法）
```

零第三方依赖，只用 Node 内置模块。需要 Node 18+。

---

## 两条通道为什么不一样

| | chat.qwen.ai（qwen） | chatglm.cn（chatglm） |
|---|---|---|
| 谁发请求 | **浏览器页面脚本**（扩展自动注入） | 网关自己（Node `fetch`） |
| 为什么 | 阿里云 WAF 的 `bx-ua` / `bx-umidtoken` / `isg` 指纹由页面 JS SDK 在内存中生成，Node 端复现不了，纯服务端请求只会拿到 `aliyun_waf_aa` 挑战页 | 签名是纯算法（`X-Timestamp` / `X-Nonce` / `X-Sign`），Node 能自己算 |
| 鉴权 | 页面 localStorage 里的 `qwen_access_token_state`（15 分钟，页面自己续） | `data/credentials.json` 的 access + refresh token（约 6 天，网关自动续） |
| 会话 | 每次请求都新建上游会话，多轮折叠进 prompt | 默认也每次新建；可开 `reuseSession` 复用 |
| 多模态 | 只取文本段，图片丢弃 | 只支持纯文本 |

**唯一需要浏览器的是 qwen 这条**。chatglm 那条只要凭证有效就能跑，不用开标签页。

---

## 启动

双击 **`start-gateway.bat`**。它先检查 Node.js 与必需文件，然后给出菜单：

```
  ------------------------------------------------------------
    1  设置日志等级
    2  删除所有网关创建的会话
    3  启动网关
  ------------------------------------------------------------
    关闭窗口或按 Ctrl+C 退出

  请选择 [1 / 2 / 3]:
```

- **1 设置日志等级** → 改 `config.json` 的 `log.level`（控制台等级），下次启动生效。
- **2 删除所有网关创建的会话** → 列出 `data/created-conversations.json` 里网关创建的 chatglm 会话，确认后逐个从上游删掉，并同步清台账 / 会话映射。
- **3 启动网关** → 结束占用 8790 / 8787 的旧进程，前台运行 `node src/main.js`，日志持续输出；崩溃自动重启，最多 5 次。退出或崩溃后回到菜单。

菜单由 `src/cli.js` 完成（命令行也能单独用）：

```bash
node src/cli.js menu
node src/cli.js log-level show
node src/cli.js log-level set info
node src/cli.js purge --list
node src/cli.js purge
```

命令行后台启动（日志写入 `gateway.log`）：

```bash
node restart.js
```

启动首屏（实际输出）：

```
================================================================
   Web Gateway  ·  OpenAI 兼容接口
================================================================
[SYS]    监听地址    http://127.0.0.1:8790
[SYS]    默认模型    qwen3.8-max
[SYS]    健康检查    http://127.0.0.1:8790/health
[SYS]    页面脚本    由浏览器扩展注入 chat.qwen.ai 页面

[SYS] 首次使用需在 chrome://extensions 加载一次 extension 文件夹：
[SYS] 开启「开发者模式」→「加载已解压的扩展程序」→ 选 extension
[SYS] 网关与脚本的状态看工具栏的 Web Gateway 图标

[SYS] 网关已就绪（Ctrl+C 停止）
```

---

## 首次使用：两件事

### 1. 装一次浏览器扩展（qwen 通道必需）

1. 打开 `chrome://extensions`
2. 右上角开启「开发者模式」
3. 点「加载已解压的扩展程序」，选本目录下的 **`extension`** 文件夹
4. 完成。以后只要 chat.qwen.ai 标签页开着，脚本就自动注入

装好之后**再也不用粘贴任何代码**，刷新页面、重开浏览器都会自动恢复。
点工具栏的 Web Gateway 图标可以看到：网关是否在线、页面脚本是否已注入、队列与请求计数。

### 2. 填 chatglm 凭证（chatglm 通道必需）

浏览器登录 chatglm.cn 后，F12 控制台执行：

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

把输出存成 `data/credentials.json`。也可以空着先启动，再用接口灌：

```bash
curl -X POST http://127.0.0.1:8790/admin/credentials ^
  -H "Content-Type: application/json" ^
  -d "{\"deviceId\":\"...\",\"accessToken\":\"...\",\"refreshToken\":\"...\"}"
```

`accessToken` 约 6 天过期，网关到期前用 `refreshToken` 自动续期并写回文件，通常只需导出一次。

---

## 调用

```bash
# qwen（需要浏览器标签页开着）
curl http://127.0.0.1:8790/v1/chat/completions ^
  -H "Content-Type: application/json" ^
  -d "{\"model\":\"qwen3.7-plus\",\"messages\":[{\"role\":\"user\",\"content\":\"你好\"}]}"

# chatglm（不需要浏览器，只要凭证）
curl http://127.0.0.1:8790/v1/chat/completions ^
  -H "Content-Type: application/json" ^
  -d "{\"model\":\"glm-5.4\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"你好\"}]}"
```

OpenAI SDK 直接指过来即可：

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8790/v1", api_key="anything")
resp = client.chat.completions.create(
    model="glm-5.4",
    messages=[{"role": "user", "content": "你好"}],
)
```

`api_key` 随便填，除非 `config.json` 里设了 `server.apiKey`。

---

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/models` | 两家的模型合并成一张表（`owned_by` 标出是 `qwen` 还是 `chatglm`） |
| POST | `/v1/chat/completions` | 对话，支持 `stream: true/false`；按 `model` 名分发 |
| GET | `/health` | 队列、统计、模型路由、chatglm 令牌状态 |
| GET | `/admin/credentials` | 查看 chatglm 凭证状态（不含明文） |
| POST | `/admin/credentials` | 更新 chatglm 凭证 |
| POST | `/admin/refresh` | 手动刷新 chatglm 令牌 |

内部接口（qwen 页面脚本用，一般不用管）：`GET /page/client.js`、`GET /page/poll`、`POST /page/chunk`。

### 模型路由

| 模型名 | 去哪 |
|---|---|
| `qwen*`（`qwen3.8-max` / `qwen3.7-plus` / `qwen4-max` …） | qwen 通道 |
| `glm-*`（`glm-5.4` / `glm-5.3` / `glm-5.3-flash`） | chatglm 通道 |
| 其它 / 留空 | `config.json` 的 `routing.defaultProvider`（默认 `qwen`） |

chatglm 还支持模型名后缀指定思考深度：`glm-5.4-fast`（low）/ `glm-5.4`（high，默认）/ `glm-5.4-deep`（max），
也可以直接用 OpenAI 的 `reasoning_effort: low|high|max`。

> 两个通道都支持 `reasoning_content`（思考内容）。qwen 侧用 `thinking: true` /
> `enable_thinking: true` / `reasoning_effort` 打开；chatglm 侧默认就返回，传
> `include_reasoning: false` 可关掉。

---

## 配置 `config.json`

```jsonc
{
  "server": {
    "host": "127.0.0.1",
    "port": 8790,
    "extraPorts": [8787],   // 顺带监听的旧端口（原 chatglm 网关用），绑不上不影响主端口
    "apiKey": ""            // 非空则 /v1/* 与 /admin/* 要 Authorization: Bearer <apiKey>（/health 与 /page/* 豁免）
  },
  "routing": { "defaultProvider": "qwen" },
  "log": { "level": "debug", "fileLevel": "trace", "dir": "logs" },
  "data": { "dir": "data" },
  "qwen":    { "models": [...], "upstream": {...}, "page": { "pollTimeoutMs": 25000, "requestTtlMs": 120000 } },
  "chatglm": { "models": [...], "upstream": {...}, "auth": {...}, "session": { "max": 2000 } }
}
```

常改的几项：

| 字段 | 含义 |
|---|---|
| `qwen.upstream.model` | 请求没写 `model` 时 qwen 用的默认模型 |
| `qwen.upstream.thinkingEnabled` | 请求没写思考参数时，qwen 默认是否开思考 |
| `qwen.page.pollTimeoutMs` | 页面脚本长轮询挂多久（默认 25 秒） |
| `qwen.page.requestTtlMs` | 任务排队多久没人领就丢弃（默认 120 秒） |
| `chatglm.upstream.defaultModel` | chatglm 默认模型 |
| `chatglm.upstream.defaultReasoningEffort` | 默认思考深度 `low` / `high` / `max` |
| `chatglm.upstream.reuseSession` | `true` 才按历史指纹复用同一个上游会话（默认每次新建） |
| `chatglm.upstream.includeReasoning` | 默认是否输出 `reasoning_content` |
| `chatglm.upstream.requestTimeoutMs` | **空闲**超时（连续这么久没收到任何数据才判超时，不是总时长上限） |
| `server.extraPorts` | 额外监听的端口；填 `[]` 就只监听主端口 |

环境变量覆盖：`GATEWAY_PORT` / `GATEWAY_HOST` / `GATEWAY_API_KEY` / `GATEWAY_LOG_LEVEL` / `GATEWAY_EXTRA_PORTS`。

---

## 日志

一份日志两个出口：

| 位置 | 级别 | 内容 |
|---|---|---|
| `.bat` 窗口 | `log.level`（默认 `debug`） | 实时交互日志，带颜色 |
| `logs/gateway-YYYYMMDD-HHMMSS.log` | `log.fileLevel`（默认 `trace`） | 全量落盘，含每一帧 SSE 原文 |

标签：

| 标签 | 颜色 | 含义 |
|---|---|---|
| `[SYS]` | 青 | 启动信息、30 秒心跳 |
| `[PAGE]` | 紫 | 页面脚本连上来了 |
| `[REQ]` | 白 | 收到客户端请求（模型、流式、走哪条通道） |
| `[JOB]` | 青 | 页面领取任务、帧回传结束（qwen） |
| `[ OK]` | 绿 | qwen 任务完成（耗时、字数、tokens） |
| `[WRN]` | 黄 | 提醒 |
| `[ERR]` | 红 | 上游报错、凭证过期 |
| `r0001` | 灰 | chatglm 侧的请求编号，同一请求的所有日志共用 |

样例（qwen）：

```
09:37:59.009 [REQ] 模型 qwen3.7-plus · 非流式 · 1 条消息 → 16 字 · 走 qwen
09:37:59.011 [JOB] 页面领取 job_1_1pvhnb · 模型 qwen3.7-plus · 提示词 16 字
09:38:03.206 [JOB] job_1_1pvhnb 回传结束，共 5 帧
09:38:03.207 [ OK] job_1_1pvhnb 完成（4197ms）· 回答 1 字 · tokens 1006
```

样例（chatglm）：

```
r0003 [REQ] 模型 glm-5.4 · 流式 · 1 条消息 · 走 chatglm
r0003 模型解析: 请求="glm-5.4" → 上游 glm-5.4 / reasoning_effort=high / stream=true
r0003 → upstream POST https://chatglm.cn/chatglm/agent-api/chat/stream
r0003   #001 帧 status=init parts=1 增量=text+2 [快照]
r0003 上游完成：2 帧，模型内部代号=moe_54，conversation_id=6b23b492…，think=0字，正文=2字
r0003 ✔ 流式响应已结束，总用时 1180ms
```

心跳（每 30 秒）：

```
[ SYS] 心跳 · 排队 0 · 进行中 0 · 请求 1（成功 1 / 失败 0）· 累计 5 帧
```

凭证过期会给出可操作提示：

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
| 脚本是否已注入 | 扩展弹窗 | 页面主上下文里有没有 `window.__qwenPage` |
| 页面是否在领任务 | 网关 | 只记录轮询事实，不打在线/离线判定 |

网关重启后记不住「上一次谁连过」，所以 `/health` 只返回 `queue`、`stats`、`model`、路由与 chatglm 令牌状态，不含页面在线状态。

---

## 协议要点（页内实测）

### qwen

- 建会话 `POST /api/v2/chats/new`，body 含 `title:"gateway"`、`models:[model]`、`chat_mode:"normal"`、`chat_type:"t2t"`、`timestamp`、`project_id:""`，返回 `data.id`。
- 对话 `POST /api/v2/chat/completions?chat_id=<id>`，关键字段 `stream:true, version:"2.1", incremental_output:true, chat_id, chat_mode, model, timestamp`。
- 必需头：`Authorization: Bearer <token>`、`Version: 0.3.67`、`source: web`、`Accept: application/json`、`X-Request-Id`、`Timezone`。`bx-*` 由页面 SDK 自动附加，**不要手写**。
- **上游只接受单条 message**，多条返回 `Invalid input too many messages.` → 多轮折叠进单条 content（`buildPrompt()`）。
- 思考模式必须同时设 `thinking_enabled: true` 和 `thinking_format: "summary"`，否则没有 `thinking_summary` 帧。
- SSE：`phase=thinking_summary` 的 `extra.summary_thought.content` 是**全文快照**（取最长者再 diff），`phase=answer` 的 `content` 是**真增量**。
- 额度用尽也是 `phase=answer` + `status=finished`，但 content 非空（`Qwen3.8-Max 对话已达上限，将于 {time} 恢复…`），网关替换 `{time}` 后当 502 返回。

### chatglm

- 端点 `/chatglm/agent-api/chat/stream`（**不是** `/chatglm/backend-api/assistant/stream` —— 后者的会话在网页端能看到标题、点进去没有内容）。
- 签名头每次请求重新生成：`X-Timestamp`（毫秒时间戳倒数第二位换成其余各位之和 mod 10）、`X-Nonce`（去横线 uuid v4）、`X-Sign = md5(ts-nonce-8a1317a7468aa3ad86e997d08f3f31cb)`；缺 / 重放分别报 40001 / 40011 / 40014。
- 上游只认最后一条 user 消息 + `conversation_id`；`system` 被无视 → 网关把 system 与历史注入 prompt。
- SSE 里增量与快照混在一起：`status=init` 是增量，`status=finish` 是全文快照且重复两次 → delta 逐帧下发，快照只用于校对。
- 刷新令牌 `POST /chatglm/user-api/user/refresh`，body `{}`，同一套签名头。
- 删会话 `DELETE /chatglm/agent-api/conversation/delete`，body `{"conversation_ids":[...]}`，对不存在的 id 也返回 `status:0`。

---

## 目录结构

```
web_gateway\
├─ start-gateway.bat            双击启动
├─ restart.js                   后台启动（日志写 gateway.log）
├─ config.json                  一份配置管两条通道
├─ package.json
├─ README.md
├─ extension\                   浏览器扩展（只服务 qwen 通道）
│   ├─ manifest.json
│   ├─ content.js               注入 chat.qwen.ai 页面：领任务 / 发请求 / 回传帧
│   ├─ popup.html / popup.js    弹窗：探测网关在线 + 脚本是否注入
│   └─ icons\
├─ data\
│   ├─ credentials.json         chatglm 凭证
│   ├─ sessions.json            chatglm 会话映射（自动维护）
│   └─ created-conversations.json   chatglm 会话台账（自动维护）
├─ logs\                        全量交互日志
└─ src\
    ├─ main.js                  入口（首屏 / 心跳 / 优雅退出）
    ├─ cli.js                   菜单与离线工具（日志等级 / 删会话）
    ├─ gateway.js               统一路由：按模型名分发 + /health + /admin
    ├─ config.js                配置与默认值
    ├─ logger.js                双通道日志
    ├─ http.js                  CORS / 读体 / JSON / 错误体
    └─ providers\
        ├─ qwen\
        │   ├─ index.js         任务派发、流式/非流式响应、错误翻译
        │   └─ relay.js         任务队列 + 上游帧解析 + buildPrompt
        └─ chatglm\
            ├─ index.js         对话主流程（会话复用、台账）
            ├─ models.js        模型名 → 上游模型 + reasoning_effort
            ├─ upstream.js      上游客户端（签名、重试、流读取、删会话）
            ├─ auth.js          令牌管理 + 自动刷新
            ├─ sign.js          WAF 签名
            ├─ sse.js           SSE 解析 + 增量累积
            ├─ translate.js     OpenAI ⇄ 上游协议转换
            ├─ session.js       会话映射
            └─ created.js       会话台账
```

---

## 已知限制

- **qwen 通道依赖浏览器标签页常开**；标签关了，排队任务 120 秒后过期。重开 chat.qwen.ai 即自动恢复。
- **qwen 的 `access_token` 15 分钟过期**，靠页面自身续期；标签页长时间不活动会表现为 `Token has expired`，F5 一下即可。
- **两个通道每次请求都会在对应账号下留一条新会话**（除非 chatglm 开 `reuseSession`）。qwen 侧固定标题 `gateway`。
- **只支持纯文本**：`image_url` 等多模态输入会被丢弃。
- **`tool_calls` 不转发**（普通对话里该字段恒为 `{}`）。
- `chatglm.upstream.networkSearch` 可开联网，但网关不解析引用块。
- 只监听 `127.0.0.1`；要对外暴露请自己加反代并设 `server.apiKey`。
- 兼容端口 8787 只是方便老客户端，绑不上（被占用）只打一条 `[WRN]`，不影响 8790。

---

## 自检

```bash
node --check src/main.js          # 语法
node --check src/cli.js           # 菜单语法
node -e "require('./src/gateway')"  # 模块能加载
```

启动后：

```bash
curl http://127.0.0.1:8790/health
curl http://127.0.0.1:8790/v1/models
```
