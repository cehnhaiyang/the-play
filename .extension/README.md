# bAgent（独立浏览器插件）

从主项目抽出的独立 MV3 Agent 插件：页面内浮层会话与服务商配置、页面主世界执行、本机 sandbox host。不依赖 Electron 应用，也不含嗅探与媒体功能。

## 安装

1. 构建：`node .extension/scripts/build.js`
2. 注册本机沙箱 host（Windows，仅需一次，HKCU 无需管理员）：`node .extension/host/install.js`
3. `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选 `.extension/dist`
4. 点击工具栏图标在当前页面展开浮层面板（再次点击收起，页面本身不会被挤动；拖标题栏移动、拖右下角调整大小，位置与尺寸会记住）；在「设置」中填写服务商、Base URL、API Key 与模型

沙箱根目录固定为插件根目录下的 `sandbox/`（即 `.extension/sandbox`），不提供配置。卸载 host：`node .extension/host/install.js --uninstall`。

## 目录分层

| 目录 | 职责 | 依赖方向 |
|---|---|---|
| `src/domain` | 自有类型、端口契约、面板页↔SW 消息协议 | 不依赖任何实现 |
| `src/engine` | Agent 主循环、工具派发、提示词、转录、会话序列化 | 只依赖 `domain` |
| `src/model` | 服务商预设、配置存储、OpenAI 兼容流式客户端 | 依赖 `domain`、`engine/support/tokens` |
| `src/browser` | SW、页面宿主、规则注入、offscreen 模型调用 | 实现 `domain/ports`，装配 `engine` 与 `model` |
| `src/ui` | 面板页 React 界面 | 只经 `domain/messages` 与 SW 通信 |
| `src/content` | 页面内浮层宿主（内容脚本） | 只依赖 `domain/messages` |
| `host` | 仅提供 sandbox 的 native messaging host | 独立 Node 进程，不连主项目 |

`focus` 在后台标签页打开或刷新目标，不激活标签；目标由 `chrome.storage.session` 单一持有，与活动标签页解耦。面板显示当前目标地址并提供「切到该页」按钮。

## 校验

- `node .extension/scripts/check.js` — TypeScript 严格检查
- `node .extension/scripts/host-check.js` — native messaging 帧协议与沙箱越界防护
- `node .extension/scripts/build.js` — Vite 构建 + 清单/扩展 ID 一致性 + SW 加载自检
- `node .extension/scripts/sw-check.js` — 单独运行 SW 产物加载与 hydrate 自检
