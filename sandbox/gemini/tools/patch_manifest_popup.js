// 1) manifest: 加 action(popup) + downloads 权限
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/manifest.json';
const m = JSON.parse(fs.readFileSync(P, 'utf8'));
m.action = {
  default_popup: 'popup.html',
  default_title: '导出当前 Gemini 会话 (md + 图片)',
  default_icon: {},
};
// downloads: 弹窗里的导出要落盘, 只能用 chrome.downloads —— 主世界与内容脚本都写不了盘。
m.permissions = ['downloads'];
fs.writeFileSync(P, JSON.stringify(m, null, 4) + '\n', 'utf8');
console.log(JSON.stringify(m, null, 2));
