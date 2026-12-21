'use strict';
const fs = require('fs');
const P = 'gemini/gemini-relay-extension/page.js';
const raw = fs.readFileSync(P, 'utf8');
const HAS_CRLF = raw.indexOf('\r\n') >= 0;
let s = raw.replace(/\r\n/g, '\n');
function mustReplace(find, repl, label) {
  const n = s.split(find).length - 1;
  if (n !== 1) throw new Error('[' + label + '] expected 1 match, got ' + n);
  s = s.replace(find, repl);
  console.log('OK ' + label);
}

// 1) Revert runTaskDirect to the clean original (delete block removed here)
mustReplace(
`        var _tspec = tierSpec(t.model); var log = ['mode:' + (_tspec ? _tspec.tier : 'auto'), 'direct(后台可用)'];
        return directGenerate(t.prompt, { model: t.model, lang: t.lang }).then(function (r) {
            log.push((r.ok ? 'direct:OK' : 'direct:FAIL') + '[' + r.diag + ']');
            var out = { text: r.text || '', thinking: r.thinking || '', served: r.ok ? (r.served || (_tspec ? _tspec.tier : 'auto')) : 'DIRECT_FAILED', conv: r.conv || null, rid: r.rid || null, rpc: log.join(' | ') };
            // 需求: 每次回答完成后立即删除该会话, 不在账号里留存。
            //   单轮问答无需保留上下文; 删除复用页面「删除」菜单项发出的同一组 RPC(实测可删、刷新后确实消失)。
            //   删除失败不影响本次回答, 只把结果写进链路日志, 便于排障。
            if (out.conv) {
                return deleteConversation(out.conv).then(function (d) {
                    log.push('del:' + (d.ok ? 'OK' : 'FAIL') + '(' + (d.via || d.error || '') + ')');
                    out.rpc = log.join(' | ');
                    return out;
                }, function (e) {
                    log.push('del:ERR(' + String(e && e.message || e).slice(0, 80) + ')');
                    out.rpc = log.join(' | ');
                    return out;
                });
            }
            log.push('del:skip(no conv)'); out.rpc = log.join(' | ');
            return out;
        }, function (e) {
            log.push('direct:ERR[' + String(e && e.message || e).slice(0, 160) + ']');
            return { text: '', thinking: '', served: 'DIRECT_FAILED', conv: null, rpc: log.join(' | ') };
        });
    }`,
`        var _tspec = tierSpec(t.model); var log = ['mode:' + (_tspec ? _tspec.tier : 'auto'), 'direct(后台可用)'];
        return directGenerate(t.prompt, { model: t.model, lang: t.lang }).then(function (r) {
            log.push((r.ok ? 'direct:OK' : 'direct:FAIL') + '[' + r.diag + ']');
            return { text: r.text || '', thinking: r.thinking || '', served: r.ok ? (r.served || (_tspec ? _tspec.tier : 'auto')) : 'DIRECT_FAILED', conv: r.conv || null, rid: r.rid || null, rpc: log.join(' | ') };
        }, function (e) {
            log.push('direct:ERR[' + String(e && e.message || e).slice(0, 160) + ']');
            return { text: '', thinking: '', served: 'DIRECT_FAILED', conv: null, rpc: log.join(' | ') };
        });
    }`,
'1: revert runTaskDirect'
);

// 2) Insert deletion into the task message handler (single chokepoint for both paths)
mustReplace(
`        if (d.__ga !== 'task' || !d.task) return;
        // 直连模式(生产默认): 不碰 DOM 发送链路, 与标签页可见性无关。
        var runner = (d.direct !== false) ? runTaskDirect : runTask;
        runner(d.task).then(function (r) {
            window.postMessage({ __ga: 'result', id: d.task.id, thinking: r.thinking, text: r.text, served: r.served, rpc: r.rpc, conv: r.conv, sctx: r.sctx }, '*');
        });
    });`,
`        if (d.__ga !== 'task' || !d.task) return;
        // 直连模式(生产默认): 不碰 DOM 发送链路, 与标签页可见性无关。
        var runner = (d.direct !== false) ? runTaskDirect : runTask;
        runner(d.task).then(function (r) {
            // 需求: 每条回答完成后立即删除本会话, 账号里不留历史。
            //   放在这里统一收口 —— 直连(runTaskDirect)与 DOM(runTask)两条路都会经过, 避免只删一半。
            //   删除失败不影响本次回答, 只把 del:... 写进链路日志便于排障。
            function finish() {
                window.postMessage({ __ga: 'result', id: d.task.id, thinking: r.thinking, text: r.text, served: r.served, rpc: r.rpc, conv: r.conv, sctx: r.sctx }, '*');
            }
            if (r && r.conv) {
                deleteConversation(r.conv).then(function (del) {
                    r.rpc = (r.rpc ? r.rpc + ' | ' : '') + 'del:' + ((del && del.ok) ? 'OK' : 'FAIL') + '(' + ((del && (del.via || del.error)) || '') + ')';
                    finish();
                }, function (e) {
                    r.rpc = (r.rpc ? r.rpc + ' | ' : '') + 'del:ERR(' + String(e && e.message || e).slice(0, 80) + ')';
                    finish();
                });
            } else {
                finish();
            }
        });
    });`,
'2: handler-level delete'
);

if (HAS_CRLF) s = s.replace(/\n/g, '\r\n');
fs.writeFileSync(P, s);
console.log('WROTE ' + Buffer.byteLength(s) + ' bytes');
