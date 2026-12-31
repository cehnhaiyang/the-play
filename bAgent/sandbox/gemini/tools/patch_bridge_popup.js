// 3) bridge.js: 收 background 转来的 'export-chat', 复用已有的 readExport 通道
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/bridge.js';
let src = fs.readFileSync(P, 'utf8');
const rep = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  rep.push(name + ' ok');
}

// 放在「内容脚本可能晚于 page.js 执行」那行之前
sub('listener', 1,
  "    // 内容脚本可能晚于 page.js 执行(它是异步注入的), 若错过 page-ready 就主动问一次",
  [
    "    // 弹窗(扩展图标)里的「导出当前会话」走到这里: popup -> background -> 本文件 -> page.js。",
    "    //   为什么要绕这一圈: 弹窗是扩展页面, 碰不到 gemini 的 DOM; 会话内容只在主世界读得到。",
    "    //   复用与 /export 同一条 readExport 通道 —— 两条入口同一份实现, 不会各自漂移。",
    "    //   时限 120s: 每张图都要 canvas 重编码, 图多图大时慢; 到点如实报失败, 不静默挂住。",
    "    try {",
    "        chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {",
    "            if (!msg || msg.type !== 'export-chat') return;",
    "            console.log(LOG, '弹窗请求导出当前会话');",
    "            readExport(120000, msg.conv || '').then(function (r) {",
    "                sendResponse(r);",
    "            }, function (e) {",
    "                sendResponse({ ok: false, err: 'EXPORT_ERR: ' + String((e && e.message) || e).slice(0, 200) });",
    "            });",
    "            return true;   // 保持通道: 结果是异步回的",
    "        });",
    "    } catch (e) { console.warn(LOG, '注册导出监听失败:', e && e.message); }",
    "",
    "    // 内容脚本可能晚于 page.js 执行(它是异步注入的), 若错过 page-ready 就主动问一次",
  ].join('\n'));

// BUILD 26 -> 27: 本文件改了, 不改号 /doctor 会把旧码结果当新码结论
sub('BUILD', 1, '    var BUILD = 26;', '    var BUILD = 27;');

fs.writeFileSync(P, src, 'utf8');
console.log(rep.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
