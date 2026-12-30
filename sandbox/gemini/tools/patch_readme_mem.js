// README: 增加「记忆」一节 + 更新目录结构/版本行
const fs = require('fs');
const P = 'gemini/README.md';
let src = fs.readFileSync(P, 'utf8');
if (/\r\n/.test(src)) throw new Error('README 是 CRLF');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

// 1) 接口一览: 加两行(记忆不走 HTTP, 但把入口说清)
sub('iface', 1,
  '| `GET /doctor` | 自检：relay / 扩展 / 构建号是否对齐 |',
  '| `GET /doctor` | 自检：relay / 扩展 / 构建号是否对齐 |\n' +
  '| （扩展弹窗）记忆 | 点图标 → 「记忆」页签：读取 / 导出 JSON / 编辑 / 删除「已保存的信息」，见下节 |');

// 2) 新增「记忆」一节(插在「## 工作原理」之前)
const MEM = [
'## 记忆（已保存的信息 / Remy 记忆）',
'',
'网页端「已保存的信息」页面(`/saved-info`)背后是 **Remy 记忆**，走三个 batchexecute：',
'',
'| 用途 | rpcid | 端点 | 入参 | 成功回执 |',
'|---|---|---|---|---|',
'| 列表 | `s3QzUb` | `/BardFrontendService.ListRemyMemories` | `[null]` | 载荷是 JSON 字符串：`[[[id,"remy",desc,content,ts],…],null,["remy"]]` |',
'| 更新 | `VAsXTd` | `/BardFrontendService.UpdateRemyMemory` | `[id,"remy",desc,content]` | `[true,[entry]]`；失败 `[false]` |',
'| 删除 | `Suu1dc` | `/BardFrontendService.DeleteRemyMemory` | `[id]` | `[true]` |',
'',
'**没有「新建记忆」的 RPC。** 给 `VAsXTd` 传一个不存在的 id 只会返回 `[false]`（已实测），',
'所以插件里的导入只能**覆盖已存在的条目**；新增记忆仍只能在对话里让 Gemini 自己记。',
'另有一套旧版 Saved Info 接口（`ZKcapf` ListMemories / `xVRQX` CreateMemory / `Ok9j9b` DeleteMemory 等），',
'当前账号下 `ZKcapf` 列表恒为空 —— 数据都在 Remy 那套里。',
'',
'### 入口：点扩展图标 → 「记忆」页签',
'',
'- **读取记忆**：列出全部条目（id / 更新时间 / 描述 / 正文）。',
'- **编辑**：改「描述」与「正文」两个框，点「保存」→ `VAsXTd`。',
'- **删除**：点「删除」→ `Suu1dc`（不可撤销）。',
'- **导出 JSON**：把当前列表落盘成 `gemini-memories-<时间戳>.json`（下载目录）。',
'',
'链路与导出会话同一条：',
'',
'```',
'popup.js  --chrome.runtime.sendMessage({type:"memory-op",op:"list|update|delete"})-->  background.js',
'          --chrome.tabs.sendMessage({type:"memory-tab",…})-->  bridge.js',
'          --window.postMessage({__ga:"memory",…})-->  page.js  (主世界: 唯一能带登录态发 batchexecute 的地方)',
'```',
'',
'为什么不能由 relay 直接发：relay 是 Node，没有登录 cookie；为什么不能由弹窗发：弹窗是扩展页面，',
'跨源请求按扩展来源处理，受 CORS 限制（这些 batchexecute 只认同源 `gemini.google.com`）。',
'',
'',
].join('\n');
sub('mem-section', 1,
  '## 工作原理（关键点）',
  MEM + '## 工作原理（关键点）');

// 3) 目录结构补 popup 的新职责
sub('tree-popup', 1,
  '    ├── popup.js                 弹窗逻辑: 发一条 export-chat, 显示结果',
  '    ├── popup.js                 弹窗逻辑: 「导出会话」页签 + 「记忆」页签(读取/导出/编辑/删除)');
sub('tree-popup2', 1,
  '    ├── popup.html               扩展弹窗: 点图标后的小面板',
  '    ├── popup.html               扩展弹窗: 两个页签(导出会话 / 记忆)');

// 4) 维护须知: 版本行 + 改弹窗的提示
sub('version', 1,
  '  当前 `page.js PB=38` · `bridge.js BUILD=27` · `relay.js EXPECT_BUILD=27 EXPECT_PB=38`。',
  '  当前 `page.js PB=39` · `bridge.js BUILD=28` · `relay.js EXPECT_BUILD=28 EXPECT_PB=39`。');
sub('maint-popup', 1,
  '- 改 `relay.js` → 重启 relay 进程即可。',
  '- 改 `popup.html` / `popup.js` / `background.js` → 也要在 `chrome://extensions` 重新加载扩展（弹窗与 worker 都是扩展包的一部分）。\n- 改 `relay.js` → 重启 relay 进程即可。');

fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
