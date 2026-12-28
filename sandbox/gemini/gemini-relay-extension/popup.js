// popup.js —— 扩展图标弹窗: 点一下, 把当前 Gemini 会话导成 md + jpg
//
// 为什么这里只发一条消息、不自己干活:
//   弹窗是扩展页面, 碰不到 gemini.google.com 的 DOM; 而会话内容只在主世界(page.js)里读得到。
//   真正的链路是 popup -> background(service worker) -> bridge.js(内容脚本) -> page.js。
// 为什么不让弹窗自己下载:
//   弹窗一失焦就被销毁, 下载可能做到一半; 交给 worker 发起下载, 生命周期与弹窗无关。
var go = document.getElementById('go');
var statusEl = document.getElementById('status');
var outEl = document.getElementById('out');

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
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
