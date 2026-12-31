// README: 补「扩展弹窗入口」一节 + 权限/版本号, 让文档与实现一致
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/README.md';
let src = fs.readFileSync(P, 'utf8');
const rep = [];
function sub(name, from, to) {
  const n = src.split(from).length - 1;
  if (n !== 1) throw new Error('[' + name + '] 期望 1 处, 实际 ' + n);
  src = src.split(from).join(to);
  rep.push(name + ' ok');
}

// 1) 接口表: 说明两条入口
sub('route',
  '| `GET /export?conv=<id>` | **导出当前会话**：整条会话 → 一个 md + 图片 jpg，落盘到 `gemini/exports/`（只读，不触发生成） |',
  '| `GET /export?conv=<id>` | **导出当前会话**：整条会话 → 一个 md + 图片 jpg，落盘到 `gemini/exports/`（只读，不触发生成；**日常请用扩展弹窗，见下节**） |');

// 2) 导出一节的标题后插入「弹窗入口」小节
sub('popup-section',
  '## 导出会话（md + 图片）\n\n把**页面当前所在的这条会话**整体导出',
  [
    '## 导出会话（md + 图片）',
    '',
    '### 入口：点扩展图标 → 弹窗里点一下',
    '',
    '装好扩展后，浏览器工具栏会出现本扩展的图标；点它弹出一个小面板，一个按钮「导出为 Markdown + 图片」。',
    '弹窗里会显示会话标题、条数、每个落盘文件的完整路径与字节数。文件落在：',
    '',
    '```',
    '<浏览器下载目录>/gemini-exports/<会话标题>-<时间戳>/',
    '├── <会话标题>.md',
    '├── img-1.jpg',
    '└── …',
    '```',
    '',
    '链路（四层，缺一层就不通）：',
    '',
    '```',
    'popup.html/popup.js   扩展页面：按钮与结果显示',
    '      │ chrome.runtime.sendMessage({type:"export-chat"})',
    '      ▼',
    'background.js         调度 + 落盘：挑标签页、用 chrome.downloads 写文件',
    '      │ chrome.tabs.sendMessage',
    '      ▼',
    'bridge.js             内容脚本：复用与 GET /export 同一条 readExport 通道',
    '      │ window.postMessage({__ga:"export"})',
    '      ▼',
    'page.js               主世界：唯一读得到会话 DOM 的地方',
    '```',
    '',
    '为什么要绕四层：弹窗是扩展页面，碰不到 `gemini.google.com` 的 DOM；会话内容只有主世界读得到。',
    '为什么下载由 `background.js` 发起而不是弹窗：弹窗一失焦就被销毁，下载会断在半路。',
    '为什么用 `data:` URL 而不是 `URL.createObjectURL`：MV3 的 service worker 里没有 `URL.createObjectURL`',
    '（`ServiceWorkerGlobalScope` 未暴露，调用直接抛错），只能把字节编码成 `data:` 交给下载管理器；',
    '故逐个文件顺序下载，每个文件单独回报成败，任何一个没落盘都算整单失败（不会把部分失败写成成功）。',
    '',
    '### 另一条入口：HTTP（给脚本用）',
    '',
    '把**页面当前所在的这条会话**整体导出',
  ].join('\n'));

// 3) 目录结构补 popup 与 exports
sub('tree',
  '    ├── manifest.json            MV3 清单',
  [
    '    ├── manifest.json            MV3 清单(action.default_popup + downloads 权限)',
    '    ├── popup.html               扩展弹窗: 点图标后的小面板',
    '    ├── popup.js                 弹窗逻辑: 发一条 export-chat, 显示结果',
  ].join('\n'));
sub('tree2',
  '└── gemini-relay-extension/',
  '├── exports/                     /export 的落盘目录(md + jpg, 每次一个子目录)\n└── gemini-relay-extension/');

// 4) 版本号
sub('ver',
  '当前 `page.js PB=37` · `bridge.js BUILD=26` · `relay.js EXPECT_BUILD=26 EXPECT_PB=37`。',
  '当前 `page.js PB=37` · `bridge.js BUILD=27` · `relay.js EXPECT_BUILD=27 EXPECT_PB=37`。');

fs.writeFileSync(P, src, 'utf8');
console.log(rep.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
