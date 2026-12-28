// 把导出功能打补丁进 page.js: 插入功能段 + 注册 export 消息 + PB 36 -> 37
const fs = require('fs');
const path = require('path');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const SNIP = 'D:/the-play/sandbox/gemini/tools/snippet_page_export.js';

let src = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n');
const snip = fs.readFileSync(SNIP, 'utf8').replace(/\r\n/g, '\n').replace(/\s+$/, '\n');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

// 1) PB 36 -> 37
sub('PB', 1, '    var PB = 36;', '    var PB = 37;');

// 2) 功能段: 插在 runTask 之前
sub('insert', 1,
  '    // 时序即生效条件: 模型(账号级)与 等级/工具(会话级)分两次写, New chat 之后必须再写一次\n    function runTask(t) {',
  snip + '    // 时序即生效条件: 模型(账号级)与 等级/工具(会话级)分两次写, New chat 之后必须再写一次\n    function runTask(t) {');

// 3) 消息入口
sub('handler', 1,
  "        if (d.__ga !== 'task' || !d.task) return;",
  [
    "        // 导出当前会话(整条会话 → md + jpg 的 zip)。只读 DOM, 不触发任何生成。",
    "        if (d.__ga === 'export') {",
    "            exportCurrentChat({ conv: d.conv || '' }).then(function (r) {",
    "                r.pb = PB;",
    "                window.postMessage({ __ga: 'export', id: d.id, pb: PB, report: r }, '*');",
    "            }, function (e) {",
    "                window.postMessage({ __ga: 'export', id: d.id, pb: PB, report: { ok: false, err: 'EXPORT_ERR: ' + String(e && e.message || e).slice(0, 200) } }, '*');",
    "            });",
    "            return;",
    "        }",
    "        if (d.__ga !== 'task' || !d.task) return;",
  ].join('\n'));

fs.writeFileSync(P, src.replace(/\n/g, '\r\n'), 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
