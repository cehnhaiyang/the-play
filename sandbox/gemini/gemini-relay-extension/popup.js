// popup.js —— 扩展图标弹窗: 两个页签
//   1) 导出会话: 把当前 Gemini 会话导成 md + jpg
//   2) 记忆: 读取/导出/编辑/删除「已保存的信息」(Remy 记忆)
//
// 为什么这里只发消息、不自己干活:
//   弹窗是扩展页面, 碰不到 gemini.google.com 的 DOM; 而会话内容与记忆接口只在主世界(page.js)里够得着。
//   链路: popup -> background(service worker) -> bridge.js(内容脚本) -> page.js。
// 为什么不让弹窗自己下载:
//   弹窗一失焦就被销毁, 下载可能做到一半; 交给 worker 发起下载, 生命周期与弹窗无关。
var go = document.getElementById('go');
var statusEl = document.getElementById('status');
var outEl = document.getElementById('out');
var tabChat = document.getElementById('tab-chat');
var tabMem = document.getElementById('tab-mem');
var panelChat = document.getElementById('panel-chat');
var panelMem = document.getElementById('panel-mem');
var memListBtn = document.getElementById('mem-list');
var memExportBtn = document.getElementById('mem-export');
var memOutEl = document.getElementById('mem-list-out');

var memItems = [];   // 最近一次读取到的记忆(导出 JSON 与编辑都基于它)

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>\"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
}
function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
}
function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = cls || '';
}
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function stamp() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
        pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

// 后台的分阶段进度: 只更新状态行, 不改结果区 —— 中途失败时结果区里仍是上一次的真实结果
chrome.runtime.onMessage.addListener(function (m) {
    if (m && m.type === 'export-progress') setStatus(m.text || '');
});

function render(r) {
    var rows = [];
    var m = r.messages || {};
    rows.push('<div class="meta"><b>' + esc(r.title || '(无标题会话)') + '</b><br>' +
        '会话 ' + esc(r.conv || '?') + ' · 用户 ' + (m.user == null ? '?' : m.user) + ' 条 / Gemini ' + (m.model == null ? '?' : m.model) + ' 条' +
        (r.ms != null ? ' · 页面读取 ' + r.ms + 'ms' : '') + '</div>');
    if (r.folder) rows.push('<div class="meta">目录 <code>' + esc(r.folder) + '</code></div>');
    var files = r.files || [];
    for (var i = 0; i < files.length; i++) {
        var f = files[i];
        rows.push('<div class="row"><span class="n">' + (f.ok ? '✓' : '✗') + '</span>' +
            '<span class="p">' + esc(f.path || f.name) + '</span>' +
            '<span class="b">' + (f.ok ? fmtBytes(f.bytes) : esc(f.err || '失败')) + '</span></div>');
    }
    outEl.innerHTML = rows.join('');
}

// ── 页签切换 ────────────────────────────────────────────────────────────────
function showTab(which) {
    var isChat = which !== 'mem';
    tabChat.setAttribute('aria-selected', isChat ? 'true' : 'false');
    tabMem.setAttribute('aria-selected', isChat ? 'false' : 'true');
    panelChat.hidden = !isChat;
    panelMem.hidden = isChat;
}
tabChat.addEventListener('click', function () { showTab('chat'); });
tabMem.addEventListener('click', function () { showTab('mem'); });

// ── 导出会话 ────────────────────────────────────────────────────────────────
go.addEventListener('click', function () {
    go.disabled = true;
    outEl.innerHTML = '';
    setStatus('导出中…（读页面 DOM + 图片重编码，通常几秒）');
    chrome.runtime.sendMessage({ type: 'export-chat' }, function (r) {
        go.disabled = false;
        if (chrome.runtime.lastError) {
            setStatus('失败：' + chrome.runtime.lastError.message, 'err');
            return;
        }
        if (!r || !r.ok) {
            setStatus('失败：' + ((r && r.err) || '未知错误'), 'err');
            return;
        }
        setStatus('完成' + (r.via === 'relay' ? '（经 relay 写盘）' : ''), 'ok');
        render(r);
    });
});

// ── 记忆 ────────────────────────────────────────────────────────────────────
function memRequest(op, extra, cb) {
    var msg = { type: 'memory-op', op: op };
    if (extra) for (var k in extra) msg[k] = extra[k];
    chrome.runtime.sendMessage(msg, function (r) {
        if (chrome.runtime.lastError) { cb({ ok: false, error: chrome.runtime.lastError.message }); return; }
        cb(r || { ok: false, error: '无回执' });
    });
}

function renderMem() {
    if (!memItems.length) {
        memOutEl.innerHTML = '<p class="note">没有记忆条目。</p>';
        return;
    }
    var html = ['<div class="meta">共 <b>' + memItems.length + '</b> 条</div>'];
    for (var i = 0; i < memItems.length; i++) {
        (function (idx) {
            var it = memItems[idx];
            var when = it.updated ? new Date(it.updated).toLocaleString('zh-CN') : '';
            html.push('<div class="card" data-i="' + idx + '">' +
                '<div class="id">' + esc(it.id) + (when ? ' · ' + esc(when) : '') + '</div>' +
                '<textarea class="desc" rows="2" placeholder="描述">' + esc(it.description) + '</textarea>' +
                '<textarea class="body" rows="8" placeholder="正文">' + esc(it.content) + '</textarea>' +
                '<div class="acts">' +
                '<button class="ghost save">保存</button>' +
                '<button class="danger del">删除</button>' +
                '</div></div>');
        })(i);
    }
    memOutEl.innerHTML = html.join('');
}

memListBtn.addEventListener('click', function () {
    memListBtn.disabled = true;
    setStatus('读取记忆中…');
    memRequest('list', null, function (r) {
        memListBtn.disabled = false;
        if (!r || !r.ok) { setStatus('失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
        memItems = r.items || [];
        renderMem();
        setStatus('已读取 ' + memItems.length + ' 条记忆', 'ok');
    });
});

// 事件委托: 卡片是动态生成的
memOutEl.addEventListener('click', function (ev) {
    var btn = ev.target;
    if (!btn || !btn.classList) return;
    var card = btn.closest ? btn.closest('.card') : null;
    if (!card) return;
    var idx = Number(card.getAttribute('data-i'));
    var it = memItems[idx];
    if (!it) return;
    if (btn.classList.contains('save')) {
        var desc = card.querySelector('.desc').value;
        var body = card.querySelector('.body').value;
        btn.disabled = true;
        setStatus('保存中…');
        memRequest('update', { memId: it.id, description: desc, content: body }, function (r) {
            btn.disabled = false;
            if (!r || !r.ok) { setStatus('失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
            // 服务端回执里有条目就以它为准, 否则用提交值
            if (r.entry) {
                it.description = r.entry.description;
                it.content = r.entry.content;
                it.updated = r.entry.updated;
            } else {
                it.description = desc; it.content = body; it.updated = Date.now();
            }
            renderMem();
            setStatus('已保存 ' + it.id, 'ok');
        });
    } else if (btn.classList.contains('del')) {
        btn.disabled = true;
        setStatus('删除中…');
        memRequest('delete', { memId: it.id }, function (r) {
            if (!r || !r.ok) { btn.disabled = false; setStatus('失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
            memItems.splice(idx, 1);
            renderMem();
            setStatus('已删除 ' + it.id, 'ok');
        });
    }
});

memExportBtn.addEventListener('click', function () {
    if (!memItems.length) { setStatus('先点「读取记忆」', 'err'); return; }
    var payload = JSON.stringify({ exported: new Date().toISOString(), source: 'gemini-remy-memory', count: memItems.length, items: memItems }, null, 2);
    memExportBtn.disabled = true;
    setStatus('导出中…');
    chrome.runtime.sendMessage({ type: 'download-text', text: payload, mime: 'application/json', filename: 'gemini-memories-' + stamp() + '.json' }, function (r) {
        memExportBtn.disabled = false;
        if (chrome.runtime.lastError) { setStatus('失败：' + chrome.runtime.lastError.message, 'err'); return; }
        if (!r || !r.ok) { setStatus('失败：' + ((r && r.err) || '未知错误'), 'err'); return; }
        setStatus('已导出 ' + memItems.length + ' 条 → ' + (r.path || '下载目录'), 'ok');
    });
});
