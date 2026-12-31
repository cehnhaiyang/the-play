// 在 page.js 增加 Remy 记忆(导出/编辑/删除)通道 + PB 38 -> 39
const fs = require('fs');
const P = 'gemini/gemini-relay-extension/page.js';
let src = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

// 1) PB 38 -> 39
sub('PB', 1, '    var PB = 38;', '    var PB = 39;');

// 2) 记忆读写函数(插在「消息监听」注释块之前)
const MEMFN = [
'    // ── 记忆(Remy Memory): 导出 / 编辑 / 删除 ────────────────────────────────',
'    // 网页端「已保存的信息」(/saved-info) 读的是 Remy 记忆, 走三个 batchexecute:',
'    //   ListRemyMemories   rc=s3QzUb  入参 [null]                     → JSON 字符串 [[[id,"remy",desc,content,ts],...],null,["remy"]]',
'    //   UpdateRemyMemory   rc=VAsXTd  入参 [id,"remy",desc,content]   → 成功 [true,[entry]] / 失败 [false]',
'    //   DeleteRemyMemory   rc=Suu1dc  入参 [id]                       → 成功 [true]',
'    // 实测(2026-12-24): 给 VAsXTd 传一个不存在的 id 返回 [false] —— 没有「新建记忆」的 RPC,',
'    //   故导入只能覆盖已存在的条目(新建只能靠对话里让 Gemini 自己记)。',
'    function memCall(rpcid, inner) {',
'        var at = getAt();',
'        if (!at) return Promise.resolve({ ok: false, error: \'NO_AT\' });',
'        var params = \'rpcids=\' + rpcid + \'&source-path=%2Fapp\';',
'        if (W.cfb2h) params += \'&bl=\' + encodeURIComponent(W.cfb2h);',
'        if (W.FdrFJe) params += \'&f.sid=\' + encodeURIComponent(W.FdrFJe);',
'        params += \'&hl=zh-CN&_reqid=\' + (Math.floor(Math.random() * 1e6)) + \'&rt=c\';',
'        var url = \'https://gemini.google.com\' + IDX + \'/_/BardChatUi/data/batchexecute?\' + params;',
'        var body = \'f.req=\' + encodeURIComponent(JSON.stringify([[ [rpcid, JSON.stringify(inner), null, \'generic\'] ]])) + \'&at=\' + encodeURIComponent(at) + \'&\';',
'        return fetch(url, {',
'            method: \'POST\',',
'            headers: { \'content-type\': \'application/x-www-form-urlencoded;charset=UTF-8\', \'x-same-domain\': \'1\' },',
'            body: body, credentials: \'include\'',
'        }).then(function (r) {',
'            return r.text().then(function (t) {',
'                // wrb.fr 的载荷是一个「JSON 字符串」而不是对象, 需要二次 JSON.parse',
'                var m = /\\["wrb\\.fr","[^"]+","((?:[^"\\\\]|\\\\.)*)"/.exec(String(t));',
'                if (!m) return { ok: false, error: \'NO_PAYLOAD http=\' + r.status, status: r.status, raw: String(t).replace(/\\s+/g, \' \').slice(0, 200) };',
'                var payload = null;',
'                try { payload = JSON.parse(\'"\' + m[1] + \'"\'); } catch (e) { return { ok: false, error: \'PAYLOAD_ESCAPE\', status: r.status }; }',
'                var arr = null;',
'                try { arr = JSON.parse(payload); } catch (e2) { return { ok: false, error: \'PAYLOAD_PARSE\', status: r.status, raw: String(payload).slice(0, 200) }; }',
'                return { ok: r.status === 200, status: r.status, payload: arr };',
'            });',
'        }, function (e) { return { ok: false, error: \'NET:\' + String((e && e.message) || e).slice(0, 120) }; });',
'    }',
'    function memList() {',
'        return memCall(\'s3QzUb\', [null]).then(function (r) {',
'            if (!r.ok) return { ok: false, error: r.error || (\'HTTP \' + r.status) };',
'            var arr = r.payload, list = (Array.isArray(arr) && Array.isArray(arr[0])) ? arr[0] : [];',
'            var items = [];',
'            for (var i = 0; i < list.length; i++) {',
'                var e = list[i];',
'                if (!Array.isArray(e)) continue;',
'                items.push({ id: String(e[0] || \'\'), namespace: String(e[1] || \'\'), description: String(e[2] || \'\'), content: String(e[3] || \'\'), updated: Number(e[4]) || 0 });',
'            }',
'            return { ok: true, count: items.length, items: items };',
'        });',
'    }',
'    function memUpdate(memId, description, content) {',
'        var id = String(memId || \'\').trim();',
'        if (!id) return Promise.resolve({ ok: false, error: \'EMPTY_ID\' });',
'        return memCall(\'VAsXTd\', [id, \'remy\', String(description == null ? \'\' : description), String(content == null ? \'\' : content)]).then(function (r) {',
'            if (!r.ok) return { ok: false, error: r.error || (\'HTTP \' + r.status) };',
'            var ok = !!(Array.isArray(r.payload) && r.payload[0] === true);',
'            var en = (ok && Array.isArray(r.payload[1])) ? r.payload[1] : null;',
'            return {',
'                ok: ok,',
'                error: ok ? \'\' : \'REJECTED(条目不存在或字段被拒)\',',
'                entry: en ? { id: en[0], namespace: en[1], description: en[2], content: en[3], updated: en[4] } : null',
'            };',
'        });',
'    }',
'    function memDelete(memId) {',
'        var id = String(memId || \'\').trim();',
'        if (!id) return Promise.resolve({ ok: false, error: \'EMPTY_ID\' });',
'        return memCall(\'Suu1dc\', [id]).then(function (r) {',
'            if (!r.ok) return { ok: false, error: r.error || (\'HTTP \' + r.status) };',
'            return { ok: !!(Array.isArray(r.payload) && r.payload[0] === true), error: \'REJECTED\' };',
'        });',
'    }',
'    function memHandle(d) {',
'        var op = String(d.op || \'\');',
'        if (op === \'list\') return memList();',
'        if (op === \'update\') return memUpdate(d.memId, d.description, d.content);',
'        if (op === \'delete\') return memDelete(d.memId);',
'        return Promise.resolve({ ok: false, error: \'UNKNOWN_OP:\' + op });',
'    }',
'',
''].join('\n');
sub('memfns', 1,
  '    // 消息监听: 用一个"当前代"指针而不是每次 addEventListener。',
  MEMFN + '    // 消息监听: 用一个"当前代"指针而不是每次 addEventListener。');

// 3) 消息监听里加 memory 分支
sub('listener', 1,
  '        if (d.__ga !== \'task\' || !d.task) return;',
  '        // 记忆(Remy Memory): 导出/编辑/删除都走这里。只碰 batchexecute, 与生成链路无关。\n' +
  '        if (d.__ga === \'memory\') {\n' +
  '            memHandle(d).then(function (r) {\n' +
  '                window.postMessage({ __ga: \'memory\', id: d.id, pb: PB, report: r }, \'*\');\n' +
  '            }, function (e) {\n' +
  '                window.postMessage({ __ga: \'memory\', id: d.id, pb: PB, report: { ok: false, error: \'MEMORY_ERR: \' + String(e && e.message || e).slice(0, 200) } }, \'*\');\n' +
  '            });\n' +
  '            return;\n' +
  '        }\n' +
  '        if (d.__ga !== \'task\' || !d.task) return;');

fs.writeFileSync(P, src.replace(/\n/g, '\r\n'), 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
