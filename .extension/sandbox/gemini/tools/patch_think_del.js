'use strict';
const fs = require('fs');
const P = 'gemini/gemini-relay-extension/page.js';
const raw = fs.readFileSync(P, 'utf8');
const HAS_CRLF = raw.indexOf('\r\n') >= 0;
let s = raw.replace(/\r\n/g, '\n');

function mustReplace(find, repl, label) {
  const n = s.split(find).length - 1;
  if (n !== 1) throw new Error('[' + label + '] expected exactly 1 match, got ' + n);
  s = s.replace(find, repl);
  console.log('OK ' + label);
}

// ---- A) 在 leaves() 之后追加 stripRc() 兜底清洗 ----
mustReplace(
`    function leaves(v, acc) {
        if (typeof v === 'string') { if (v.length) acc.push(v); return; }
        if (Array.isArray(v)) for (var i = 0; i < v.length; i++) leaves(v[i], acc);
    }`,
`    function leaves(v, acc) {
        if (typeof v === 'string') { if (v.length) acc.push(v); return; }
        if (Array.isArray(v)) for (var i = 0; i < v.length; i++) leaves(v[i], acc);
    }
    // 兜底清洗: 思考文本里不肯出现候选编号(rc_xxx)这种内部标记。仅按行剔除, 不改正常内容。
    function stripRc(s) {
        if (!s) return '';
        return String(s).split(NL).filter(function (ln) { return !/^\\s*rc_[0-9a-z]+\\s*$/i.test(ln); }).join(NL).trim();
    }`,
'A: stripRc'
);

// ---- B) scan(): 不再把 payload[4] 整体当思考(那是候选回答体), 改读真实思考位 payload[4][0][37] ----
mustReplace(
`                if (p[4] != null) { var b = []; leaves(p[4], b); if (b.length >= th.length) th = b; }`,
`                // BUG 修复: 曾把 payload[4] 整体当思考块 —— 实测它是「候选回答体」(rc_ 编号 + 正文 + 语言),
                //   于是前端看到 rc_xxx / 正文 / zh 这种假思考。真实思考在 payload[4][0][37](仅部分模型档位才产出,
                //   免费「自动」档该位恒为空数组)。这里只读 [37], 空则无思考, 绝不伪造。
                if (p[4] != null && Array.isArray(p[4]) && Array.isArray(p[4][0]) && Array.isArray(p[4][0][37])) {
                    var b = []; leaves(p[4][0][37], b);
                    if (b.length >= th.length) th = b;
                }`,
'B: scan thinking'
);

// ---- C) parseGenResponse(): 同样改读 payload[4][0][37] ----
mustReplace(
`                if (p[4] != null) { var th = []; leaves(p[4], th); var thj = th.join(NL + NL); if (thj.length >= thinking.length) thinking = thj; }`,
`                // BUG 修复: 同上, 思考只取真实位 payload[4][0][37]; 空则无思考。
                if (p[4] != null && Array.isArray(p[4]) && Array.isArray(p[4][0]) && Array.isArray(p[4][0][37])) {
                    var th = []; leaves(p[4][0][37], th); var thj = th.join(NL + NL); if (thj.length >= thinking.length) thinking = thj;
                }`,
'C: parseGenResponse thinking'
);

// ---- C2) parseGenResponse 返回前对 thinking 做一次 stripRc 兜底 ----
mustReplace(
`        return { text: text, thinking: thinking, served: served, conv: cid ? (String(cid).indexOf('c_') === 0 ? cid : 'c_' + cid) : null, rid: rid, cid: cid };`,
`        return { text: text, thinking: stripRc(thinking), served: served, conv: cid ? (String(cid).indexOf('c_') === 0 ? cid : 'c_' + cid) : null, rid: rid, cid: cid };`,
'C2: stripRc in parseGenResponse'
);

// ---- D) runTaskDirect: 回答后自动删除会话 + 插入 deleteConversation ----
mustReplace(
`        var _tspec = tierSpec(t.model); var log = ['mode:' + (_tspec ? _tspec.tier : 'auto'), 'direct(后台可用)'];
        return directGenerate(t.prompt, { model: t.model, lang: t.lang }).then(function (r) {
            log.push((r.ok ? 'direct:OK' : 'direct:FAIL') + '[' + r.diag + ']');
            return { text: r.text || '', thinking: r.thinking || '', served: r.ok ? (r.served || (_tspec ? _tspec.tier : 'auto')) : 'DIRECT_FAILED', conv: r.conv || null, rid: r.rid || null, rpc: log.join(' | ') };
        }, function (e) {
            log.push('direct:ERR[' + String(e && e.message || e).slice(0, 160) + ']');
            return { text: '', thinking: '', served: 'DIRECT_FAILED', conv: null, rpc: log.join(' | ') };
        });
    }`,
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
    }

    // 删除会话: 复刻页面「删除」菜单项发出的 RPC。
    //   实测页面删除一条会话时, 依次发两条 batchexecute:
    //     GzXR5e → 参数 ["c_<id>"]                (移除入口; 单独发此条即从侧栏消失, 刷新后确认已持久删除)
    //     qWymEb → 参数 ["c_<id>", [1,null,0,1]]  (紧随其后的清理/回收)
    //   这里两条都发(与页面一致); 以 GzXR5e 的 wrb.fr 回执判成败, qWymEb 仅记录不判死。
    function deleteConversation(convId) {
        var id = String(convId || '').trim();
        if (!id) return Promise.resolve({ ok: false, error: 'EMPTY_CONV' });
        if (id.indexOf('c_') !== 0) id = 'c_' + id;
        var at = getAt();
        if (!at) return Promise.resolve({ ok: false, error: 'NO_AT' });
        function call(rpcid, inner) {
            var params = 'rpcids=' + rpcid + '&source-path=%2Fapp';
            if (W.cfb2h) params += '&bl=' + encodeURIComponent(W.cfb2h);
            if (W.FdrFJe) params += '&f.sid=' + encodeURIComponent(W.FdrFJe);
            params += '&hl=en&_reqid=' + (Math.floor(Math.random() * 1e6)) + '&rt=c';
            var url = 'https://gemini.google.com' + IDX + '/_/BardChatUi/data/batchexecute?' + params;
            var body = 'f.req=' + encodeURIComponent(JSON.stringify([[ [rpcid, JSON.stringify(inner), null, 'generic'] ]])) + '&at=' + encodeURIComponent(at) + '&';
            return fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'x-same-domain': '1' }, body: body, credentials: 'include' })
                .then(function (r) {
                    return r.text().then(function (t) {
                        return { ok: r.status === 200 && String(t).indexOf('"wrb.fr","' + rpcid + '"') >= 0, status: r.status };
                    });
                });
        }
        return call('GzXR5e', [id]).then(function (a) {
            return call('qWymEb', [id, [1, null, 0, 1]]).then(function (b) {
                return { ok: !!a.ok, via: 'GzXR5e=' + (a.ok ? 'ok' : 'http' + a.status) + ',qWymEb=' + (b.ok ? 'ok' : 'http' + b.status) };
            }, function () { return { ok: !!a.ok, via: 'GzXR5e=' + (a.ok ? 'ok' : 'http' + a.status) + ',qWymEb=err' }; });
        }, function (e) { return { ok: false, error: String(e && e.message || e).slice(0, 80) }; });
    }`,
'D: runTaskDirect + deleteConversation'
);

// ---- E) bump PB 35 -> 36 ----
mustReplace('var PB = 35;', 'var PB = 36;', 'E: PB 35->36');

if (HAS_CRLF) s = s.replace(/\n/g, '\r\n');
fs.writeFileSync(P, s);
console.log('WROTE ' + P + ' (' + Buffer.byteLength(s) + ' bytes)');
