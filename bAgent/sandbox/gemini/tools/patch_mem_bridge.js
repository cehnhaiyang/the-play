// 在 bridge.js 增加记忆通道(导出/编辑/删除) + BUILD 27 -> 28
const fs = require('fs');
const P = 'gemini/gemini-relay-extension/bridge.js';
let src = fs.readFileSync(P, 'utf8');
if (/\r\n/.test(src)) throw new Error('bridge.js 是 CRLF, 本补丁按 LF 写');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

// 1) BUILD 27 -> 28
sub('BUILD', 1, '    var BUILD = 27;', '    var BUILD = 28;');

// 2) 等待器
sub('waiters', 1,
  '    var exportWaiters = {};     // id -> resolve, 等待 page.js 导出会话结果',
  '    var exportWaiters = {};     // id -> resolve, 等待 page.js 导出会话结果\n' +
  '    var memoryWaiters = {};     // id -> resolve, 等待 page.js 记忆读写结果');

// 3) readMemory 函数(放在 readExport 之后)
const READMEM = [
'',
'    // 记忆读写: 让 page.js 去发 batchexecute(s3QzUb / VAsXTd / Suu1dc)。',
'    //   为什么不在本文件直接 fetch: 本文件在隔离世界, 跨源请求按页面来源处理仍受 CORS 限制;',
'    //   只有主世界(page.js)能带登录态发 Gemini 的同源 batchexecute。',
'    //   时限 20s: 这些 RPC 都是小报文, 超时即如实报失败, 不静默挂住。',
'    function readMemory(op, payload, ms) {',
'        return new Promise(function (resolve) {',
'            var id = \'m\' + Date.now() + Math.floor(Math.random() * 1000);',
'            var timer = setTimeout(function () {',
'                if (memoryWaiters[id]) { delete memoryWaiters[id]; resolve({ ok: false, error: \'页面未在时限内响应记忆请求\' }); }',
'            }, ms || 20000);',
'            memoryWaiters[id] = function (r) { clearTimeout(timer); resolve(r); };',
'            var m = { __ga: \'memory\', id: id, op: op };',
'            if (payload) {',
'                if (payload.memId != null) m.memId = payload.memId;',
'                if (payload.description != null) m.description = payload.description;',
'                if (payload.content != null) m.content = payload.content;',
'            }',
'            post(m);',
'        });',
'    }',
''].join('\n');
sub('readMemory', 1,
  '    // 先探活: worker 没注册时 sendMessage 不会有任何回调',
  READMEM + '\n    // 先探活: worker 没注册时 sendMessage 不会有任何回调');

// 4) 消息监听: 收 page.js 的记忆回执
sub('listener', 1,
  "        if (d.__ga === 'export' && d.id) {",
  "        if (d.__ga === 'memory' && d.id) {\n" +
  "            var mw = memoryWaiters[d.id];\n" +
  "            if (mw) {\n" +
  "                delete memoryWaiters[d.id];\n" +
  "                mw(d.report || { ok: false, error: 'page.js 回执缺少 report' });\n" +
  "            }\n" +
  "            return;\n" +
  "        }\n" +
  "        if (d.__ga === 'export' && d.id) {");

// 5) 弹窗入口: chrome.runtime.onMessage 增加 memory-op
sub('popup-entry', 1,
  "    try {\n" +
  "        chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {\n" +
  "            if (!msg || msg.type !== 'export-chat') return;",
  "    try {\n" +
  "        chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {\n" +
  "            // 弹窗里的记忆操作: 导出(list) / 编辑(update) / 删除(delete)\n" +
  "            // 类型用 'memory-tab' 而非 'memory-op': 'memory-op' 是弹窗发给 service worker 的,\n" +
  "            //   runtime.sendMessage 也会广播到本内容脚本, 两边同时应答会造成重复响应。\n" +
  "            if (msg && msg.type === 'memory-tab') {\n" +
  "                console.log(LOG, '记忆操作(经 worker 转来)', msg.op);\n" +
  "                readMemory(msg.op, msg, 20000).then(function (r) {\n" +
  "                    sendResponse(r);\n" +
  "                }, function (e) {\n" +
  "                    sendResponse({ ok: false, error: 'MEMORY_ERR: ' + String((e && e.message) || e).slice(0, 200) });\n" +
  "                });\n" +
  "                return true;   // 保持通道: 结果是异步回的\n" +
  "            }\n" +
  "            if (!msg || msg.type !== 'export-chat') return;");

fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
