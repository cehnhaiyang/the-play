# Gemini Gateway · 用浏览器登录态把 Gemini 网页版变成 OpenAI 兼容 API

> 一句话：**不填 API Key、不花钱，借你自己已登录的 Gemini 网页，把一个本地 HTTP 服务变成 `/v1/chat/completions` 接口。**
> 标签页可以在后台、可以最小化。任意 OpenAI 客户端（NextChat、LobeChat、各种 SDK）把 `base_url` 指过来就能用。

---

## 为什么做这个

Gemini 官方 API 要 API Key、要计费；而网页版本质上也是同一批模型，只是入口在浏览器里。
本项目把「网页端能做的事」包成一层标准的 OpenAI 接口——**凭证就是你浏览器里的登录 cookie**，
不额外引入任何密钥，也不依赖第三方中转。

## 它长什么样

```
你的客户端 / SDK
      │  POST /v1/chat/completions   (OpenAI 格式)
      ▼
 gemini/relay.js        ← 本地 Node 服务(8787 起)，零依赖，无凭据
      │  长轮询下发任务
      ▼
 浏览器扩展 (bridge.js 隔离世界 + page.js 主世界)
      │  复用页面登录态，直接请求 Gemini 数据面
      ▼
 gemini.google.com  (StreamGenerate 接口)
```

四个部件，职责清清楚楚：

| 组件 | 位置 | 作用 |
|---|---|---|
| **relay.js** | 本地 Node 进程 | 对外的 HTTP 服务：接收 OpenAI 请求、排队、长轮询分发给扩展、把结果回成 OpenAI 应答 |
| **bridge.js** | 扩展·内容脚本（隔离世界） | 与本地 relay 长轮询通信；不受页面 CSP 限制（唯一能连 127.0.0.1 的层） |
| **page.js** | 扩展·内容脚本（主世界） | 真正干活：拿 `at`(CSRF)、构造并发送 StreamGenerate 请求、解析流式响应 |
| **background.js** | 扩展·Service Worker | 只负责「带登录态跨源取视频」（host_permissions 才能带 HttpOnly cookie） |

## 核心特性

- **OpenAI 兼容**：`POST /v1/chat/completions`（chat）、`/v1/images/generations`（出图）、`/v1/video`（出视频）等。`base_url` 直接指 `http://127.0.0.1:8787/v1` 即可。
- **后台可用，不用挂着前台**：发送走「直连数据面」，与标签页 `visibilityState` 无关，最小化也行。只需 Gemini 页面**加载完成**（能取到 `at`）。
- **多语言无关的判断**：全部判据基于结构属性（`data-test-id` / `data-mode-id` / `role` / 图标名 `data-mat-icon-name` / jslog 里的 `BardVeMetadataKey`），中文、英文、日文界面都不会失效。
- **零依赖、零密钥**：relay.js 只用 Node 内置模块；凭证靠浏览器登录态自动携带。
- **端口自适应**：relay 默认 8787，被占用自动顺延 8788/8789/8790，扩展自动探测。

## 支持的模型

请求体的 `model` 只认这 4 个名字（都落到官方「基础」档，不会误进付费 PLUS/ADVANCED 档）。免费账号里 `auto` 与 `flash-lite` 是同一个底层档：

| `model` | 底层 modeId | 底层家族 | 免费账号 |
|---|---|---|---|
| `auto`（默认） | `cf41b0e0dd7d53e5` | flash-lite | ✅ 可用（唯一可选档） |
| `flash-lite` | `cf41b0e0dd7d53e5` | flash-lite | ✅ 与 auto 同档 |
| `flash` | `fbb127bbb056c959` | flash | ⚠️ 需付费，免费账号会被服务端兜底 |
| `pro` | `9d8ca3786ebdfbea` | pro | ⚠️ 需付费，免费账号会被服务端兜底 |

> 别名（`gemini-flash` / `gemini-pro` / `gemini-flash-lite`）与原始 16 位 id 也能识别，其余值回落到 `auto`。
> `flash` / `pro` 的 id 已内置，付费账号可直接用；免费账号调用会退回自动档或报错，属套餐限制。

## 快速开始

1. **启动 relay**（Node 18+）：
   ```bash
   node gemini/relay.js
   ```
2. **加载扩展**：`chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→ 选 `gemini/gemini-relay-extension`。
3. **登录并打开** `https://gemini.google.com/app`，等页面加载完成即可（标签页可在后台）。
4. **自检**：浏览器访问 `http://127.0.0.1:8787/doctor`，返回 `ready:true` 即通。
5. **调用**：
   ```bash
   curl http://127.0.0.1:8787/v1/chat/completions \
     -H 'content-type: application/json' \
     -d '{"model":"auto","messages":[{"role":"user","content":"你好"}]}'
   ```

## 接口一览

| 路径 | 说明 |
|---|---|
| `POST /v1/chat/completions` | OpenAI 兼容对话，支持 `stream` |
| `POST /v1/images/generations` | 出图，返回 `data[].url` |
| `POST /v1/video` | 提交视频生成（异步，成品需事后回捞） |
| `GET /videos?conv=<id>` | 回捞会话里的视频直链（只读，可反复查） |
| `GET /download?conv=<id>` | 借扩展 worker 带登录态下载视频到本地 |
| `GET /doctor` | 自检：relay / 扩展 / 构建号是否对齐 |
| `GET /status` | 代理在线状态、构建号、队列长度 |

## 工作原理（关键点）

### 1) 为什么要走浏览器扩展
页面控制台里的脚本受 Gemini 的 CSP `connect-src` 白名单管辖，连 `127.0.0.1` 会被直接拒绝。
扩展的内容脚本运行在隔离世界，不受页面 CSP 约束，是唯一能连本地 relay 的通道。

### 2) 为什么用长轮询而不是 SSE
扩展侧在 MV3 下没有稳定的 `EventSource`；长轮询无连接状态、断线自愈，页面刷新后能自动恢复。

### 3) 发送怎么做到「不靠前台」
早期版本是「模拟点击页面上的发送按钮」。实测当标签页 `hidden` 时，Angular 的发送链路不会被驱动
（事件能到按钮，但网络层 0 请求，动画帧也停摆），后台根本发不出去。

现在的做法（`page.js` 的 `directGenerate()`）：**直接 POST 页面的数据面接口**，鉴权只靠
页面登录 cookie（自动带）+ `at`（`SNlM0e`，CSRF），与可见性完全无关，纯后台 HTTP。

请求要点：
- 端点：`/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?hl=&_reqid=&rt=c&bl=&f.sid=`
- body：`at=<SNlM0e>&f.req=<JSON([null, JSON(inner81)])>`
- **必须带模型选择头 `x-goog-ext-525001261-jspb`**，缺它会直接 400。形如
  `[1,null,null,null,"<modeId>",null,null,0,[4,5,6,8],null,null,<capTail>,null,null,<modelNum>,<streamFlag>,<sessionid>]`
- 响应解析：正文在 `payload[26]`（叶子拼接）、实际模型在 `payload[42]`、会话 id 在 `payload[1][0]`。
- 思考在 `payload[4][0][37]`（**不是** `payload[4]`——`payload[4]` 是「候选回答体」，含 `rc_ 编号 + 正文 + 语言`；早期误把整个 `payload[4]` 当思考，导致前端把 `rc_xxx / 你好 / zh` 显示成假思考块）。免费「自动」档 `[37]` 恒为空数组，故本账号没有思考块，这是套餐限制。

### 4) 为什么判断逻辑一律不用「界面文案」
界面上「上传和工具」「发送」「打开侧栏」这类文字会随语言变化，写死英文在中文界面就整片失效。
现在全部改成读**结构属性**与**图标名**，跨语言稳定（这也是本项目最容易被改版打挂、因此重点加固的地方）。

## 目录结构

```
gemini/
├── README.md                    本文件
├── relay.js                     本地转发器(Node,零依赖)
└── gemini-relay-extension/
    ├── manifest.json            MV3 清单
    ├── page.js                  主世界：CSRF 抓取 / 直连发送 / 响应解析
    ├── bridge.js                隔离世界：与 relay 长轮询
    └── background.js            Service Worker：带登录态下载视频
```

## 已知限制

- **依赖登录态与套餐**：只用一个已登录的 Gemini 网页，能力随账号套餐而变。以免费账号实测：
  - 模型只能选「自动」一档——对外 `auto` / `flash-lite` 有效；`flash` / `pro` 会被服务端兜底。`served` 多为 `4 Hydrogen`。
  - **不能设置思考深度**：免费账号没有「思考等级 / Thinking level」入口。
  - **不能用「生成视频」工具**：免费受限，`/v1/video` 对免费账号不可用。
  - **可用**：图片生成（`/v1/images/generations`）与 `Canvas` 工具。
  - 以上是套餐限制，不是代码问题。
- **`level` / `tool` 在直连模式下不生效**：它们是会话级 UI 状态，直连接口不写；如实标注，不假装设过。
- **每次回答后自动删除会话**：直连路径在拿到 `conv` 后会调用 `GzXR5e`（`["c_<id>"]`）与 `qWymEb`（`["c_<id>",[1,null,0,1]]`）把该会话删掉，账号里不留历史。删除失败不影响本次回答，只把 `del:FAIL(...)` 写进链路日志。
- **改版敏感**：Google 前端结构变动可能需要同步更新 `page.js` 里的判据（已尽量用稳定属性，但无法保证永久）。
- **仅供个人自用**：请遵守 Google 服务条款，不要把别人的账号/凭证拿来做公开服务。

## 维护须知

- 改 `page.js` / `bridge.js` → **必须**在 `chrome://extensions` 重新加载扩展 **并刷新 Gemini 页面**（这一步只有人工能做）。
- 改 `relay.js` → 重启 relay 进程即可。
- 三者版本号必须对齐，`/doctor` 会校验：
  当前 `page.js PB=36` · `bridge.js BUILD=25` · `relay.js EXPECT_BUILD=25 EXPECT_PB=36`。
  `ready:true` 才表示三端是同一次构建。
