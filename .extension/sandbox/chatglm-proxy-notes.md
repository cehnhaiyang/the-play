# chatglm.cn 本地反代协议笔记

## 1. 上游地址
- 站点: https://chatglm.cn
- 主 bundle: /assets/index-DTYqWZq0.js (build 20261216111816-0.0.1-8NJbkfDz)
- 关键 chunk: /assets/ChatList-CRML-b4V.js (请求体组装)

## 2. 两个层面的校验

### A. 网关/WAF 层签名头 (必需, 每个请求一次性)
请求头:
```
Content-Type: application/json
Accept: text/event-stream
App-Name: chatglm
X-Device-Id: <32位hex, 来自 localStorage['chatglm-deid']>
X-Request-Id: <32位uuid无横线>          # 可选
X-App-Platform: pc                      # h5/win/mac/pc
X-App-Version: 0.0.1
X-Timestamp: <见算法>
X-Nonce: <32位hex uuid>
X-Sign: md5(`${timestamp}-${nonce}-8a1317a7468aa3ad86e997d08f3f31cb`)
```

X-Timestamp 算法 (EG()):
```js
let ts = Date.now().toString();
const d = ts.split('').map(Number);
const chk = (d.reduce((a,b)=>a+b,0) - d[d.length-2]) % 10;
ts = ts.slice(0, ts.length-2) + chk + ts.slice(ts.length-1);
```
即: 用倒数第二位「改成」除它以外的各位数字之和 mod 10。

签名常量: `8a1317a7468aa3ad86e997d08f3f31cb`
签名原文: `${ts}-${nonce}-${const}` → md5 小写 hex。

### B. 用户态鉴权
- cookie `chatglm_token` (access JWT, 6天) + `chatglm_refresh_token` (refresh JWT)
- 请求头 `Authorization: Bearer <chatglm_token>`

## 3. 错误码语义
| 码 | 含义 |
|---|---|
| 40001 | 缺 X-Device-Id / X-App-Platform / X-App-Version (基础头不完整) |
| 40003 | 缺 Authorization |
| 40011 | 缺 X-Timestamp / X-Nonce / X-Sign 之一, 或签名错 |
| 40014 | nonce 重放 (同一个签名被第二次使用) |

## 4. 必需头消融结果
必需: X-Device-Id, X-App-Platform, X-App-Version, X-Timestamp, X-Nonce, X-Sign, Authorization
可省: App-Name, X-Request-Id

## 5. 对话主接口（已修正）

**必须用 `/chatglm/agent-api/chat/stream`**，不是 `assistant/stream`。

网页端分发逻辑（bundle `Ite` 表）：

```
chat_mode = main_chat / chat     -> /chatglm/agent-api/chat/stream
chat_mode = deep_thinking        -> /chatglm/backend-api/assistant/stream
chat_mode = chat_agent           -> /chatglm/agent-api/chat/stream
chat_mode = engine_agent         -> /chatglm/mainchat-api/engine/stream
其它                             -> /chatglm/agent-api/stream（400 invalid param，实测不可用）
```

**两条线落的是不同的库**（这是「会话在网页端能看到标题、点进去没内容」的根因）：

| 端点 | detail.latest_message | page_messages_v2 | v2/conversation/list 的 latest_message | 网页端打开 |
|---|---|---|---|---|
| `/chatglm/agent-api/chat/stream` | 有内容 | 有内容 | 有内容 | 正常 |
| `/chatglm/backend-api/assistant/stream` | 空 | `[]` | 空 | 只有提问，回答空 |

（网页端自己用 `deep_thinking` 模式建的会话，在 `page_messages_v2` 里同样是空的 —— 说明这不是我们的问题，是那条线的数据存在别处。）

**请求体**：

POST https://chatglm.cn/chatglm/agent-api/chat/stream
Content-Type: application/json
Accept: text/event-stream
Authorization: Bearer <token>
+ 上面的签名头

请求体 (main_chat / 通用对话):
```json
{
  "assistant_id": "65940acff94777010aa6b796",
  "conversation_id": "",          // 空=新建, 返回里有新 id
  "chat_type": "user_chat",
  "meta_data": {
    "cogview": { "rm_label_watermark": false },
    "is_test": false,
    "input_question_type": "xxxx",
    "channel": "",
    "chat_mode": "main_chat",
    "reasoning_effort": "high",
    "selected_model": "glm-5.4",
    "is_networking": false,
    "platform": "pc"
  },
  "messages": [
    { "role": "user", "content": [ { "type": "text", "text": "..." } ] }
  ]
}
```
meta_data 所有字段都可省（都测过），但保留更贴近真实客户端。

## 6. 其它流式入口 (按 chat_mode 分发)
| chat_mode | 路径 |
|---|---|
| engine_agent | /chatglm/mainchat-api/engine/stream |
| chat_agent | /chatglm/agent-api/chat/stream |
| deep_thinking | /chatglm/backend-api/assistant/stream |
| main_chat / chat | /chatglm/agent-api/chat/stream |
| 默认 | /chatglm/agent-api/stream |
继续生成: /chatglm/mainchat-api/stream/continue_stream 或 /chatglm/agent-api/stream/continue_stream
停止: /chatglm/mainchat-api/stream/stop_stream / /chatglm/agent-api/stream/stop_stream

## 7. SSE 响应格式（重要修正：增量 + 快照混在一起）

**中间帧是增量 delta，不是快照**；只有 `part.status === 'finish'` 或帧 `status === 'finish'` 的那几帧才是全文快照，
而且**会重复出现两次**（两次内容相同）。

```json
{"id":"6b23ac...","conversation_id":"6b23ac...","assistant_id":"...",
 "parts":[{"id":"..","logic_id":"..","role":"assistant","status":"init",
           "content":[{"type":"think","think":"增量的思考片段","tool_calls":{}}],
           "model":"moe_54","meta_data":{}}],
 "created_at":"...","status":"init","last_error":{},"meta_data":{...}}
```

`parts[].content[]` 的 `type` 有 `think` / `text` / `tool_calls`：
- `think` 的文本在 `c.think`；`text` 的文本在 `c.text`
- 普通对话里 `tool_calls` 恒为 `{}`（联网 / agent 模式才有实内容）

正确取法：
1. `status !== 'finish'` 的帧 → 增量，追加累积
2. `status === 'finish'` 的帧 → 全文快照，只用来校对（`快照 === 累积` 就说明没丢），**不能当增量再追加**

实测校验（一轮 63 帧，chat/stream + main_chat + max）：
增量累积 think=486 / text=366，最终快照 think=486 / text=366 → 逐字相等，`rewrites=0`。

另一轮 24 帧：增量 432 字，两个 finish 快照各 432 字，
`432 + 432 + 432 = 1296` 正好等于「无脑拼接每一帧」的长度 —— 证明快照是重复而非追加。

### 7.1 think 什么时候才有

`think` 不是每次都有，取决于 `reasoning_effort`（实测）：

| reasoning_effort | 是否出 think |
|---|---|
| `low` | 偶尔（几十字） |
| `high` | 常常没有（0 字） |
| `max` | 基本都有（上百到几千字） |

想稳定拿到思考过程，用 `glm-5.4-deep`（= reasoning_effort `max`）。

## 8. token 刷新
POST /chatglm/user-api/user/refresh
Authorization: Bearer <chatglm_refresh_token>
+ 签名头
body: {}
→ result.access_token / refresh_token

## 9. 本地网关设计建议
1. 启动时从浏览器导入 chatglm_token + chatglm_refresh_token + chatglm-deid。
2. 每个上游请求现算 X-Timestamp/X-Nonce/X-Sign（不可缓存/复用）。
3. 统一拦截 401 → 调 refresh → 换新 token → 重试原请求。
4. 对外暴露 OpenAI 兼容 /v1/chat/completions，内部把 OpenAI messages 转成
   `messages:[{role:'user',content:[{type:'text',text}]}]`，并做 SSE 快照→增量 delta 的转换。
5. conversation_id 缓存: 便于多轮 (同一 conversation_id 续接已验证成功)。

## 10. 当前实现：默认不复用会话

网关现在**每个请求都把 `conversation_id` 传空**（`upstream.reuseSession: false`），
即每次都在上游新建一条会话：

- 网页端每次都是一条干净的新会话，不会「续到旧会话里」。
- 上下文靠把 `messages`（去掉最后一条）渲染成「上下文记录」贴进 prompt
  —— 实测多轮记忆正常（问「我叫什么」能答「小明」）。
- 代价：每轮都要重发整段历史，长对话 prompt 会越来越长。
- `config.json` 里 `upstream.reuseSession: true` 或请求体 `reuse_session: true`
  可切回「历史指纹 → conversation_id 复用」的老行为（两条路都留了回归测试）。

实测：同一轮里 3 次请求拿到 3 个不同的 conversation_id，且每条的
`page_messages_v2` / `detail.latest_message` 都非空（网页端可见）。

## 11. 空闲超时（不是总时长上限）

老实现是「从发请求开始计时 `requestTimeoutMs` 一刀切」→ 模型深度思考超过 3 分钟就被判超时，
日志里明明还在不断收到 think 增量。这是错的：**超时必须从最后一次增量结束时开始算**。

现在的语义（`src/upstream.js` 的 `chatStream`）：

- 每次收到字节就 `touch()` 重置计时器（think / text 增量、甚至一块原始字节都算）
- 「等下一块数据」和「空闲计时器」用 `Promise.race` 赛跑，谁先到谁说话
- 只有连续 `idleTimeoutMs`（默认 `requestTimeoutMs` = 180000ms）一个字节都没来，才
  `timedOut = true` 并 `ac.abort()`，抛 `UpstreamError`
- 等响应头阶段也用同一个计时器（建连卡死会报「等了 N ms 还没收到响应头」）
- `finally` 里 `res.body.cancel()` 把上游连接收掉，不泄漏 socket

错误信息带诊断：

```
上游空闲超时：连续 180000ms 没有收到任何新数据（不是总时长限制，只要还在出内容就不会超时）。
已收到 42 帧，最后一帧在 180012ms 前
```

回归：`tools/verify-idle-timeout.js`（3 项）
- 一直吐增量、总时长 1100ms > 阈值 300ms → 不超时
- 中途静默 700ms、阈值 250ms → 261ms 时判超时，消息含「空闲超时」和「已收到 1 帧」
- 响应头卡死 → 200ms 报「还没收到响应头」
