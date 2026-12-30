// background.js —— MV3 service worker, 只负责"带登录态取视频"
//
// 为什么下载必须由这里做(三条路都实测排除了):
//   1) page.js(主世界): 受页面 CSP 管辖; 目标域实测不回 CORS 头
//      (access-control-allow-origin 缺失, cross-origin-resource-policy: same-site),
//      跨源 fetch 必然被拦。
//   2) content script(隔离世界): MV3 起跨源 fetch 按页面来源处理, 同样受 CORS 限制。
//   3) Node(relay): 没有登录 cookie, 实测取回 "Sign in - Google Accounts" 登录页
//      (HTTP 200 + text/html), 不是视频。
//   只有扩展 service worker 凭 host_permissions 能跨源取数, 且浏览器会自动附上
//   HttpOnly 的 Google 会话 cookie(JS 读不到, 但请求会带上)。
//
// 为什么收到消息后立刻回执、再异步干活:
//   上一版把 sendResponse 留到下载结束才调, 结果卡住时内容脚本只能报"没响应",
//   查不出卡在哪一步。现在立即回执 + 每一步 POST 上报, 任何一步失败都能定位。
//
// 为什么流式上传并报告进度:
//   实测该响应不带 content-length, 且视频体积不小。既不能整块 arrayBuffer()
//   (读满前就可能被 MV3 回收 —— 实测卡在 fetched 后再无下文), 也需要看得见字节
//   有没有在流动, 否则"慢"和"卡死"分不清。故用 TransformStream 边计数边转发。
//
// 数据流: bridge 派发 {url,id} -> 本文件取视频 -> 流式 POST 到 relay /upload
//   -> relay 落盘并回路径 -> relay 直接回应最初的 /download 请求。
// relay 地址: bridge 探测到端口后随 dl 消息传入(msg.relay); 此处仅为兜底默认。
//   端口写死是历史 bug: relay 默认 8787、被占才顺延, 而扩展曾写死 8788 → 永远检测不到。
let RELAY = 'http://127.0.0.1:8787';
const PROGRESS_STEP = 2 * 1024 * 1024;   // 每涨 2MB 报一次进度

// 分阶段上报: 失败也要报, 不能让 relay 那边干等。
//   keepalive 让请求在 worker 被回收时也能发出。
function stage(id, name, detail) {
    try {
        const q = RELAY + '/dlstage?id=' + encodeURIComponent(id) +
            '&stage=' + encodeURIComponent(name) +
            '&detail=' + encodeURIComponent(String(detail === undefined ? '' : detail).slice(0, 300));
        fetch(q, { method: 'POST', keepalive: true }).catch(function () { });
    } catch (e) { }
    console.log('[gemini-relay-sw] ' + id + ' ' + name + ' ' + (detail || ''));
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || !msg.type) return;
    // ping: 同步立即回, 用于确认 worker 是否可达(不活动状态也能被唤醒)
    if (msg.type === 'ping') { sendResponse({ ok: true, alive: true, at: Date.now() }); return; }
    // 弹窗里的「导出」: 本文件只做调度与落盘, 读会话内容的是内容脚本 + 主世界。
    //   return true = 保持通道, 结果异步回(读 DOM + 图片重编码要几秒到几十秒)。
    // 记忆操作: 弹窗 -> 本文件 -> (找到 gemini 标签页) -> bridge.js -> page.js
    //   为什么必须经本文件: 弹窗是扩展页面, 碰不到 gemini 页面的 DOM/会话态;
    //   记忆的 batchexecute 只能由主世界的 page.js 带登录态发出。
    if (msg.type === 'memory-op') {
        doMemory(msg).then(function (r) { sendResponse(r); }, function (e) {
            sendResponse({ ok: false, error: 'MEMORY_ERR: ' + String((e && e.message) || e) });
        });
        return true;
    }
    // 弹窗导出记忆: 把 JSON 文本落盘(弹窗一失焦就被销毁, 下载必须由 worker 发起)
    if (msg.type === 'download-text') {
        pDownload(dataUrlOfText(msg.text || '', msg.mime || 'application/json'), String(msg.filename || 'export.json')).then(function (r) {
            sendResponse(r);
        });
        return true;
    }
    if (msg.type === 'export-chat') {
        doExport().then(function (r) { sendResponse(r); }, function (e) {
            sendResponse({ ok: false, err: 'EXPORT_ERR: ' + String((e && e.message) || e) });
        });
        return true;
    }
    if (msg.type !== 'dl') return;
    // 立即回执: 让内容脚本不必等下载完成, 也避免"卡住=没响应"这种查不出原因的失败
    sendResponse({ ok: true, started: true, at: Date.now() });
    doDownload(msg);   // 不 await, 进度走 /dlstage
    return;            // 已同步回复, 不需要保持通道
});

async function doDownload(m) {
    const id = m.id || '?';
    // 用 bridge 探测到的真实端口覆盖兜底值: 之后所有 /dlstage 与 /upload 都走它
    if (m.relay) RELAY = String(m.relay);
    // total 必须声明在 try 之外: catch 里要用它区分"一个字节都没走"与"走了一半才断",
    //   而 let 是块级作用域, 放在 try 里 catch 根本看不到。
    let total = 0;
    try {
        stage(id, 'start', m.url ? m.url.slice(0, 80) : '(无 url)');
        const r = await fetch(m.url, { credentials: 'include' });
        const ct = r.headers.get('content-type') || '';
        const len = r.headers.get('content-length') || '(无)';
        stage(id, 'fetched', 'status=' + r.status + ' ct=' + ct + ' len=' + len);
        // 拿到登录页而不是视频 = cookie 没生效或链接过期, 必须报出来,
        //   否则会把一页 HTML 当 mp4 存盘(实测未带 cookie 时正是如此)。
        if (!r.ok || /text\/html/i.test(ct)) {
            stage(id, 'fail', '非视频内容 status=' + r.status + ' ct=' + ct);
            return;
        }

        // 先读完整个响应体再上传 —— 与"一次性 arrayBuffer()"的区别: 这里自己按块累积
        //   并上报进度, 于是"读得慢/读不动"与"上传失败"能分清。
        // 为什么不用 duplex:'half' 流式: 实测它在 MV3 worker 里直接抛
        //   "Failed to fetch" 且 @total=0(一个字节都没发出), relay 侧完全没收到请求。
        stage(id, 'reading', 'chunked read');
        let lastReport = 0;
        const reader = r.body.getReader();
        const chunks = [];
        for (;;) {
            const step = await reader.read();
            if (step.done) break;
            chunks.push(step.value);
            total += step.value.byteLength;
            if (total - lastReport >= PROGRESS_STEP) {
                lastReport = total;
                stage(id, 'progress', Math.round(total / 1048576) + 'MB');
            }
        }
        stage(id, 'read-done', total + ' bytes in ' + chunks.length + ' chunks');

        const blob = new Blob(chunks, { type: ct || 'application/octet-stream' });
        const q = RELAY + '/upload?id=' + encodeURIComponent(id) +
            '&name=' + encodeURIComponent(m.name || 'video.mp4') +
            '&ct=' + encodeURIComponent(ct);
        const up = await fetch(q, {
            method: 'POST',
            body: blob,
            headers: { 'content-type': ct || 'application/octet-stream' },
        });
        let saved = null;
        try { saved = await up.json(); } catch (e) { saved = { ok: false, err: 'relay 响应非 JSON' }; }
        stage(id, 'uploaded', JSON.stringify(saved).slice(0, 200));
    } catch (e) {
        stage(id, 'error', ((e && e.message) || String(e)) + ' @total=' + total);
    }
}

// ── 导出当前会话(popup 的入口) ─────────────────────────────────────────────
// 链路: popup.html(扩展页) -> 本文件(service worker) -> bridge.js(内容脚本) -> page.js(主世界)
//   为什么必须层层转: 弹窗是扩展页面, 碰不到 gemini 的 DOM; 会话内容只有主世界读得到。
// 为什么下载由本文件发起而不是弹窗: 弹窗一失焦就被销毁, 下载会断在半路;
//   service worker 的生命周期与弹窗无关。
// 为什么用 data: URL: MV3 service worker 里没有 URL.createObjectURL(规范未在
//   ServiceWorkerGlobalScope 暴露, 调用直接抛错), 只能把字节编码成 data: 交给下载管理器。
//   代价是 URL 长度随文件线性增长, 故逐个文件顺序下载, 每个文件单独回报成败 ——
//   某个文件失败不能被写成整单成功。
const EXPORT_SUBDIR = 'gemini-exports';   // 落在下载目录下的子目录


// ── 记忆(Remy Memory)通道 ──────────────────────────────────────────────────
// 链路: popup.html -> 本文件 -> bridge.js(内容脚本) -> page.js(主世界) -> batchexecute
//   本文件只负责「找到那个 gemini 标签页」并转发, 不解析任何记忆报文。
// 标签页选择: 与导出同一套判据 —— 优先地址里带会话 id 的那个, 否则取第一个。
async function doMemory(m) {
    var tabs = await pTabsQuery({ url: 'https://gemini.google.com/*' });
    if (!tabs.length) return { ok: false, error: '没有 gemini.google.com 标签页: 先打开并登录 https://gemini.google.com/app' };
    var withConv = tabs.filter(function (t) { return /\/app\/[0-9a-zA-Z_-]{6,}/.test(t.url || ''); });
    var tab = (withConv.length ? withConv : tabs)[0];
    var payload = { type: 'memory-tab', op: m.op };
    if (m.memId != null) payload.memId = m.memId;
    if (m.description != null) payload.description = m.description;
    if (m.content != null) payload.content = m.content;
    var r = await pSendToTab(tab.id, payload);
    if (!r) return { ok: false, error: '内容脚本无回执' };
    if (r.ok === false) return r;
    return r;
}

function reportProgress(text) {
    try {
        var p = chrome.runtime.sendMessage({ type: 'export-progress', text: String(text || '') });
        if (p && p.catch) p.catch(function () { });   // 弹窗已关时没有接收方, 属正常
    } catch (e) { }
}
// 下载目录内的路径段: 去掉分隔符/非法字符/前导点, 防止 ../ 穿越与 Windows 非法名
function safeSeg(s, fb) {
    var t = String(s == null ? '' : s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
    t = t.replace(/^\.+/, '');
    if (t.length > 80) t = t.slice(0, 80).trim();
    return t || fb;
}
// 文本 -> data:text/markdown;base64。
//   不用 data:text/markdown,<原文>: 原文里的 % / # / 空格 会被下载器再解码一遍。
//   也不逐字符 fromCharCode(大 md 会爆栈), 按 8KB 分块。
function dataUrlOfText(s, mime) {
    var u8 = new TextEncoder().encode(String(s == null ? '' : s));
    var CH = 8192, bin = '';
    for (var i = 0; i < u8.length; i += CH) bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return 'data:' + (mime || 'text/markdown') + ';charset=utf-8;base64,' + btoa(bin);
}
// chrome.* 的 Promise 版包装: 出错一律转成 {ok:false}, 不抛到调用方外面
function pTabsQuery(q) {
    return new Promise(function (resolve) {
        try { chrome.tabs.query(q, function (ts) { resolve(chrome.runtime.lastError ? [] : (ts || [])); }); }
        catch (e) { resolve([]); }
    });
}
function pSendToTab(tabId, msg) {
    return new Promise(function (resolve) {
        try {
            chrome.tabs.sendMessage(tabId, msg, function (r) {
                if (chrome.runtime.lastError) { resolve({ ok: false, err: '内容脚本未响应: ' + chrome.runtime.lastError.message }); return; }
                resolve(r || { ok: false, err: '内容脚本无回执' });
            });
        } catch (e) { resolve({ ok: false, err: 'sendMessage 抛错: ' + (e && e.message) }); }
    });
}
// 下载一个文件并等到 complete/interrupted 才回报。
//   不能发完就报成功: 立刻 search 到的 fileSize 常是 0, 会把"已落盘"报成 0 字节。
function pDownload(url, filename) {
    return new Promise(function (resolve) {
        var opts = { url: url, filename: filename, conflictAction: 'uniquify', saveAs: false };
        try {
            chrome.downloads.download(opts, function (id) {
                if (chrome.runtime.lastError) { resolve({ ok: false, err: 'downloads.download: ' + chrome.runtime.lastError.message }); return; }
                if (id == null) { resolve({ ok: false, err: 'downloads.download 未返回 id' }); return; }
                var t0 = Date.now();
                (function tick() {
                    chrome.downloads.search({ id: id }, function (items) {
                        var it = items && items[0];
                        if (it && it.state === 'complete') { resolve({ ok: true, path: it.filename || '', bytes: it.fileSize || 0 }); return; }
                        if (it && it.state === 'interrupted') { resolve({ ok: false, err: '下载被中断: ' + (it.error || '?') }); return; }
                        if (Date.now() - t0 > 30000) { resolve({ ok: false, err: '下载 30s 未完成' }); return; }
                        setTimeout(tick, 250);
                    });
                })();
            });
        } catch (e) { resolve({ ok: false, err: 'chrome.downloads 不可用: ' + (e && e.message) }); }
    });
}
async function doExport() {
    var tabs = await pTabsQuery({ url: 'https://gemini.google.com/*' });
    if (!tabs.length) return { ok: false, err: '没有 gemini.google.com 标签页: 先打开并登录 https://gemini.google.com/app' };
    // 导出的是"标签页此刻所在的会话", 有多个标签页时必须挑正开着会话的那个,
    //   否则会导错内容 —— 这是会静默出错的坑, 故优先选地址里带会话 id 的。
    var withConv = tabs.filter(function (t) { return /\/app\/[0-9a-zA-Z_-]{6,}/.test(t.url || ''); });
    var tab = (withConv.length ? withConv : tabs)[0];
    reportProgress('正在读取页面会话…');
    var r = await pSendToTab(tab.id, { type: 'export-chat' });
    if (!r || !r.ok) return { ok: false, err: (r && r.err) || '导出失败(无详情)' };
    var folder = EXPORT_SUBDIR + '/' + safeSeg(r.base, 'gemini-chat');
    reportProgress('正在落盘 md…');
    var files = [];
    var mdName = safeSeg(r.md_name, 'chat.md');
    if (mdName.slice(-3).toLowerCase() !== '.md') mdName += '.md';
    var mdRes = await pDownload(dataUrlOfText(r.md || ''), folder + '/' + mdName);
    mdRes.name = mdName;
    files.push(mdRes);
    var imgs = r.images || [];
    for (var i = 0; i < imgs.length; i++) {
        var im = imgs[i] || {};
        var nm = safeSeg(im.name, 'img-' + (i + 1) + '.jpg');
NaN
        var one = await pDownload('data:image/jpeg;base64,' + String(im.b64 || ''), folder + '/' + nm);
        one.name = nm; one.w = im.w || 0; one.h = im.h || 0;
        files.push(one);
    }
    // 全成才算成: 部分失败也回 ok:false, 但 files 里逐项标出谁成谁败, 弹窗照样显示
    var allOk = files.length > 0 && files.every(function (f) { return f.ok; });
    return {
        ok: allOk, via: 'downloads', conv: r.conv || null, title: r.title || '',
        folder: folder, files: files, messages: r.messages || null, ms: r.ms || null,
        err: allOk ? undefined : ('部分文件未落盘: ' + files.filter(function (f) { return !f.ok; }).map(function (f) { return f.name + '(' + f.err + ')'; }).join('; ')),
    };
}
