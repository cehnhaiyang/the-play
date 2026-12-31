// bridge.js: BUILD 25 -> 26 + 导出通道(派发 export 任务 / 收 page.js 回执 / 回传 /result)
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/bridge.js';
let src = fs.readFileSync(P, 'utf8');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

// 1) BUILD
sub('BUILD', 1, '    var BUILD = 25;', '    var BUILD = 26;');

// 2) waiter 表
sub('waiters', 1,
  "    var videoWaiters = {};      // id -> resolve, 等待 page.js 回捞视频结果",
  "    var videoWaiters = {};      // id -> resolve, 等待 page.js 回捞视频结果\n    var exportWaiters = {};     // id -> resolve, 等待 page.js 导出会话结果");

// 3) 导出请求函数: 放在 readVideos 之后
sub('readExport', 1,
  "    // 先探活: worker 没注册时 sendMessage 不会有任何回调, 若直接等下载超时就要白等两分钟。",
  [
    "    // 导出当前会话: 让 page.js 把整条会话读成 md(+ jpg 图片), 打包后由页面触发下载。",
    "    //   为什么要 120s: 每张图都要重编码(canvas → jpeg), 图多或图大时会慢; 超时即如实报失败, 不静默挂住。",
    "    function readExport(ms, conv) {",
    "        return new Promise(function (resolve) {",
    "            var id = 'e' + Date.now() + Math.floor(Math.random() * 1000);",
    "            var timer = setTimeout(function () {",
    "                if (exportWaiters[id]) { delete exportWaiters[id]; resolve({ ok: false, err: '页面未在时限内响应导出请求' }); }",
    "            }, ms || 120000);",
    "            exportWaiters[id] = function (r) { clearTimeout(timer); resolve(r); };",
    "            post({ __ga: 'export', id: id, conv: conv || '' });",
    "        });",
    "    }",
    "",
    "    // 先探活: worker 没注册时 sendMessage 不会有任何回调, 若直接等下载超时就要白等两分钟。",
  ].join('\n'));

// 4) 轮询里的派发分支: 放在 task.probe 之前
sub('dispatch', 1,
  "                        } else if (task.probe) {",
  [
    "                        } else if (task.export) {",
    "                            // 导出当前会话: 纯读 DOM, 不触发生成, 不碰会话历史",
    "                            console.log(LOG, '导出会话', task.id, task.conv || '(当前会话)');",
    "                            readExport(task.timeoutMs || 120000, task.conv).then(function (r) {",
    "                                pendingResult = { id: task.id, text: JSON.stringify(r), export: true };",
    "                                flushResult().catch(function () { });",
    "                            }, function (e) {",
    "                                pendingResult = { id: task.id, text: JSON.stringify({ ok: false, err: 'EXPORT_DISPATCH_ERR: ' + e.message }), export: true };",
    "                                flushResult().catch(function () { });",
    "                            });",
    "                        } else if (task.probe) {",
  ].join('\n'));

// 5) 回执: 放在 videos 回执分支之后
sub('reply', 1,
  "        if (d.__ga === 'result' && d.id) {",
  [
    "        if (d.__ga === 'export' && d.id) {",
    "            var ew = exportWaiters[d.id];",
    "            if (ew) {",
    "                delete exportWaiters[d.id];",
    "                ew(d.report || { ok: false, err: 'page.js 回执缺少 report' });",
    "            }",
    "            return;",
    "        }",
    "        if (d.__ga === 'result' && d.id) {",
  ].join('\n'));

fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
