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

请求体的 `model` 只认这 5 个名字（`auto` / `flash-lite` / `flash` / `pro` 落到官方「基础」档，不会误进付费 PLUS/ADVANCED 档；`task_1` 是任务界面那档）。免费账号里 `auto` 与 `flash-lite` 是同一个底层档：

| `model` | 底层 modeId | 底层家族 | 免费账号 |
|---|---|---|---|
| `auto`（默认） | `cf41b0e0dd7d53e5` | flash-lite | ✅ 可用（唯一可选档） |
| `flash-lite` | `cf41b0e0dd7d53e5` | flash-lite | ✅ 与 auto 同档 |
| `flash` | `fbb127bbb056c959` | flash | ⚠️ 需付费，免费账号会被服务端兜底 |
| `pro` | `9d8ca3786ebdfbea` | pro | ⚠️ 需付费，免费账号会被服务端兜底 |
| `task_1` | `cf41b0e0dd7d53e5` | flash-lite（**任务界面 Helium**） | ✅ 可用，`served` 返回 `Helium` |

> 别名（`gemini-flash` / `gemini-pro` / `gemini-flash-lite` / `task-1`）与原始 16 位 id 也能识别，其余值回落到 `auto`。
> `flash` / `pro` 的 id 已内置，付费账号可直接用；免费账号调用会退回自动档或报错，属套餐限制。
> **`task_1` 不是 modelId**：Helium 属于「任务」界面，靠 `inner[49] = userSelectedFeatureMode = 40` 切换
> （前端源码 `_.eHe = function(a,b){ return _.Og(a,50,b) }`，第 50 位字段 = JSON 下标 49）。
> 其余字段（短模型头、modeId `cf41…`、modelNum 6）与 `auto` 完全相同；实测响应 `payload[42]` 为 `Helium`。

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
| `GET /export?conv=<id>` | **导出当前会话**：整条会话 → 一个 md + 图片 jpg，落盘到 `gemini/exports/`（只读，不触发生成；**日常请用扩展弹窗，见下节**） |
| `GET /download?conv=<id>` | 借扩展 worker 带登录态下载视频到本地 |
| `GET /doctor` | 自检：relay / 扩展 / 构建号是否对齐 |
| （扩展弹窗）记忆 | 点图标 → 「记忆」页签：读取 / 导出 JSON / 编辑 / 删除「已保存的信息」，见下节 |
| `GET /status` | 代理在线状态、构建号、队列长度 |

## 导出会话（md + 图片）

### 入口：点扩展图标 → 弹窗里点一下

装好扩展后，浏览器工具栏会出现本扩展的图标；点它弹出一个小面板，一个按钮「导出为 Markdown + 图片」。
弹窗里会显示会话标题、条数、每个落盘文件的完整路径与字节数。文件落在：

```
<浏览器下载目录>/gemini-exports/<会话标题>-<时间戳>/
├── <会话标题>.md
├── img-1.jpg
└── …
```

链路（四层，缺一层就不通）：

```
popup.html/popup.js   扩展页面：按钮与结果显示
      │ chrome.runtime.sendMessage({type:"export-chat"})
      ▼
background.js         调度 + 落盘：挑标签页、用 chrome.downloads 写文件
      │ chrome.tabs.sendMessage
      ▼
bridge.js             内容脚本：复用与 GET /export 同一条 readExport 通道
      │ window.postMessage({__ga:"export"})
      ▼
page.js               主世界：唯一读得到会话 DOM 的地方
```

为什么要绕四层：弹窗是扩展页面，碰不到 `gemini.google.com` 的 DOM；会话内容只有主世界读得到。
为什么下载由 `background.js` 发起而不是弹窗：弹窗一失焦就被销毁，下载会断在半路。
为什么用 `data:` URL 而不是 `URL.createObjectURL`：MV3 的 service worker 里没有 `URL.createObjectURL`
（`ServiceWorkerGlobalScope` 未暴露，调用直接抛错），只能把字节编码成 `data:` 交给下载管理器；
故逐个文件顺序下载，每个文件单独回报成败，任何一个没落盘都算整单失败（不会把部分失败写成成功）。

### 另一条入口：HTTP（给脚本用）

把**页面当前所在的这条会话**整体导出：所有消息写进一个 `.md`，会话里的图片导出成 `.jpg`，并在 md 的对应位置留占位符。纯读 DOM，不触发生成、不改会话历史，可反复调用。

```bash
# 导出页面当前所在的会话
curl "http://127.0.0.1:8787/export"

# 指定会话(不是当前会话时会先切过去, 需要侧栏可展开)
curl "http://127.0.0.1:8787/export?conv=c_e99336278874ef07"

# 大图多时可放宽扩展侧等待(毫秒, 默认 120000, 上限 180000)
curl "http://127.0.0.1:8787/export?timeout=180000"
```

返回（文件已经写在磁盘上，路径可直接用）：

```json
{"ok":true,"conv":"c_e99336278874ef07","title":"阴阳师百闻牌游戏概览",
 "dir":"D:\\the-play\\sandbox\\gemini\\exports\\阴阳师百闻牌游戏概览-20260221-143012",
 "md":"D:\\…\\阴阳师百闻牌游戏概览-20260221-143012\\阴阳师百闻牌游戏概览.md",
 "md_bytes":27943,
 "images":[{"name":"img-1.jpg","path":"D:\\…\\img-1.jpg","bytes":158074,"w":1248,"h":832}],
 "messages":{"user":23,"model":23},"ms":1830}
```

落盘结构（md 与图片**同目录**，占位符是相对路径，解压/搬走后仍指得到）：

```
gemini/exports/阴阳师百闻牌游戏概览-20260221-143012/
├── 阴阳师百闻牌游戏概览.md
└── img-1.jpg
```

md 长这样：

```markdown
# 阴阳师百闻牌游戏概览

- 会话 ID：c_e99336278874ef07
- 导出时间：20260221-143012
- 消息数：用户 23 · Gemini 23
- 图片数：1（同目录 img-1.jpg … img-N.jpg，N = 图片数）

---

## 用户 1

> 附件：对话.md

先看看这个文件

## Gemini 1

看完了，脉络非常清晰——……
**加粗**、`行内代码`、列表、表格、代码块、引用都会保留。

![图片 1](img-1.jpg)
```

几个必须知道的实现约束（都是实测踩出来的）：

- **为什么由 relay 写盘，而不是让页面直接触发浏览器下载**：md 与图片必须落在同一目录，`![](img-1.jpg)` 才指得到；而连续触发多个 `<a download>` 会被浏览器的「多文件下载」拦截挡掉，只会落下第一个文件（那就得自己打 zip，用户拿到的是压缩包而不是文件）。另外后台标签页里程序化下载会不会被拦，无法在看不到下载目录的情况下确认；而 relay 写盘是可读可查的事实，路径能直接回给调用方。
- **图片怎么取**：会话里的图片有两种链接，取法不同。
  - `blob:` → 页面内 `fetch` 被 CSP 拦（实测 `Failed to fetch`），只能用 `<canvas>` 重编码为 jpeg。
  - `https://`（`lh3.googleusercontent.com` 等）→ 直接 canvas 会被标脏（该域不回 CORS 头，`toDataURL` 抛 `SecurityError`），故先 `fetch(src, {credentials:'include'})` 再画到 canvas；页面 CSP 若不放行该域，这一张会退化成 md 里的 `> [图片导出失败：<src>]` 占位说明（不会静默丢图，也不影响其余消息导出）。
  - 重编码为 jpeg 前铺一层白底：jpg 没有透明通道，否则透明区会变黑。
- **哪些图会被排除**：附件类型图标（`drive-thirdparty.googleusercontent.com`，32×32）、步骤品牌 logo（`www.gstatic.com`，192×192）、短边小于 120px 的图、以及位于按钮/页脚等装饰区域的图。只导「回答里真正的内容图」。
- **表格必须按容器递归**：真机上表格外面套着 `table-block > response-element > div`，这些自定义元素都不在块级白名单里，按标签名判断会把整张表压成一行无结构文字（第一版就踩到了）。现在容器判据改为「含块级后代」。
- **屏幕阅读器标签要跳过**：`user-query` 里的 `.cdk-visually-hidden` 是「你说 …」，不跳过就会在每条提问前多一句重复；`model-response` 里的「Gemini 说」同理。
- **附件只列文件名**：同一附件在 DOM 里出现两处（`aria-label="对话.md"` 与标签文本「对话」），只保留带扩展名的那个。
- **局限**：思考块不导出（免费账号该字段恒为空）；`sources-list`（网页来源）导出时是空壳，不导出；图片一律转 jpeg，原本是 png/webp 的会重新编码，透明背景变白底；文件名取自侧栏标题（侧栏未展开时退用第一条提问）。

## 记忆（已保存的信息 / Remy 记忆）

网页端「已保存的信息」页面(`/saved-info`)背后是 **Remy 记忆**，走三个 batchexecute：

| 用途 | rpcid | 端点 | 入参 | 成功回执 |
|---|---|---|---|---|
| 列表 | `s3QzUb` | `/BardFrontendService.ListRemyMemories` | `[null]` | 载荷是 JSON 字符串：`[[[id,"remy",desc,content,ts],…],null,["remy"]]` |
| 更新 | `VAsXTd` | `/BardFrontendService.UpdateRemyMemory` | `[id,"remy",desc,content]` | `[true,[entry]]`；失败 `[false]` |
| 删除 | `Suu1dc` | `/BardFrontendService.DeleteRemyMemory` | `[id]` | `[true]` |

**没有「新建记忆」的 RPC。** 给 `VAsXTd` 传一个不存在的 id 只会返回 `[false]`（已实测），
所以插件里的导入只能**覆盖已存在的条目**；新增记忆仍只能在对话里让 Gemini 自己记。
另有一套旧版 Saved Info 接口（`ZKcapf` ListMemories / `xVRQX` CreateMemory / `Ok9j9b` DeleteMemory 等），
当前账号下 `ZKcapf` 列表恒为空 —— 数据都在 Remy 那套里。

### 入口：点扩展图标 → 「记忆」页签

- **读取记忆**：列出全部条目（id / 更新时间 / 描述 / 正文）。
- **编辑**：改「描述」与「正文」两个框，点「保存」→ `VAsXTd`。
- **删除**：点「删除」→ `Suu1dc`（不可撤销）。
- **导出 JSON**：把当前列表落盘成 `gemini-memories-<时间戳>.json`（下载目录）。

链路与导出会话同一条：

```
popup.js  --chrome.runtime.sendMessage({type:"memory-op",op:"list|update|delete"})-->  background.js
          --chrome.tabs.sendMessage({type:"memory-tab",…})-->  bridge.js
          --window.postMessage({__ga:"memory",…})-->  page.js  (主世界: 唯一能带登录态发 batchexecute 的地方)
```

为什么不能由 relay 直接发：relay 是 Node，没有登录 cookie；为什么不能由弹窗发：弹窗是扩展页面，
跨源请求按扩展来源处理，受 CORS 限制（这些 batchexecute 只认同源 `gemini.google.com`）。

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
├── exports/                     /export 的落盘目录(md + jpg, 每次一个子目录)
└── gemini-relay-extension/
    ├── manifest.json            MV3 清单(action.default_popup + downloads 权限)
    ├── popup.html               扩展弹窗: 两个页签(导出会话 / 记忆)
    ├── popup.js                 弹窗逻辑: 「导出会话」页签 + 「记忆」页签(读取/导出/编辑/删除)
    ├── page.js                  主世界：CSRF 抓取 / 直连发送 / 响应解析
    ├── bridge.js                隔离世界：与 relay 长轮询
    └── background.js            Service Worker：带登录态下载视频 / 调度并落盘会话导出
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
- 改 `popup.html` / `popup.js` / `background.js` → 也要在 `chrome://extensions` 重新加载扩展（弹窗与 worker 都是扩展包的一部分）。
- 改 `relay.js` → 重启 relay 进程即可。
- 三者版本号必须对齐，`/doctor` 会校验：
  当前 `page.js PB=39` · `bridge.js BUILD=28` · `relay.js EXPECT_BUILD=28 EXPECT_PB=39`。
  `ready:true` 才表示三端是同一次构建。
