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

## 5. 对话主接口
POST https://chatglm.cn/chatglm/backend-api/assistant/stream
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

## 7. SSE 响应格式
每个 `data: {...}` 是一条**完整快照**（不是增量），最后一块 status=finish。
```json
{"id":"6b23ac...","conversation_id":"6b23ac...","assistant_id":"...",
 "parts":[{"id":"..","logic_id":"..","role":"assistant","status":"finish",
           "content":[{"type":"text","text":"2"}],"model":"moe_54","meta_data":{}}],
 "created_at":"2026-12-17 17:35:26","status":"finish","last_error":{},"meta_data":{...}}
```
取文本: 取最后一个 status=finish 的 data，拼 parts[].content[].text。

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
