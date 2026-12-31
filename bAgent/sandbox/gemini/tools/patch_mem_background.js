// 在 background.js 增加记忆通道(worker 只做调度: 找标签页 + 转发 + 落盘下载)
const fs = require('fs');
const P = 'gemini/gemini-relay-extension/background.js';
let src = fs.readFileSync(P, 'utf8');
if (/\r\n/.test(src)) throw new Error('background.js 是 CRLF');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

// 1) onMessage 增加 memory-op / download-text
sub('onMessage', 1,
  "    if (msg.type === 'export-chat') {",
  "    // 记忆操作: 弹窗 -> 本文件 -> (找到 gemini 标签页) -> bridge.js -> page.js\n" +
  "    //   为什么必须经本文件: 弹窗是扩展页面, 碰不到 gemini 页面的 DOM/会话态;\n" +
  "    //   记忆的 batchexecute 只能由主世界的 page.js 带登录态发出。\n" +
  "    if (msg.type === 'memory-op') {\n" +
  "        doMemory(msg).then(function (r) { sendResponse(r); }, function (e) {\n" +
  "            sendResponse({ ok: false, error: 'MEMORY_ERR: ' + String((e && e.message) || e) });\n" +
  "        });\n" +
  "        return true;\n" +
  "    }\n" +
  "    // 弹窗导出记忆: 把 JSON 文本落盘(弹窗一失焦就被销毁, 下载必须由 worker 发起)\n" +
  "    if (msg.type === 'download-text') {\n" +
  "        pDownload(dataUrlOfText(msg.text || ''), String(msg.filename || 'export.txt')).then(function (r) {\n" +
  "            sendResponse(r);\n" +
  "        });\n" +
  "        return true;\n" +
  "    }\n" +
  "    if (msg.type === 'export-chat') {");

// 2) doMemory 实现(放在 doExport 之后)
const DO_MEM = [
'',
'// ── 记忆(Remy Memory)通道 ──────────────────────────────────────────────────',
'// 链路: popup.html -> 本文件 -> bridge.js(内容脚本) -> page.js(主世界) -> batchexecute',
'//   本文件只负责「找到那个 gemini 标签页」并转发, 不解析任何记忆报文。',
'// 标签页选择: 与导出同一套判据 —— 优先地址里带会话 id 的那个, 否则取第一个。',
'async function doMemory(m) {',
'    var tabs = await pTabsQuery({ url: \'https://gemini.google.com/*\' });',
'    if (!tabs.length) return { ok: false, error: \'没有 gemini.google.com 标签页: 先打开并登录 https://gemini.google.com/app\' };',
'    var withConv = tabs.filter(function (t) { return /\\/app\\/[0-9a-zA-Z_-]{6,}/.test(t.url || \'\'); });',
'    var tab = (withConv.length ? withConv : tabs)[0];',
'    var payload = { type: \'memory-tab\', op: m.op };',
'    if (m.memId != null) payload.memId = m.memId;',
'    if (m.description != null) payload.description = m.description;',
'    if (m.content != null) payload.content = m.content;',
'    var r = await pSendToTab(tab.id, payload);',
'    if (!r) return { ok: false, error: \'内容脚本无回执\' };',
'    if (r.ok === false) return r;',
'    return r;',
'}',
''].join('\n');
sub('doMemory', 1,
  'async function doExport() {',
  'async function doExport() {');   // 占位: 不改动
sub('doMemory2', 1,
  'function reportProgress(text) {',
  DO_MEM + '\nfunction reportProgress(text) {');

fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
