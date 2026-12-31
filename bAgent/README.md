# bAgent（独立浏览器插件）

独立的 Manifest V3 浏览器 Agent 插件：在当前网页上以 Shadow DOM + `iframe` 浮层展开会话与数据调试面板，支持页面主世界脚本执行、请求/响应篡改、存储与 JWT 检查，以及可选的本机沙箱（native messaging host）。

要求：**Chrome ≥ 116**（`manifest.json` 声明 `minimum_chrome_version: "116"`）。

## 安装与使用

1. **构建**（依赖上级仓库的 `node_modules` 中的 `vite` / `typescript`）：
   ```bash
   node bAgent/scripts/build.js
   ```
   依次执行主构建（`service-worker.js`、`panel.html`、`offscreen.html`）、内容脚本构建（`content.js`，IIFE 格式）、清单一致性校验（`manifest-check.js`）与 Service Worker 加载自检（`sw-check.js`），产物输出至 `bAgent/dist`。
2. **注册本机沙箱 Host**（可选，仅使用 `sandbox` 工具时需要；Windows 下写 HKCU 注册表，无需管理员权限）：
   ```bash
   node bAgent/host/install.js
   ```
   - 沙箱根目录固定为插件根目录下的 `sandbox/`（即 `bAgent/sandbox`），不提供自定义路径配置。
   - 卸载 Host：`node bAgent/host/install.js --uninstall`。
3. **加载扩展**：
   打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `bAgent/dist`。
4. **打开面板与配置模型**：
   - 点击工具栏图标在当前网页展开/收起浮层面板（`display: none` 隐藏，不挤动宿主页面）；在面板内按 `Esc` 或点击右上角关闭按钮可收起。
   - 拖动标题栏空白区域移动面板（带 **4px 拖动阈值**，普通点击或悬停不会触发拖动光标；松手或收起面板会自动清理手势遮罩）。
   - 拖动**四边或四角**调整面板尺寸（最小 `420×480`，默认 `520×760`，离视口边缘保留 `12px` 留白），位置与尺寸保存在 `chrome.storage.local` 的 `agent-overlay-bounds`。
   - 点击标题栏「设置」配置服务商、接口地址（Base URL）、密钥（API Key）、模型与思考强度（`不思考` / `low` / `high` / `max`）。配置保存在 `chrome.storage.local` 的 `agentAiConfig`，内置预设 `agent2api`（`http://127.0.0.1:3065/v1`）。

## 面板功能（5 个页签）

面板位于 `src/ui/AgentPanel.tsx`，使用 `tablist` 语义与方向键（`←` / `→` / `Home` / `End`）切换：

- **对话**：
  - 多会话管理：切换、新建、改名、删除（至少保留 1 条会话；运行中禁用切换与增删，允许改名）。
  - 历史与上下文控制：显示当前将提交的消息范围与 token 量级；支持「压缩上下文」、调整保留档位（`0.4` / `0.6` / `0.8` / `1`）、展开/收起分界线前历史消息、回退压缩。
  - 导入导出：支持「导出」（含推理过程）、「简洁版」（不含推理过程）以及导入 `.md` 会话文件为新会话。
  - 消息操作：长内容折叠/展开；悬停或键盘聚焦消息行可「复制」「回退」「删除」。
  - 输入区：`Enter` 发送、`Shift+Enter` 换行（不拦截 IME 组合输入）；运行中或压缩中显示「停止」按钮。
- **规则**：管理响应 JSON 字段篡改（`interceptRules`）与请求体 JSON 字段篡改（`requestRules`），400ms 去抖后同步至扩展并重新注入页面钩子；为空目标键的规则会提示「会被跳过」。
- **请求头**：管理出站请求头注入/修改规则（`headerRules`），值留空表示删除该请求头。
- **存储**：实时读取与编辑当前页面的 `localStorage`、`sessionStorage` 与 `Cookies`（显示真实值，绕过篡改规则；Cookie 更新保留原 `httpOnly`、`sameSite`、`expirationDate`）。
- **JWT**：手动粘贴或一键「自动查找」页面 Cookie/存储中的 JWT（支持两段或三段格式），仅解码显示 Header 与 Payload（不做客户端改写）。

## Agent 工具

定义位于 `src/engine/toolspec.ts`，模型调用在 `offscreen.html` 中完成，共提供 6 个工具：

| 工具 | 职责 |
|---|---|
| `focus` | 在后台标签页打开新 URL 或刷新已有同 URL 标签页（不抢焦点）；目标页状态由 `chrome.storage.session` 持有，与活动标签页解耦 |
| `js` | 在目标页主世界执行 JavaScript（支持顶层 `return` 与 `await`，可直接访问页面全局状态与带凭证 `fetch()`） |
| `tamper` | 读取/整体替换 `intercept`、`request`、`headers` 三类规则列表（JSON 类型原样保留，空值删请求头） |
| `storage` | 直接读写目标页的 `localStorage`、`sessionStorage` 与 `Cookies`（绕过篡改引擎；Cookie 使用完整唯一 `key`） |
| `tokens` | 扫描（`find`）、解码（`decode`）与改写写回（`rewrite`，改写后签名失效，仅用于客户端 claim 测试）JWT |
| `sandbox` | 通过 native messaging 访问固定根目录 `bAgent/sandbox`：`list` / `read` / `write` / `edit` / `lines` / `delete` / `checkjs` / `node` |

## 目录分层

| 目录 | 职责 | 依赖方向 |
|---|---|---|
| `src/domain` | 自有类型、端口契约、面板页 ↔ SW 及浮层宿主 `postMessage` 协议 | 不依赖任何实现 |
| `src/engine` | Agent 主循环、工具派发、提示词、转录、会话导入导出与规则/Cookie/JWT 支持函数 | 只依赖 `domain` |
| `src/model` | 服务商预设、配置存储（`chrome.storage.local`）、OpenAI 兼容流式客户端 | 依赖 `domain`、`engine/support/tokens` |
| `src/browser` | Service Worker、页面宿主、篡改规则注入、offscreen 模型调用 | 实现 `domain/ports`，装配 `engine` 与 `model` |
| `src/ui` | 面板页 React 界面（`AgentPanel`、`Settings`、`panel-kit`、`panel.css`） | 只经 `domain/messages` 与 SW / 浮层宿主通信 |
| `src/content` | 页面内浮层宿主（Shadow DOM + `iframe`，以 IIFE 构建为 `content.js`） | 只依赖 `domain/messages` |
| `host` | 仅提供 `sandbox` 的 native messaging host（`host.js`、`sandbox.js`、`install.js`、`com.bagent.host.json`） | 独立 Node 进程，不连主项目 |
| `scripts` | 构建、类型检查与产物/协议校验脚本 | Node 工具脚本 |
| `test` | 引擎工具单元测试（`run.js`、`agenttools.test.js`） | 依赖 `tsc` 编译至 `test/build` |

> 注：SW 后台消息契约中保留了 `focus-target`（激活并切换到目标页）端点，但当前面板 UI 未暴露对应按钮；面板仅通过 `sniffer-active-page` 获取当前页面地址供存储与 JWT 页签使用。

## 权限说明（`public/manifest.json`）

- `storage`、`unlimitedStorage`：保存会话、规则、浮层几何与模型配置。
- `tabs`、`webNavigation`：目标标签页打开/刷新与跨导航跟踪。
- `cookies`：读取与按完整属性更新 Cookie。
- `scripting`、`debugger`：主世界脚本执行与页面钩子注入。
- `offscreen`：在 offscreen 文档中运行模型流式请求。
- `nativeMessaging`：连接本机 `com.bagent.host` 提供 `sandbox` 工具。
- `host_permissions`: `["<all_urls>"]`；`web_accessible_resources`: `["panel.html"]`。

## 校验与测试

可直接使用 `node` 或 `npm run`（见 `package.json`）：

- `node bAgent/scripts/check.js`（或 `npm run typecheck`）— TypeScript 严格检查
- `node bAgent/scripts/build.js`（或 `npm run build`）— Vite 主构建 + content IIFE 构建 + `manifest-check.js` + `sw-check.js`
- `node bAgent/scripts/host-check.js` — native messaging 帧协议与沙箱越界防护校验
- `node bAgent/scripts/manifest-check.js` — 清单与扩展 ID 一致性校验
- `node bAgent/scripts/sw-check.js` — 单独运行 SW 产物加载与 hydrate 自检
- `node bAgent/test/run.js`（或 `npm test`）— 编译并运行 `test/agenttools.test.js`
