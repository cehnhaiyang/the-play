// page.js —— 注入 gemini.google.com 的「主世界」(MAIN world)
//
// 为什么必须在主世界: XHR 钩子要挂到页面自己的 XMLHttpRequest 上, 隔离世界挂不到。
// 为什么不能在这里连 127.0.0.1: 主世界受页面 CSP 管辖, connect-src 只允许 Google 域名,
//   连本地端口会被浏览器直接拒绝(实测报 "violates the following Content Security Policy directive")。
// 所以本文件只做 DOM 与抓包, 结果经 window.postMessage 交给 bridge.js(隔离世界)转发。
//
// 相对原控制台脚本的改动: 任务来源由 EventSource 改为 postMessage; 逻辑本身未变。
(function () {
    // page.js 的独立版本号: bridge 的 BUILD 只证明 bridge 重载了, 证明不了本文件也重载了
    //   —— 两者是分开注入的 content script, 实测出现过 bridge 已是新码而 page.js 仍是旧码。
    //   每个回传都带上它, 于是"跑的是哪版 page.js"成为可查事实。
    var PB = 39;
    // 守卫改为"版本比较"而非"存在即退出"。
    //   旧写法 `if (window.__GA_PAGE) return;` 的代价是: 重载扩展后旧实例仍在页面里占着标记,
    //   新实例一进来就被挡掉, 于是新代码永远跑不起来(实测: 消息收到了却回不出 report)。
    //   XHR 钩子只能挂一次(否则重复记录), 故用 ___HOOKED 单独守; 消息监听则允许新版接管。
    if (window.__GA_PAGE && window.__GA_PAGE >= PB) return;
    window.__GA_PAGE = PB;
    var NL = String.fromCharCode(10);
    var W = window.WIZ_global_data;

    // XHR 钩子: 记录数据面请求(batchexecute/StreamGenerate)的请求体与响应体
    // 同时顺带抓取页面自己发出的 at(CSRF) —— 服务端渲染的 HTML 里没有 SNlM0e,
    // 但页面运行期的每个 batchexecute/StreamGenerate 请求体里都带着它。
    var AT = '';
    function captureAt(body) {
        if (AT || !body) return;
        var m = /(?:^|&)at=([^&]+)/.exec(body);
        if (m) { try { AT = decodeURIComponent(m[1]); } catch (e) { AT = m[1]; } }
    }
    // ── 跨 realm 装钩 ────────────────────────────────────────────────────────
    // 为什么不能只挂顶层: 实测(文档 137-139)顶层 __GAF 里 batchexecute=28 而 StreamGenerate=0,
    //   而同源 iframe /_/bscframe 的 XMLHttpRequest.prototype 与顶层不是同一个对象(sameProto=false)
    //   —— 生成请求跑在独立 JS realm 里, 顶层挂的钩子按 JS 语义碰不到它。后果是完成判据永不成立:
    //   页面照常出内容, 我们干等 120s 报 TIMEOUT。这是纯采集中断, 不是风控。
    // 为什么不用 manifest 的 all_frames: 那会让本文件在每个 realm 各跑一份, 版本守卫与代次(GEN)
    //   逻辑互相打架; 而 iframe 同源, 顶层脚本可直接改写子 realm 的 prototype, 更稳。
    // 为什么要持续补装: iframe 是异步挂进来的(document_idle 时可能还不存在), 装一次必然漏。
    function readBlobFallback(x) {
        // 跨 realm 读 responseText 可能抛 InvalidStateError, 退回 response / arraybuffer
        try { if (x.responseType === '' || x.responseType === 'text') return String(x.response || ''); } catch (e) { }
        try { if (x.responseType === 'arraybuffer') return new TextDecoder('utf-8').decode(x.response); } catch (e) { }
        return '';
    }
    // 原始函数只存一份, 归 realm 自己所有。
    // 为什么必须存: 版本升级时若把新包装直接套在"上一版的包装"外面, 每升一版就多包一层,
    //   同一个请求被记录多次 —— 这正是"补丁越打越多、失败面越来越大"的形态。
    //   存下原函数后, 每次(重)装都从同一份原始函数派生, 层数恒为 1。
    // 为什么还认 legacy: 在没有 __GAF_ORIG 的那一版之后首次升级时, 它留在 prototype 上的包装
    //   无法还原成原生函数, 只能被当作底层调用 —— 这一次升级会多出一层。不掩盖这个事实, 只记录它;
    //   正确性不依赖它: 记录按 pb 归属, 旧层写的记录不被采信(见 isOurs)。
    //   从有 __GAF_ORIG 的版本起, 层数恒为 1, legacy 不会再出现。
    function looksOurs(fn) { return typeof fn === 'function' && String(fn).indexOf('__GAF') >= 0; }
    function originals(win) {
        if (!win.__GAF_ORIG) {
            var cur = {
                open: win.XMLHttpRequest.prototype.open,
                send: win.XMLHttpRequest.prototype.send,
                fetch: win.fetch,
            };
            cur.legacy = looksOurs(cur.open) || looksOurs(cur.send) || looksOurs(cur.fetch);
            win.__GAF_ORIG = cur;
        }
        return win.__GAF_ORIG;
    }
    // 记录归属: 只有本版写的记录才算数。
    // 为什么必须有: 重载扩展后新旧两版会同时活在页面里, 且都往同一个 __GAF 写。
    //   消费者若默认"数组里的都是我的", 就会把上一版的记录当成本次结果 —— 那是用无效判据下结论。
    function isOurs(x) { return !!x && x.pb === PB; }
    function installHooks(win, rid) {
        try {
            // 判据是"装钩的版本", 不是"装过没有": 旧实例装的钩子缺 __ts(跨 realm 后按时间戳
            //   取新记录的必需字段), 只比存在与否会让新码永远接不上手 —— 钩子在、却一条也取不到。
            //   版本号记在队列自己身上(一个事实一个归属), 不再另设 __GAF_HOOKED 双份状态。
            if (win.__GAF && win.__GAF.__pb >= PB) { win.__GA_RID = rid; return 'skip'; }
            if (!win.__GAF) win.__GAF = [];
            win.__GAF.__pb = PB;
            win.__GAF.push = Array.prototype.push;      // 钉住原始 push, 防被页面改写
            var O = originals(win);
            win.XMLHttpRequest.prototype.open = function (m, u) { this.__u = u; return O.open.apply(this, arguments); };
            win.XMLHttpRequest.prototype.send = function (b) {
                var self = this;
                var rec = { pb: PB, rid: rid, u: String(this.__u || ''), req: b ? String(b) : '', rb: '', done: false, __ts: Date.now() };
                captureAt(rec.req);
                win.__GAF.push(rec);
                this.addEventListener('load', function () { try { rec.rb = String(self.responseText || ''); } catch (e) { rec.rb = readBlobFallback(self); } rec.done = true; });
                this.addEventListener('error', function () { rec.done = true; rec.rb = ''; rec.netErr = 1; });
                return O.send.apply(this, arguments);
            };
            // fetch 分支必须采响应, 且不能按 batchexecute 过滤 —— StreamGenerate 的 URL 不含它,
            //   旧写法既不入队、也从不回填 rb/done, 于是钩子看着在、其实什么都采不到。
            win.fetch = function (input, init) {
                var u = String((input && input.url) || input || '');
                var b = init && init.body ? String(init.body) : '';
                captureAt(b);
                var p = O.fetch.apply(this, arguments);
                try {
                    if (u.indexOf('/_/') >= 0) {            // 只采自家数据面, 不吞 gstatic/图片
                        var rec = { pb: PB, rid: rid, u: u, req: b, rb: '', done: false, viaFetch: true, __ts: Date.now() };
                        win.__GAF.push(rec);
                        p.then(function (r) {
                            try {
                                r.clone().text().then(
                                    function (t) { rec.rb = String(t || ''); rec.done = true; },
                                    function () { rec.done = true; });
                            } catch (e) { rec.done = true; }
                        }, function () { rec.done = true; rec.netErr = 1; });
                    }
                } catch (e) { }
                return p;
            };
            return 'ok';
        } catch (e) { return 'ERR:' + String((e && e.message) || e).slice(0, 50); }
    }
    function installAll(tag) {
        var res = [tag + ':top=' + installHooks(window, 'top')];
        for (var k = 0; k < window.frames.length; k++) {
            try {
                var w = window.frames[k];
                var href = String(w.location.href).replace('https://gemini.google.com', '').slice(0, 20);
                res.push(tag + ':f' + k + '=' + installHooks(w, 'f' + k + ':' + href));
            } catch (e) { res.push(tag + ':f' + k + '=CROSS'); }
        }
        return res.join(' ');
    }
    // 持续补装: iframe 是异步挂进来的(document_idle 时可能还不存在), 装一次必然漏。
    // 定时器也要按"当前代"唯一 —— 重载扩展会让本文件在新实例里再跑一次, 不清理就每代多一个
    //   定时器永久打转(每个都在做同样的守卫检查, 纯浪费)。
    installAll('i0');
    if (window.__GA_HOOKTIMER) clearInterval(window.__GA_HOOKTIMER);
    window.__GA_HOOKTIMER = setInterval(function () { installAll('tick'); }, 1500);
    // 只读的装钩覆盖报告。为什么要有它: "哪个 realm 装上了钩子"必须成为服务端可查的事实,
    //   否则每次采不到包都得让人去控制台跑自查脚本 —— 排障成本高且依赖人。
    //   MISSING/CROSS 直接指向"下次改版又换 realm 了", 不必再从"超时"倒推。
    // 格式 <realm>=hooked(本版记录数/队列总数,sg=StreamGenerate条数[,legacy]):
    //   记录数两者不等 → 该 realm 里压着旧版写的记录, 或旧包装还在写(legacy)。
    //   sg 是文档 §三 自查脚本的判据 —— 它直接回答"生成请求到底落在哪个 realm",
    //   没有它就只能看到"总数 56 但没采到 StreamGenerate", 判断不了请求去了哪。
    function hookReport() {
        function one(w) {
            var total = -1, mine = -1, sg = -1, legacy = false;
            try {
                var q = w.__GAF || null;
                if (q) {
                    total = q.length; mine = 0; sg = 0;
                    for (var i = 0; i < q.length; i++) {
                        if (!isOurs(q[i])) continue;
                        mine++;
                        if (String(q[i].u || '').indexOf('StreamGenerate') >= 0) sg++;
                    }
                    legacy = !!(w.__GAF_ORIG && w.__GAF_ORIG.legacy);
                }
            } catch (e) { }
            var hooked = total >= 0 && w.__GAF.__pb >= PB;
            return (hooked ? 'hooked' : 'MISSING') + '(' + mine + '/' + total + ',sg=' + sg + (legacy ? ',legacy' : '') + ')';
        }
        var res = ['top=' + one(window)];
        for (var k = 0; k < window.frames.length; k++) {
            try {
                var w = window.frames[k];
                var href = String(w.location.href).replace('https://gemini.google.com', '').slice(0, 18);
                res.push('f' + k + href + '=' + one(w));
            } catch (e) { res.push('f' + k + '=CROSS'); }
        }
        return res.join(' ');
    }

    // at 三源兜底, 返回空串表示都没拿到
    function getAt() {
        if (AT) return AT;
        try { if (W.SNlM0e) { AT = String(W.SNlM0e); return AT; } } catch (e) { }
        try {
            var m = /"SNlM0e"\s*:\s*"([^"]+)"/.exec(document.documentElement.innerHTML);
            if (m) { AT = m[1]; return AT; }
        } catch (e) { }
        // 从已记录的任一请求体里捞(任何 realm 的报文都带 at)
        var all = allGaf();
        for (var i = all.length - 1; i >= 0; i--) { captureAt(all[i].req); if (AT) return AT; }
        return '';
    }

    // 汇总所有 realm 的抓包队列 —— 只收本版写的记录。
    //   为什么要跨 realm: 生成请求在子 realm 里(见 installHooks 注释), 只看顶层必然为空。
    //   为什么按 pb 过滤: 重载扩展后上一版的包装仍在跑, 它写的记录混在同一数组里;
    //     收进来会让"本次有没有发出请求"这个判断被旧数据污染(见 isOurs)。
    function allGaf() {
        var out = [];
        function take(w) {
            var q = null;
            try { q = w.__GAF || null; } catch (e) { return; }
            if (!q) return;
            for (var i = 0; i < q.length; i++) if (isOurs(q[i])) out.push(q[i]);
        }
        take(window);
        for (var k = 0; k < window.frames.length; k++) {
            try { take(window.frames[k]); } catch (e) { }
        }
        return out;
    }
    // 按「时间戳基线」取本次新产生的数据面请求。
    //   为什么不用下标基线: 多 realm 的数组下标不再是全局单调序(每个 realm 各有一份队列),
    //   下标法会漏掉或错取。故每条记录带 __ts, 基线用 Date.now()。
    //   用它替代在正文里插 @@GEM 标记: 标记会真实进入用户的会话历史(可见且不可去除)。
    // 判据变更(本次修复核心): 旧版写死 u.indexOf('StreamGenerate')>=0, 但实测新版生成请求
    //   已改走 /_/BardChatUi/data/batchexecute + 不透明 rpcid(ESY5D/CNgdBe/whPPme 等),
    //   URL 里没有 StreamGenerate 字面量 —— 钩子明明采到了正文, 判据却恒为假, 对外表现
    //   就是「LLM 吐了字、插件永远超时」。现在改为认「数据面端点」而非某个固定路径。
    // 返回值三态, 必须分开:
    //   rec   = 找到且已回完
    //   null  = 通道找到了(请求已发出)但还没回 -> 继续等
    //   false = 压根没找到通道 -> 钩子又瞎了, 立刻报 NO_CHANNEL, 不要干等到超时
    function isDataRec(x) {
        var u = String((x && x.u) || '');
        return u.indexOf('StreamGenerate') >= 0 || u.indexOf('/_/BardChatUi/data/') >= 0;
    }
    function sgDoneSince(ts) {
        var a = allGaf(), hit = null;
        for (var i = 0; i < a.length; i++) {
            var x = a[i];
            if (!isDataRec(x)) continue;
            if ((x.__ts || 0) < ts) continue;
            if (x.done && x.rb && x.rb.length > 80) return x;
            hit = hit || x;
        }
        return hit ? null : false;
    }
    function leaves(v, acc) {
        if (typeof v === 'string') { if (v.length) acc.push(v); return; }
        if (Array.isArray(v)) for (var i = 0; i < v.length; i++) leaves(v[i], acc);
    }
    // 兜底清洗: 思考文本里不肯出现候选编号(rc_xxx)这种内部标记。仅按行剔除, 不改正常内容。
    function stripRc(s) {
        if (!s) return '';
        return String(s).split(NL).filter(function (ln) { return !/^\s*rc_[0-9a-z]+\s*$/i.test(ln); }).join(NL).trim();
    }
    function parseBlocks(raw) {
        var L = raw.split(NL), out = [];
        for (var i = 0; i < L.length; i++) {
            var t = L[i].trim(); var n = Number(t);
            if (t !== '' && Number.isInteger(n) && n >= 0) {
                var nx = L[i + 1];
                if (nx && nx[0] === '[') { try { out.push(JSON.parse(nx)); i++; } catch (e) { } }
            }
        }
        return out;
    }
    // 实测: 正文=payload[26] 按叶子顺序拼接; 思考=payload[4]; payload[42]=实际生效模型名
    // 同时取 payload[1]=会话id(用于判定 New chat 是否真的换了会话), 以及 36..46 的字符串位,
    // 用于核对 [42] 到底是不是"实际服务的模型"——文档对该位的语义只有推断, 没有对照实验。
    function scan(raw) {
        var served = null, tx = [], th = [], conv = null, sctx = [];
        parseBlocks(raw).forEach(function (arr) {
            arr.forEach(function (f) {
                if (f[0] !== 'wrb.fr') return;
                var p; try { p = JSON.parse(f[2]); } catch (e) { return; }
                if (!Array.isArray(p)) return;
                if (typeof p[42] === 'string') served = p[42];
                if (!conv && p[1] != null) { var c = []; leaves(p[1], c); if (c.length) conv = c[0]; }
                if (p[26] != null) { var a = []; leaves(p[26], a); if (a.length >= tx.length) tx = a; }
                // BUG 修复: 曾把 payload[4] 整体当思考块 —— 实测它是「候选回答体」(rc_ 编号 + 正文 + 语言),
                //   于是前端看到 rc_xxx / 正文 / zh 这种假思考。真实思考在 payload[4][0][37](仅部分模型档位才产出,
                //   免费「自动」档该位恒为空数组)。这里只读 [37], 空则无思考, 绝不伪造。
                if (p[4] != null && Array.isArray(p[4]) && Array.isArray(p[4][0]) && Array.isArray(p[4][0][37])) {
                    var b = []; leaves(p[4][0][37], b);
                    if (b.length >= th.length) th = b;
                }
                if (!sctx.length) for (var k = 36; k <= 46; k++) if (typeof p[k] === 'string') sctx.push(k + '=' + p[k].slice(0, 20));
            });
        });
        return { text: tx.join(NL), thinking: th.join(NL + NL), served: served, conv: conv, sctx: sctx.join(',') };
    }

    // 模型档位表：对外只接受 4 个名字 —— auto / flash-lite / flash / pro。
    //   一律映射到官方「基础(BASIC)」档 id，避免落到需要付费的 PLUS / ADVANCED 档。
    //   auto 与 flash-lite 在免费账号是同一个底层 id（自动档 = flash-lite）。
    //   实测菜单(中文/免费)：自动 = data-mode-id cf41b0e0dd7d53e5，其余三档带 lock。
    var TIER = {
        'auto':       { modeId: 'cf41b0e0dd7d53e5', modelNum: 6, capTail: 1 },
        'flash-lite': { modeId: 'cf41b0e0dd7d53e5', modelNum: 6, capTail: 1 },
        'flash':      { modeId: 'fbb127bbb056c959', modelNum: 1, capTail: 1 },
        'pro':        { modeId: '9d8ca3786ebdfbea', modelNum: 3, capTail: 1 },
        // task_1: 任务界面(「任务」分段)的 Helium 档。它不是 modelId, 而是
        //   inner[49] = userSelectedFeatureMode = 40 (前端 _.eHe = _.Og(a,50,b))。
        //   modeId/modelNum 与 auto 同, 靠 featureMode 把请求切进 Helium。
        'task_1':     { modeId: 'cf41b0e0dd7d53e5', modelNum: 6, capTail: 1, featureMode: 40 }
    };
    var TIER_DEFAULT = 'auto';
    // 归一化前端传来的 model：只认上述 4 个名字（含少量别名与原始 id 兜底）。
    function normalizeTier(model) {
        var k = String(model == null ? '' : model).trim().toLowerCase();
        if (!k) return TIER_DEFAULT;
        if (TIER[k]) return k;
        if (/^(gemini[-_ ]?)?flash[-_ ]?lite$/.test(k) || k === 'lite') return 'flash-lite';
        if (/^(gemini[-_ ]?)?flash$/.test(k)) return 'flash';
        if (/^(gemini[-_ ]?)?pro$/.test(k)) return 'pro';
        if (/^task[-_ ]?1$/.test(k)) return 'task_1';
        for (var t in TIER) { if (TIER[t].modeId === k) return t; }
        return null;
    }
    function tierSpec(model) {
        var t = normalizeTier(model);
        if (!t) return null;
        var s = TIER[t];
        return { tier: t, modeId: s.modeId, modelNum: s.modelNum, capTail: s.capTail, featureMode: s.featureMode };
    }
    // 旧 DOM 路(直连关闭时)仍用这张表把名字映射成 data-mode-id；保持向后兼容。
    var MODE = {
        auto: 'cf41b0e0dd7d53e5', 'flash-lite': 'cf41b0e0dd7d53e5', flash: 'fbb127bbb056c959', pro: '9d8ca3786ebdfbea'
    };
    var MODE_DEFAULT = 'auto';
    function resolveModeId(model) {
        var sp = tierSpec(model);
        if (sp) return sp.modeId;
        var k = String(model == null ? '' : model).trim();
        if (/^upsell_/i.test(k) || /^[0-9a-f]{16}$/i.test(k)) return k;
        return MODE[MODE_DEFAULT];
    }
    var LVL = { Low: 1, Medium: 4, High: 2 };
    var TOOL = { none: null, Canvas: 2, 'Create image': 14, 'Create video': 11, 'Create music': 21 };
    var IDX = '/u/0';

    // L5adhe 必须带 at: 实测缺 at 直接 HTTP 400, at 过期则回 [7] —— 两者是不同的失败码。
    // at 只能从页面运行期取得(SSR HTML 里没有), 由 getAt() 三源兜底。
    function rpc(a0) {
        var at = getAt();
        if (!at) return Promise.reject(new Error('未能取得 at(CSRF): 请先在页面上随便发一条消息, 让页面产生一次请求'));
        var u = 'https://gemini.google.com' + IDX + '/_/BardChatUi/data/batchexecute?rpcids=L5adhe&source-path=%2Fu%2F0%2Fapp&bl=' + W.cfb2h + '&f.sid=' + W.FdrFJe + '&hl=en&_reqid=' + Math.floor(Math.random() * 1e6) + '&rt=c';
        var body = 'f.req=' + encodeURIComponent(JSON.stringify([[['L5adhe', JSON.stringify([a0, null, [a0.length]]), null, 'generic']]])) + '&at=' + encodeURIComponent(at) + '&';
        // 标记"我方发出"的报文: 我方 rpc() 也走 fetch, 因此同样会被钩子记录。
        // 不标记的话, l5Traffic 会把我们自己的注入误报成"页面自己发起的写态" —— 那正是
        //   "用无效判据下结论"的老毛病(会把注入成功误读成页面生效)。
        // 用时间戳而不是队列下标: 记录分散在多个 realm 的队列里, 下标无法跨队列比较。
        var before = Date.now();
        return fetch(u, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'x-same-domain': '1' }, body: body, credentials: 'include' }).then(function (r) {
            allGaf().forEach(function (x) { if ((x.__ts || 0) >= before) x.__ours = true; });
            return r.text().then(function (t) { return { status: r.status, text: t }; });
        });
    }
    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    // 一次 RPC 只写一个字段: a0 的长度本身就是报文类型标识, 不是"数组开多大都行"。
    //   实测真机切模型发出的报文 = a0len=100 / a2=[100] / 只 set{99}。
    //   把 a0[99] 塞进 a0len=265 的报文里, 服务端按"等级报文"解析, 那里没有 99 号字段,
    //   于是模型写入被静默丢弃、兜底到 3.5 Flash-Lite —— 这正是长期控不住模型的根因。
    // 三种字段的权威形态(文档实测): 模型 100/[99]、等级 265/[264]、工具 45/[44]。
    function rpcOne(tag, len, idx, val) {
        var a0 = new Array(len).fill(null);
        a0[idx] = val;
        return rpc(a0).then(
            function (r) { r.tag = tag + len + '.' + idx; return r; },
            function (e) { return { tag: tag + len + '.' + idx, status: 'ERR', text: String((e && e.message) || e) }; }
        );
    }
    function setModelAndSession(model, level, tool) {
        var out = [];
        var chain = Promise.resolve();
        function add(tag, len, idx, val) {
            chain = chain.then(function () {
                return rpcOne(tag, len, idx, val).then(function (r) { out.push(r); });
            });
        }
        add('model', 100, 99, resolveModeId(model));                 // 模型: 账号级
        add('level', 265, 264, LVL[level] == null ? 1 : LVL[level]); // 等级: 会话级
        add('tool', 45, 44, TOOL[tool] == null ? null : TOOL[tool]); // 工具: 会话级, 标量单选
        return chain.then(function () { return out; });
    }
    // ── UI 预言机 ───────────────────────────────────────────────────────────
    // 文档记录 85/86 的硬结论: wrb.fr 的 "[1]" 只代表 RPC 被处理, 不代表字段落库
    //   (越界长度 a0len=44、空掩码 a2=[] 都能返回 OK)。
    // 唯一被 reload 对照实验证明有效的判据是 UI 渲染态 —— 模型 pill 的 aria-label
    //   与工具 chip 的 aria-checked。UI 由同一状态源渲染, 读它即等于读服务端会话态。
    // 模式 pill 的按钮。判据全走结构属性 —— 旧写法匹配的是 aria-label 里的英文
    //   "Open mode picker", 而中文界面下它是「打开模式选择器，当前模式为“自动”」,
    //   一条也匹配不上: pill 恒为 '-', served 恒为 null, clickModeItem 每轮都误报 NONE
    //   从而触发那条已被证明无效的纯 RPC 注入回退。换语言就失效的病根就在这里。
    function pillButton() {
        var p = document.querySelector('button[data-test-id="bard-mode-menu-button"]');
        if (p) return p;
        // 退一步: jslog 里带 BardVeMetadataKey 的「按钮」就是模式 pill。
        //   必须限定 button 并跳过 body/html —— 实测 <body> 的 jslog 里也带同一个 key,
        //   值是 [[null,...,1]], 里面没有 mode id; 无脑扫 [jslog] 会先命中 body,
        //   结果既拿不到 mode id(mode=? ), 还会把 body 当按钮去 click。
        //   另: 进入某个对话后, 输入区那个 pill 会失去 data-test-id="bard-mode-menu-button",
        //   所以这条 jslog 兜底不是可选项, 是唯一能定位到它的路径。
        var ps = document.querySelectorAll('button[jslog]');
        for (var i = 0; i < ps.length; i++) {
            if (/BardVeMetadataKey/.test(ps[i].getAttribute('jslog') || '')) return ps[i];
        }
        var all = document.querySelectorAll('[jslog]');
        for (var j = 0; j < all.length; j++) {
            var tn = all[j].tagName ? String(all[j].tagName).toLowerCase() : '';
            if (tn === 'body' || tn === 'html') continue;
            if (/BardVeMetadataKey/.test(all[j].getAttribute('jslog') || '')) return all[j];
        }
        return null;
    }
    // pill 的可读文案(主标题 + 副标题)。免费账号只有「自动」, 付费档是
    //   「更深入的分析 / Neon」这类**分类名**, 不是模型名 —— 故它只能当实况显示,
    //   不能拿来反推模型。
    function uiPill() {
        var b = pillButton();
        if (!b) return '-';
        var cont = b.querySelector('[data-test-id="logo-pill-label-container"]') || b;
        var parts = [];
        var pri = cont.querySelector('.picker-primary-text');
        var sec = cont.querySelector('.picker-secondary-text');
        if (pri && (pri.textContent || '').trim()) parts.push(pri.textContent.trim());
        if (sec && (sec.textContent || '').trim()) parts.push(sec.textContent.trim());
        if (!parts.length) {
            var t = (cont.textContent || '').replace(/\s+/g, ' ').trim();
            if (t) parts.push(t);
        }
        if (!parts.length) {
            var al = b.getAttribute('aria-label') || '';
            if (al) return al;          // 本地化的兜底, 只求可读
            return '-';
        }
        return parts.join(' ');
    }
    // 当前模式的 id(data-mode-id 空间)。来源: pill 按钮 jslog 里的 BardVeMetadataKey ——
    //   它是 base64 的 JSON, 实测形如 [null,...,["cf41b0e0dd7d53e5"]], 末项即当前选中
    //   模式的 data-mode-id(已与菜单里 aria-checked 项逐位对照验证相同)。
    //   为什么用它: 它是服务端下发的稳定标识, **不随界面语言变化**, 这才是能当判据的东西。
    function uiModeId() {
        var b = pillButton();
        if (!b) return null;
        var m = /BardVeMetadataKey:([A-Za-z0-9+/=]+)/.exec(b.getAttribute('jslog') || '');
        if (!m) return null;
        try {
            var arr = JSON.parse(atob(m[1]));
            var ids = [];
            (function walk(v) {
                if (typeof v === 'string' && v.length >= 6) ids.push(v);
                else if (Array.isArray(v)) for (var i = 0; i < v.length; i++) walk(v[i]);
            })(arr);
            return ids[0] || null;
        } catch (e) { return null; }
    }
    // ── served/conv 兜底来源(方案B: 绕开易变的私有响应字段) ────────────────
    // 为什么不再只靠 scan(): 新版生成响应走 batchexecute + 不透明 rpcid, 旧版固定字段位
    //   (p[42]=模型 / p[1]=会话id)已对不上, 实测这两个字段恒为 null。
    //   改从两个「给人看、改版也在」的来源取:
    //     conv   <- 页面 URL 的会话段(/u/0/app/<convId>), 浏览器地址栏就是它
    //     served <- 模型 pill 的 aria-label(由同一状态源渲染, 即当前实际选择)
    //   仅在 scan() 没给到时兜底, 不覆盖已有值。
    function convFromUrl() {
        try {
            var parts = (location.pathname || '').split('/');
            for (var i = 0; i < parts.length; i++) {
                if (parts[i] === 'app' && parts[i + 1]) return parts[i + 1];
            }
            return null;
        } catch (e) { return null; }
    }
    // 侧栏最新会话 id 兜底: 新建会话刚发出时地址栏可能还没带上会话段(草稿态),
    //   此时从会话列表里取最新一条的 href 会话 id —— 否则 conv 会采成 null,
    //   让调用方无法确认「本轮是不是新会话」。
    function convFromSidebar() {
        try {
            var as = document.querySelectorAll('gem-nav-list-item[data-test-id="conversation"] a[href], conversations-list a[href]');
            for (var i = 0; i < as.length; i++) {
                var h = as[i].getAttribute('href') || '';
                var m = /\/app\/([0-9a-zA-Z_-]{6,})/.exec(h);
                if (m) return m[1];
            }
        } catch (e) { }
        return null;
    }
    // 把 pill 文案反查回 MODE 的内部名(如 Gemini Pro -> 3.1 Pro)。
    //   按「最后一段词」匹配: Pro / Argon / Flash / Flash-Lite 彼此可区分;
    //   匹配不到就原样返回 pill 文案 —— 宁可给出可读实况, 也不编一个假模型名。
    // served = 当前生效模式的 id, 不再反推模型名。
    //   为什么改语义: 免费账号的 pill 只显示「自动」这类分类名, 拿分类名去匹配
    //   旧的模型名表(3.1 Pro / 3.8 Flash …)恒不中 —— 那样 served 会退化成一句界面文案,
    //   一换语言就变, 与本次要修的病根同源。mode id 是稳定标识, 可直接当判据。
    function servedFromUI() {
        var id = uiModeId();
        if (id) return id;
        var p = uiPill();
        return (p && p !== '-') ? p : null;
    }
    function fillServedConv(sc) {
        if (!sc || typeof sc !== 'object') return sc;
        try { if (!sc.conv) sc.conv = convFromUrl() || convFromSidebar(); } catch (e) { }
        try { if (!sc.served) sc.served = servedFromUI(); } catch (e) { }
        return sc;
    }
    // 工具抽屉按钮: 按图标名找。中文界面下 aria-label 是「上传和工具」,
    //   旧写法搜英文 'Upload & tools' 恒失配(永远返回 null)。
    //   实测该按钮内含 <mat-icon data-mat-icon-name="plus">, 图标名不随语言变。
    function toolDrawerButton() {
        var area = document.querySelector('input-area-v2') || document.querySelector('.input-area-container') || document.body;
        var bs = area.querySelectorAll('button,gem-icon-button');
        var i;
        for (i = 0; i < bs.length; i++) {
            if (bs[i].querySelector('mat-icon[data-mat-icon-name="plus"]') && bs[i].getAttribute('aria-haspopup') === 'menu') return bs[i];
        }
        for (i = 0; i < bs.length; i++) {
            if (bs[i].querySelector('mat-icon[data-mat-icon-name="plus"]')) return bs[i];
        }
        var re = /上传和工具|Upload\s*&\s*tools|ツール/i;
        for (i = 0; i < bs.length; i++) {
            if (re.test(bs[i].getAttribute('aria-label') || '')) return bs[i];
        }
        return null;
    }
    // 可勾选的工具项。新版抽屉里已经没有 toolbox-drawer-item 了(实测 0 个),
    //   换成了 cdk-overlay 里的 gem-menu-item[role=menuitemcheckbox], 每项带一个
    //   mat-icon[data-mat-icon-name]。工具身份一律认图标名, 不认可见文案。
    // 只算「真的显示着」的项。实测: 抽屉关闭后节点会被卸载(panes 宽 0、项 0),
    //   但 overlay 的销毁时机由 Angular 控制, 偶尔会留一帧残影 ——
    //   若把残影当"抽屉开着", 就会在关闭态下读到 none-checked 而不是 CLOSED,
    //   于是"没展开"与"展开了但没选中"这两件事分不开。
    function toolChipNodes() {
        var es = document.querySelectorAll('.cdk-overlay-pane gem-menu-item[role="menuitemcheckbox"], .cdk-overlay-pane [role="menuitemcheckbox"]');
        var out = [];
        for (var i = 0; i < es.length; i++) {
            var r = es[i].getBoundingClientRect();
            if (r.width > 0 && r.height > 0) out.push(es[i]);
        }
        return out;
    }
    function chipIdOf(el) {
        var ic = el ? el.querySelector('mat-icon[data-mat-icon-name]') : null;
        return ic ? (ic.getAttribute('data-mat-icon-name') || '') : '';
    }
    // 「更多工具」这类二级菜单入口。实测: Canvas / Deep Research / 学习辅导 并不在
    //   抽屉一级, 要再点一层 aria-haspopup="menu" 的条目(带 chevron_right 图标)才出现。
    //   旧代码只有一个层级, 所以这类工具永远找不到 —— 属于同类的"结构已变"问题。
    function submenuTrigger() {
        var es = document.querySelectorAll('.cdk-overlay-pane gem-menu-item, .cdk-overlay-pane [role="menuitem"]');
        for (var i = 0; i < es.length; i++) {
            if (es[i].getAttribute('aria-haspopup') !== 'menu') continue;
            if (es[i].getAttribute('aria-checked') === 'true') continue;
            if (es[i].querySelector('mat-icon[data-mat-icon-name="chevron_right"]')) return es[i];
        }
        return null;
    }
    function openSubmenu() {
        var t = submenuTrigger();
        if (!t) return Promise.resolve(false);
        var before = toolChipNodes().length;
        try { t.click(); } catch (e) { }
        return waitFor(function () { return toolChipNodes().length > before ? true : null; }, 1500)
            .then(function (ok) { return !!ok; });
    }
    function chipList() {
        var cs = toolChipNodes(), out = [];
        for (var i = 0; i < cs.length; i++) out.push(chipIdOf(cs[i]) || '?');
        return out.join(',') || 'none';
    }
    function uiChips() {
        var cs = toolChipNodes();
        if (!cs.length) return 'CLOSED';
        var out = [];
        for (var i = 0; i < cs.length; i++) {
            if (cs[i].getAttribute('aria-checked') === 'true') {
                out.push(chipIdOf(cs[i]) || (cs[i].textContent || '').replace(/\s+/g, ' ').trim().slice(0, 12));
            }
        }
        return out.length ? out.join('+') : 'none-checked';
    }
    // 展开工具抽屉后再读 —— 否则永远是 CLOSED, 等于没有判据。
    //   读完恢复原状: 只读探针不该把抽屉留在展开态(会挡住后续点击)。
    function uiChipsExpanded() {
        if (toolChipNodes().length) return Promise.resolve(uiChips());
        var b = toolDrawerButton();
        if (!b) return Promise.resolve('NO_DRAWER_BTN(' + uiChips() + ')');
        var wasOpen = b.getAttribute('aria-expanded') === 'true';
        if (!wasOpen) { try { b.click(); } catch (e) { } }
        return waitFor(function () { return toolChipNodes().length ? true : null; }, 2500)
            .then(function () { return openSubmenu(); })
            .then(function () {
                var r = uiChips();
                if (!wasOpen) { closeMenu(); }
                return r;
            });
    }

    // 解出页面自己发出的 L5adhe 请求体形状 —— 这是权威, 用来对照我们自己拼的那条。
    // 关键看 a2: 我方一直是 [a0.length], 而真实抓包里 a2 的条目数可能严格等于"被写入字段数"。
    function decodeL5(body) {
        try {
            var o = JSON.parse(new URLSearchParams(body).get('f.req'));
            var inner = JSON.parse(o[0][0][1]);
            var a0 = inner[0], a2 = inner[2], set = [];
            for (var i = 0; i < a0.length; i++) {
                if (a0[i] !== null && a0[i] !== undefined) set.push(i + '=' + JSON.stringify(a0[i]));
            }
            return 'a0len=' + a0.length + ' a2=' + JSON.stringify(a2) + ' set{' + set.join(',') + '}';
        } catch (e) { return 'DECODE_ERR:' + String(e).slice(0, 50); }
    }
    // ── DOM 主判据族(方案2) ────────────────────────────────────────────────
    // 为什么把 DOM 提为主判据: 实测新版生成请求的 URL 里没有 StreamGenerate
    //   (改走 /_/BardChatUi/data/batchexecute + 不透明 rpcid), 包络判据已失效;
    //   而 DOM 是给人看的, 改版也一定在 —— 页面渲染出回答就能读到。
    function replyEls() {
        return document.querySelectorAll('.model-response, model-response, [data-test-id*=model-response i], conversation-turn .response-container');
    }
    // 取一条回答的正文。为什么不能直接用 el.innerText:
    //   实测 model-response 内含屏幕阅读器标签 <h6 class=cdk-visually-hidden>「Gemini said」,
    //   它用 clip 隐藏而非 display:none, innerText 仍会带上, 正文于是变成「Gemini said + 正文」。
    //   真正正文在 model-response-content / structured-content-container / message-content / .markdown。
    function replyText(el) {
        if (!el) return '';
        var sels = ['model-response-content', 'structured-content-container', 'message-content', '.markdown'];
        for (var i = 0; i < sels.length; i++) {
            var c = el.querySelector(sels[i]);
            if (c) { var t = String(c.innerText || '').trim(); if (t) return t; }
        }
        var t2 = String(el.innerText || '').trim();
        // 屏幕阅读器前缀也要认本地化写法: 实测中文界面下是「Gemini 说」。
        //   旧写法只剥英文 'Gemini said', 中文界面下前缀会混进正文。
        return t2.replace(/^(Gemini\s*(said|说)|You\s*(said|说)|你\s*说)\s*[:：]?\s*/i, '').trim();
    }
    function domSnapshot() {
        var rs = replyEls();
        if (!rs.length) return { n: 0, last: '', el: null };
        var last = rs[rs.length - 1];
        return { n: rs.length, last: replyText(last), el: last };
    }
    // 生成中判据: 停止按钮可见即认为还在生成(选择器失配时退化为纯文本稳定性判据)
    // 生成中判据: 停止按钮可见即认为还在生成。
    //   中文界面的 aria-label 是「停止回答/停止」而非 'Stop', 旧的纯英文判据恒假 ——
    //   于是 turnCheck 里的 !busy 恒成立, 可能在正文还没写完时就判"完成"。
    //   改为图标名 + 多语言 aria 一起认(停止态下发送按钮的图标由 arrow_upward 换成 stop)。
    var STOP_ICON_RE = /^(stop|stop_circle)$/i;
    var STOP_TEXT_RE = /停止|stop|stoppen|arrêter|停止する|정지|detener|останов/i;
    function generatingNow() {
        try {
            var es = document.querySelectorAll('button,gem-icon-button,[role="button"]');
            for (var j = 0; j < es.length; j++) {
                var e = es[j];
                var b = e.getBoundingClientRect();
                if (!(b.width > 0 && b.height > 0)) continue;
                var ic = e.querySelector('mat-icon[data-mat-icon-name]');
                var nm = ic ? (ic.getAttribute('data-mat-icon-name') || '') : '';
                if (STOP_ICON_RE.test(nm)) return true;
                var al = e.getAttribute('aria-label') || '';
                if (al && STOP_TEXT_RE.test(al)) return true;
                if (/stop/i.test(e.getAttribute('data-test-id') || '')) return true;
            }
        } catch (e) { }
        return false;
    }
    // DOM 兜底: 取最后一个回答的正文、最长的思考块。
    //   注意它读的是「整个页面最后一个回答」, 多轮会话里须配合基线判断(见 turnCheck)。
    function domFallback() {
        var rs = replyEls();
        if (!rs.length) return null;
        var text = replyText(rs[rs.length - 1]);
        if (!text) return null;
        var th = document.querySelectorAll('[class*=thinking i], [class*=reason i], .thought-chain, details');
        var best = '';
        for (var i = 0; i < th.length; i++) { var t = String(th[i].innerText || '').trim(); if (t.length > best.length) best = t; }
        return { text: text, thinking: best };
    }
    // 包络采到但正文为空时用 DOM 补(保留旧入口, 供其他路径复用)
    function withDomFallback(sc) {
        if (sc.text && sc.text.length >= 8) return Promise.resolve(sc);
        return sleep(1200).then(function () {
            var d = null;
            try { d = domFallback(); } catch (e) { }
            if (!d) return sc;
            sc.text = d.text;
            sc.via = 'dom';
            if (!sc.thinking) sc.thinking = d.thinking;
            return sc;
        });
    }
    // 合并基线后所有数据面记录: 取最长正文/思考, 补齐 served/conv/sctx。
    //   为什么要合并而不是只认一条: 新版正文、思考、结构字段可能落在不同 rpcid 的响应里。
    function bestPacketSince(ts) {
        var a = allGaf(), text = '', thinking = '', served = null, conv = null, sctx = '';
        for (var i = 0; i < a.length; i++) {
            var x = a[i];
            if (!isDataRec(x) || !x.done || !x.rb) continue;
            if ((x.__ts || 0) < ts) continue;
            var sc = scan(x.rb);
            if (sc.text.length > text.length) text = sc.text;
            if (sc.thinking.length > thinking.length) thinking = sc.thinking;
            if (!served && sc.served) served = sc.served;
            if (!conv && sc.conv) conv = sc.conv;
            if (!sctx && sc.sctx) sctx = sc.sctx;
        }
        if (!text && !thinking && !served && !conv) return null;
        return { text: text, thinking: thinking, served: served, conv: conv, sctx: sctx };
    }
    // 本轮是否完成: DOM 主判据 + 包络补充。st 为跨轮询的会话态对象。
    //   返回 null=继续等; 否则返回结果对象。
    function turnCheck(sgBaseline, domBase, st) {
        st.t0 = st.t0 || Date.now();
        if (st.base === undefined) st.base = domBase || null;
        var snap = null;
        try { snap = domSnapshot(); } catch (e) { }
        if (!st.base && snap) st.base = snap;
        if (snap) {
            var cur = snap.last || '';
            if (st.base && (snap.n > st.base.n || (cur && cur !== st.base.last))) st.changed = true;
            if (cur !== st.prev) { st.prev = cur; st.stable = 0; }
            else if (cur) st.stable++;
            var busy = false;
            try { busy = generatingNow(); } catch (e) { }
            // 完成 = 相比基线有变化 + 正文非空 + 连续 3 次轮询(约 2.1s)不再增长 + 停止按钮不可见。
            //   停止按钮若误报(选择器匹配到常驻元素), 则不会在这里判完 —— 由调用方到点
            //   collectTurn 兜底交出 DOM 全文, 宁可慢, 不交半截。
            if (st.changed && cur && st.stable >= 3 && !busy) {
                var pkt = bestPacketSince(sgBaseline) || { text: '', thinking: '', served: null, conv: null, sctx: '' };
                var out = { text: cur, thinking: pkt.thinking || '', served: pkt.served, conv: pkt.conv, sctx: pkt.sctx, via: 'dom' };
                if (!out.thinking) {
                    try { var d = domFallback(); if (d && d.thinking) out.thinking = d.thinking; } catch (e) { }
                }
                return fillServedConv(out);
            }
            // DOM 完全不可用(基线与当前都没有任何应答节点)时的包络独立完成判据:
            //   15s 宽限 + 必须解出正文, 防止把后台心跳/回显记录误判成本轮回答。
            if (!snap.n && st.base && !st.base.n && (Date.now() - st.t0) > 15000) {
                var bp = bestPacketSince(sgBaseline);
                if (bp && bp.text && bp.text.length >= 8) { bp.via = 'pkt'; return fillServedConv(bp); }
            }
        }
        return null;
    }
    // 到点收集: 优先「相比基线已变化的 DOM 正文」, 其次包络; 都没有则 null 由调用方报空。
    function collectTurn(sgBaseline, domBase) {
        var pkt = bestPacketSince(sgBaseline);
        var snap = null;
        try { snap = domSnapshot(); } catch (e) { }
        var domText = (snap && snap.last) || '';
        var changed = true;
        if (domText && domBase && snap.n <= (domBase.n || 0) && domText === (domBase.last || '')) changed = false;
        if (domText && changed) {
            return fillServedConv({
                text: domText,
                thinking: (pkt && pkt.thinking) || '',
                served: pkt ? pkt.served : null,
                conv: pkt ? pkt.conv : null,
                sctx: pkt ? pkt.sctx : '',
                via: 'dom',
            });
        }
        if (pkt && (pkt.text || pkt.served || pkt.conv)) { pkt.via = 'pkt'; return fillServedConv(pkt); }
        return null;
    }
    // 等待本轮完成并解析; 供 runTask 与探针共用。
    //   判据已从「URL 含 StreamGenerate」改为 DOM 主判据 + 包络补充(见 turnCheck)。
    function awaitResponse(sgBaseline, ms, domBase) {
        return new Promise(function (resolve) {
            var t0 = Date.now();
            var st = {};
            var poll = setInterval(function () {
                var done = turnCheck(sgBaseline, domBase || null, st);
                if (done) {
                    clearInterval(poll);
                    resolve(done);
                    return;
                }
                if (Date.now() - t0 > ms) {
                    clearInterval(poll);
                    var col = collectTurn(sgBaseline, domBase || null);
                    if (col) { resolve(col); return; }
                    var rq = sgDoneSince(sgBaseline);
                    resolve({
                        text: '', thinking: '',
                        served: (rq === false) ? 'NO_CHANNEL' : 'TIMEOUT',
                        conv: null, sctx: '', rpc: hookReport(),
                    });
                }
            }, 700);
        });
    }

    // ── 探针: 用真实 UI 选模型, 然后不注入任何 L5adhe 直接原生发送 ────────────
    // 目的: 把"L5adhe 注入是否生效"与"served 这个判据是否可信"两个变量分开。
    //   若 served 变成 3.1 Pro → served 可信, 问题在注入;
    //   若 served 仍是 Flash-Lite → served 不是模型判据(或账号侧另有约束)。
    function runUiModelProbe(prompt) {
        var log = [];
        log.push('pillBefore:' + uiPill());
        // 目标档改为「自动」: 免费账号的菜单里已经没有 3.1 Pro 那一项,
        //   旧写法 target 恒不命中, 探针永远停在 target:NONE。
        var target = MODE[MODE_DEFAULT];
        var base = Date.now();
        var picker = pillButton();
        if (!picker) { log.push('picker:NONE'); return Promise.resolve({ log: log.join(' | ') }); }
        log.push('picker:OK');
        try { picker.click(); } catch (e) { }
        // 菜单项选择器取自文档实证: gem-menu-item 同时带 data-mode-id 与
        //   data-test-id="bard-mode-option-<modeId>"(记录 486 的真机 HTML)。
        //   两个都收, 任一命中即可, 避免只认一个属性而在改版后失配。
        var itemSel = '[data-test-id^="bard-mode-option-"],gem-menu-item[data-mode-id],[data-mode-id]';
        return waitFor(function () { return document.querySelectorAll(itemSel).length ? true : null; }, 4000)
            .then(function (ok) {
                var items = document.querySelectorAll(itemSel);
                var names = [], tgt = null;
                for (var j = 0; j < items.length; j++) {
                    var tst = items[j].getAttribute('data-test-id') || '';
                    var mid = items[j].getAttribute('data-mode-id') || (/^bard-mode-option-(.+)$/.exec(tst) || [])[1] || '';
                    names.push((mid ? mid.slice(0, 6) : '?') + ':' + (items[j].textContent || '').trim().slice(0, 12));
                    if (mid === target) tgt = items[j];
                }
                log.push('items[' + items.length + ']=' + names.join(' '));
                if (!tgt) { log.push('target:NONE'); return null; }
                var clickable = tgt.querySelector('button,[role="menuitem"]') || tgt;
                try { clickable.click(); } catch (e) { }
                log.push('clicked=' + target);
                return sleep(1800);
            })
            .then(function () {
                log.push('pillAfter:' + uiPill());
                var all = allGaf();
                var found = false;
                for (var k = 0; k < all.length; k++) {
                    if ((all[k].__ts || 0) < base) continue;
                    if (all[k].u.indexOf('L5adhe') >= 0) { log.push('REAL_L5=' + decodeL5(all[k].req)); found = true; break; }
                }
                if (!found) log.push('REAL_L5=NOT_CAPTURED');
                if (!prompt) return null;
                // 关键: 不做 L5adhe 注入、不新建会话, 直接用当前 UI 状态发送
                var sgB = Date.now();
                var domB = null;
                try { domB = domSnapshot(); } catch (e) { }
                return typeAndSend(prompt).then(function (s) {
                    log.push('send:' + (s.ok ? 'OK' : 'FAILED') + '[' + s.diag + ']');
                    if (!s.ok) return { served: 'SEND_FAILED', text: '', thinking: '', conv: null, sctx: '' };
                    return awaitResponse(sgB, 120000, domB);
                });
            })
            .then(function (r) {
                if (!r) return { log: log.join(' | ') };
                return { log: log.join(' | '), text: r.text, thinking: r.thinking, served: r.served, conv: r.conv, sctx: r.sctx };
            });
    }

    // 新建会话: 逐个策略尝试, 命中即返回。
    // 不能只查 <button>: 实测候选里只有 Temporary chat / Search chats, 没有 New chat,
    // 说明它在当前 DOM 里可能是 <a>、自定义元素, 或文案不同。
    // ── 真实 UI 设态 ────────────────────────────────────────────────────────
    // 为什么模型/等级必须走 UI 点击, 而不是 L5adhe 注入:
    //   实测注入 a0len=100 set{99} 与真机报文形状逐位一致、同样返回 [1], 但 served 不变
    //   (请求 4 Argon 实得 3.1 Pro); 而合成 click 走真实 UI 后 pill 与 served 立即变
    //   (探针实测: 点击 3.1 Pro -> pill 变 Gemini Pro -> served=3.1 Pro)。
    // 机制: 本地 Angular 状态才是"当前选择"的真源, New chat 等动作会按本地状态回写服务端,
    //   纯 RPC 注入会被随后的一次回写覆盖。走 UI 则本地态与服务端一致, 天然免疫覆盖。
    // 模式项: 只认 data-test-id / data-mode-id 两个属性。注意 data-mode-id 可能是空串
    //   (实测: 切到付费档后选中项的 data-mode-id 就是 "") —— 故不能只靠它,
    //   还必须用 aria-checked 判断"是不是已经选中"。
    var MODE_ITEM_SEL = 'gem-menu-item[role="menuitemradio"],[data-test-id^="bard-mode-option-"],gem-menu-item[data-mode-id],[data-mode-id]';
    function pickerButton() { return pillButton(); }
    // 菜单开合是 toggle, 已开时再点会关掉, 故先探测是否已展开
    function ensurePickerOpen() {
        if (document.querySelectorAll(MODE_ITEM_SEL).length) return Promise.resolve(true);
        var p = pickerButton();
        if (!p) return Promise.resolve(false);
        try { p.click(); } catch (e) { }
        return waitFor(function () { return document.querySelectorAll(MODE_ITEM_SEL).length ? true : null; }, 4000);
    }
    function menuItems() { return document.querySelectorAll('[role="menuitem"],gem-menu-item'); }
    function closeMenu() {
        try {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, which: 27, bubbles: true }));
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, which: 27, bubbles: true }));
        } catch (e) { }
    }
    // 模型: 按 data-mode-id 精确点击, 属性缺失时回退解析 data-test-id 后缀
    // 已经是当前模式就不点 —— 免费账号只有「自动」一档, 每轮都去点它既没必要,
    //   也会因为菜单是 toggle 而把菜单开了又关。
    function clickModeItem(modeId) {
        if (modeId && uiModeId() === modeId) return Promise.resolve('modeUI:already[' + String(modeId).slice(0, 12) + ']');
        return ensurePickerOpen().then(function (open) {
            if (!open) return 'modeUI:pickerNONE';
            var items = document.querySelectorAll(MODE_ITEM_SEL), tgt = null, seen = [];
            for (var j = 0; j < items.length; j++) {
                var tst = items[j].getAttribute('data-test-id') || '';
                var mid = items[j].getAttribute('data-mode-id') || (/^bard-mode-option-(.+)$/.exec(tst) || [])[1] || '';
                seen.push((mid || '?').slice(0, 10));
                if (mid === modeId) tgt = items[j];
            }
            if (!tgt) return 'modeUI:NONE[' + seen.join(',') + ']';
            // 带 lock 图标的是付费档: 免费账号点了不会生效。如实报 LOCKED,
            //   不能"点了没反应"却因为返回值不含 NONE 而被当成成功(老毛病)。
            if (tgt.querySelector('mat-icon[data-mat-icon-name="lock"]')) {
                closeMenu();
                return 'modeUI:LOCKED(' + String(modeId).slice(0, 14) + ')';
            }
            var clickable = tgt.querySelector('button,[role="menuitem"]') || tgt;
            try { clickable.click(); } catch (e) { }
            closeMenu();
            return sleep(1200).then(function () { return 'modeUI:' + uiPill() + '[' + (uiModeId() || '?') + ']'; });
        });
    }
    // 等级: 先在模式菜单里找「思考等级」入口, 展开子菜单后点 Low/Medium/High。
    //   免费账号当前**没有**这个入口(实测菜单只有 4 个模式档位, 无思考等级项),
    //   此时如实报 lvlUI:N/A —— 既不能假装设过, 也不能因为拿不到就中断整轮。
    var THINKING_MENU_RE = /thinking\s*level|思考等级|思考强度|思考深度|思考レベル/i;
    var LVL_TEXT = { Low: /^\s*(low|低)/i, Medium: /^\s*(medium|中)/i, High: /^\s*(high|高)/i };
    function clickLevelItem(levelName) {
        return ensurePickerOpen().then(function (open) {
            if (!open) return 'lvlUI:pickerNONE';
            var all = menuItems(), tl = null;
            for (var i = 0; i < all.length; i++) {
                if (THINKING_MENU_RE.test((all[i].textContent || '').trim())) { tl = all[i]; break; }
            }
            if (!tl) { closeMenu(); return 'lvlUI:N/A(no thinking entry)'; }
            try { tl.click(); } catch (e) { }
            return sleep(700).then(function () {
                var opts = menuItems(), tgt = null, seen = [];
                var re = LVL_TEXT[levelName] || new RegExp('^\\s*' + levelName, 'i');
                for (var k = 0; k < opts.length; k++) {
                    var t = (opts[k].textContent || '').trim();
                    if (!t || THINKING_MENU_RE.test(t)) continue;
                    if (re.test(t)) {
                        seen.push(t.slice(0, 20));
                        if (!tgt) tgt = opts[k];
                    }
                }
                if (!tgt) { closeMenu(); return 'lvlUI:NONE[' + seen.join('|') + ']'; }
                var clickable = tgt.querySelector('button,[role="menuitem"]') || tgt;
                try { clickable.click(); } catch (e) { }
                closeMenu();
                return sleep(900).then(function () { return 'lvlUI:' + uiPill(); });
            });
        });
    }
    // 工具: 先试真实 UI 点击(chip 是 role=menuitemcheckbox)。
    //   文档记录 2243/2352 实测合成 click 打不动 chip(CDK 过滤非可信手势), 但模型菜单的
    //   合成 click 是有效的, 两者机制不同 —— 故这里实测而非照搬结论, 失败再退回 RPC 注入。
    //   成功判据必须是"目标 chip 最终被选中", 不能是"找到了元素" ——
    //   实测第一版就栽在这: 找到了 chip、点了、aria-checked 没变, 却因为返回值不含 NONE
    //   而没触发回退, 把"点了没反应"错当成成功。
    // 工具身份认图标名(不随语言变)。左侧是调用方传的工具名, 右侧是实测图标名:
    //   Canvas→canvas, 制作图片→image_create, 制作视频→movie, 制作音乐→music,
    //   Deep Research→deep_research, 学习辅导→guided_learning, 在 Google 上搜索→search。
    //   旧写法用英文正则(/create\s*image/i 去匹配中文「制作图片」)恒不中 —— 这就是卡点。
    var TOOL_ICON = {
        Canvas: 'canvas', 'Create image': 'image_create', 'Create video': 'movie',
        'Create music': 'music', 'Deep Research': 'deep_research',
        'Guided learning': 'guided_learning', Search: 'search'
    };
    // 文案兜底(多语言)。只在图标名没命中的时候用得上。
    var TOOL_LABEL = {
        Canvas: /canvas/i, 'Create image': /create\s*image|制作图片|画像を作成/i,
        'Create video': /create\s*video|制作视频/i, 'Create music': /create\s*music|制作音乐/i
    };
    // 展开工具抽屉并确认里面有可勾选项。返回 Promise<boolean>。
    //   为什么要有它: toolChipNodes() 只读已存在的 DOM, 抽屉没展开时恒为空,
    //   旧代码把"没展开"当成"没有工具", 于是永远报 CLOSED。
    function toolDrawerOpen() {
        if (toolChipNodes().length) return Promise.resolve(true);
        var b = toolDrawerButton();
        if (!b) return Promise.resolve(false);
        if (b.getAttribute('aria-expanded') !== 'true') { try { b.click(); } catch (e) { } }
        return waitFor(function () { return toolChipNodes().length ? true : null; }, 2500)
            .then(function (ok) { return !!ok; });
    }
    // 按图标名找目标工具项; 图标名没命中再退回多语言文案匹配。
    function findToolNode(tool) {
        var want = TOOL_ICON[tool] || '';
        var nodes = toolChipNodes(), i;
        if (want) for (i = 0; i < nodes.length; i++) if (chipIdOf(nodes[i]) === want) return nodes[i];
        var re = TOOL_LABEL[tool] || new RegExp(String(tool).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        for (i = 0; i < nodes.length; i++) if (re.test((nodes[i].textContent || '').trim())) return nodes[i];
        return null;
    }
    // 工具: 展开抽屉 -> 按图标名找到项 -> 点一次 -> 重开抽屉读 aria-checked 验成败。
    //   三条硬要求(都是踩过的):
    //     1) 成功判据必须是"目标项最终 aria-checked=true", 不能是"找到了元素";
    //     2) 只点一次(menuitemcheckbox 是 toggle, 点两次等于开了又关);
    //     3) 免费账号的项可能带 lock 图标(实测「制作视频」是 movie+lock),
    //        那种情况如实报 LOCKED, 不能把"点了没反应"当成功。
    function clickResolved(tgt, tool) {
        if (tgt.querySelector('mat-icon[data-mat-icon-name="lock"]')) {
            closeMenu();
            return 'toolUI:LOCKED(' + tool + ')';
        }
        if (tgt.getAttribute('aria-checked') === 'true') {
            closeMenu();
            return 'toolUI:already(' + tool + ')';
        }
        try { if (tgt.focus) tgt.focus(); } catch (e) { }
        try { tgt.click(); } catch (e) { }
        return sleep(700).then(function () { return uiChipsExpanded(); })
            .then(function (c) { return 'toolUI:' + tool + '->' + c; });
    }
    function clickToolItem(tool) {
        if (!tool || tool === 'none') return Promise.resolve('toolUI:skip(none)');
        return toolDrawerOpen().then(function (ok) {
            if (!ok) return 'toolUI:NO_DRAWER(' + uiChips() + ')';
            var tgt = findToolNode(tool);
            if (!tgt) {
                // 一级没有就往二级找(Canvas 等藏在「更多工具」里)
                return openSubmenu().then(function (ok2) {
                    if (!ok2) return 'toolUI:NONE[' + chipList() + ']';
                    var t2 = findToolNode(tool);
                    if (!t2) return 'toolUI:NONE[' + chipList() + ']';
                    return clickResolved(t2, tool);
                });
            }
            return clickResolved(tgt, tool);
        });
    }

    // L5adhe 流量日志: 记录本任务期间页面自己发出的写态报文。
    // 用途: 验证"本地状态回写覆盖注入"这一机制 —— 若 newChat 之后出现一条非我方、内容
    //   却等于本地模型态(3.1 Pro)的 L5adhe, 即坐实覆盖。
    function l5Traffic(from) {
        var all = allGaf(), out = [];
        for (var i = 0; i < all.length && out.length < 8; i++) {
            var x = all[i];
            if ((x.__ts || 0) < from) continue;
            if (x.u.indexOf('L5adhe') >= 0) out.push((x.rid || '?') + (x.__ours ? '{OURS ' : '{PAGE ') + decodeL5(x.req) + '}');
        }
        return out.join(' ');
    }

    // ── 切回指定会话 ────────────────────────────────────────────────────────
    // 为什么需要它: 每次请求结束都会 New chat 切走会话, 而视频是异步生成的 ——
    //   等成品出现时页面早已不在那个会话上, 直接扫 DOM 必然扫不到。
    // conv id 形如 c_12681f261e849ff3(来自 StreamGenerate 响应 p[1]), 已随 meta 返回给调用方。
    //
    // 侧边栏会话项如何承载 conv id 未经实测, 故这里不猜单一选择器, 而是:
    //   ① 收集所有可能承载会话的元素, 按多种键(id / href / 属性)匹配;
    //   ② 无论成败都把候选清单带回去 —— 失败时它就是我下一轮修选择器的依据。
    function convCandidates() {
        var out = [], seen = {};
        function scan(sel, keyFn) {
            var els = document.querySelectorAll(sel);
            for (var i = 0; i < els.length; i++) {
                var k = keyFn(els[i]);
                if (!k || seen[k]) continue;
                seen[k] = 1;
                out.push({ key: k, tag: els[i].tagName.toLowerCase(), el: els[i] });
            }
        }
        // 会话 id 在页面上可能带 c_ 前缀, 也可能是裸 hex; href 里还可能是另一种编码
        scan('[data-conv-id]', function (e) { return 'dcid=' + e.getAttribute('data-conv-id'); });
        scan('[data-test-id*="conversation" i]', function (e) { return 'tid=' + e.getAttribute('data-test-id'); });
        scan('a[href]', function (e) {
            var h = e.getAttribute('href') || '';
            if (!/\/app\//.test(h)) return null;
            return 'href=' + h;
        });
        scan('[id^="c_"]', function (e) { return 'id=' + e.id; });
        return out;
    }
    // 取证: 把会话列表条目的全部属性摊开。
    //   实测四种键(conv-id / test-id / href / id)都没匹配上, 说明 conv id 挂在别处
    //   —— 属性名未知, 或在子节点, 或在 jslog 的 base64 里。不猜, 直接列出真机结构。
    function convProbe() {
        var items = document.querySelectorAll('gem-nav-list-item[data-test-id="conversation"], [data-test-id="conversation"]');
        var out = {
            listFound: !!document.querySelector('conversations-list'),
            itemCount: items.length,
            linksTotal: document.querySelectorAll('a[href]').length,
            items: [],
        };
        function attrsOf(e, maxLen) {
            var o = {};
            try {
                for (var i = 0; i < e.attributes.length; i++) {
                    var nm = e.attributes[i].name;
                    if (nm === 'class' || nm === 'style') continue;
                    o[nm] = String(e.attributes[i].value).slice(0, maxLen);
                }
            } catch (x) { }
            return o;
        }
        for (var i = 0; i < items.length && i < 2; i++) {
            var e = items[i], kids = [];
            try {
                var ks = e.querySelectorAll('*');
                for (var k = 0; k < ks.length && k < 5; k++) {
                    var ka = attrsOf(ks[k], 55);
                    if (Object.keys(ka).length) kids.push(ks[k].tagName.toLowerCase() + ' ' + JSON.stringify(ka));
                }
            } catch (x2) { }
            out.items.push({ tag: e.tagName.toLowerCase(), attrs: attrsOf(e, 80), kids: kids, text: (e.textContent || '').trim().slice(0, 24) });
        }
        return out;
    }
    // 侧边栏会话列表是懒渲染的: 未展开时 gem-nav-list-item 只有骨架,
    //   无子节点、无文字、内无 a[href], 于是 convCandidates() 空手而归。
    //   实测: 侧边栏可见时匹配成功, 不可见时 22 个条目全是空壳(kids=[] text="")。
    //   故切会话前必须先确保侧边栏展开, 并在展开后重取一次。
    function sidebarItemsReady() {
        var items = document.querySelectorAll('gem-nav-list-item[data-test-id="conversation"]');
        if (!items.length) return false;
        for (var i = 0; i < items.length; i++) {
            if (items[i].querySelector('a[href]')) return true;   // 有一个渲染出链接就够
        }
        return false;
    }
    function ensureSidebar() {
        if (sidebarItemsReady()) return Promise.resolve('already-open');
        var how = expandSidebar();
        return waitFor(function () { return sidebarItemsReady() ? true : null; }, 3000)
            .then(function (ok) { return ok ? 'opened:' + (how || 'unknown') : 'FAILED:' + (how || 'no-button'); });
    }
    function switchConv(convId) {
        var want = String(convId || '').trim();
        if (!want) return Promise.resolve({ ok: false, note: 'convId 为空' });
        var bare = want.replace(/^c_/, '');
        return ensureSidebar().then(function (sb) {
            var cands = convCandidates();
            var hit = null;
            for (var i = 0; i < cands.length; i++) {
                var k = cands[i].key;
                if (k.indexOf(want) >= 0 || (bare.length > 6 && k.indexOf(bare) >= 0)) { hit = cands[i]; break; }
            }
            var summary = cands.slice(0, 12).map(function (c) { return c.tag + ':' + c.key.slice(0, 46); }).join(' | ') || 'no-candidates';
            if (!hit) {
                // 刻意不做 location.href 跳转兜底: 整页跳转会销毁扩展上下文, 使本次回捞的
                //   postMessage 永远回不来(bridge 只能超时), 反而把一个可诊断的失败变成哑失败。
                //   如实报"未找到"+候选清单+侧边栏状态 —— 这就是下一轮修选择器的直接依据。
                return { ok: false, note: '未找到匹配的会话项', sidebar: sb, candidates: summary };
            }
            try { (hit.el.querySelector('a[href]') || hit.el).click(); } catch (e) { }
            return sleep(2000).then(function () {
                return { ok: true, via: 'click:' + hit.tag + ':' + hit.key.slice(0, 30), sidebar: sb, candidates: summary };
            });
        });
    }

    // ── 视频结果回捞 ────────────────────────────────────────────────────────
    // 背景(用户实测确认): /v1/video 的生成是异步的 —— 提交后页面立刻回"正在生成视频,
    //   这可能需要几分钟", 真正的视频过几分钟才出现在会话里。因此单次请求永远拿不到成品,
    //   必须事后回捞。本函数只读 DOM, 不触发任何生成, 可安全反复调用。
    //
    // 两种链接的可取性不同, 必须如实标注, 否则调用方会把取不到的链接当成品:
    //   blob:  → 仅页面上下文有效, 转发器(Node)取不到, 只能提示用户在页面下载
    //   http(s) → 可直接下载
    function isVideoUrl(u) { return /^https?:/i.test(u) || /^blob:/i.test(u); }
    function readVideos() {
        var out = [], seen = {};
        function add(u, kind, extra) {
            if (!u || !isVideoUrl(u)) return;
            var key = u.slice(0, 120);
            if (seen[key]) return;
            seen[key] = 1;
            out.push({ url: u, kind: kind, source: extra || '', fetchable: /^https?:/i.test(u) });
        }
        // 1) <video> 及其 <source>
        var vs = document.querySelectorAll('video');
        for (var i = 0; i < vs.length; i++) {
            add(vs[i].getAttribute('src'), 'video', 'video[src]');
            add(vs[i].currentSrc, 'video', 'video.currentSrc');
            var ss = vs[i].querySelectorAll('source');
            for (var j = 0; j < ss.length; j++) add(ss[j].getAttribute('src'), 'video', 'source[src]');
            var po = vs[i].getAttribute('poster');
            if (po) add(po, 'poster', 'video[poster]');
        }
        // 2) 下载链接: 视频成品通常挂在 googleusercontent / contribution 的 download 上
        var as = document.querySelectorAll('a[href]');
        for (var k = 0; k < as.length; k++) {
            var h = as[k].getAttribute('href') || '';
            if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(h) || /videoplayback|video_generation|contribution\.usercontent/i.test(h)) {
                add(h, 'download', 'a[href]');
            }
        }
        // 3) DOM 文本里的裸链(响应正文里出现过 image/jpeg 那类裸链, 视频同理)
        try {
            var txt = document.body ? (document.body.innerText || '') : '';
            var re = /https?:\/\/[^\s"'<>)]+\.(?:mp4|webm|mov)[^\s"'<>)]*/gi, m;
            while ((m = re.exec(txt))) add(m[0], 'text', 'body.innerText');
        } catch (e) { }
        return out;
    }
    // 给回捞结果附上会话诊断, 便于判断"还没生成好"还是"选择器不对"
    //   convId 非空时先切回该会话再扫 —— 视频生成期间页面可能已被后续请求切走。
    function videoReport(convId) {
        var pre = Promise.resolve(null);
        if (convId) pre = switchConv(convId);
        return pre.then(function (sw) {
            return sleep(600).then(function () {
                var v = readVideos();
                var conv = (location.pathname || '').replace(/^\/u\/\d+/, '');
                var busy = false;
                try {
                    var bs = document.querySelectorAll('button,[aria-label]');
                    for (var i = 0; i < bs.length; i++) {
                        var al = bs[i].getAttribute('aria-label') || '';
                        if (/stop response|正在生成|generating/i.test(al + ' ' + (bs[i].textContent || ''))) { busy = true; break; }
                    }
                } catch (e) { }
                var r = {
                    count: v.length,
                    fetchable: v.filter(function (x) { return x.fetchable; }).length,
                    videos: v.slice(0, 6),
                    conv: conv,
                    generating: busy,
                    where: conv,
                    note: v.length ? ''
                        : (busy ? '仍在生成中, 稍后再试' : '未在页面找到视频: 可能尚未生成完, 或已切走会话'),
                };
                if (sw) r.switch = sw;   // 切会话的结果(含失败时的候选清单, 供精确修选择器)
                // 切会话失败时附上真机结构取证 —— 下一轮据此精确修, 不再靠猜
                if (sw && !sw.ok) { try { r.convProbe = convProbe(); } catch (e) { r.convProbe = { err: e.message }; } }
                return r;
            });
        });
    }

    var NEWCHAT_TEXT = /new chat|new conversation|新对话|新聊天|新しいチャット|新建对话/i;

    // 当前视图标识 + 侧栏状态。新建会话会改变 pathname, 这是"到底换了没有"的直接判据
    //   —— 之前只看 newchat 策略名, 策略命中不等于真跳转(实测 newchat:testid 仍 served 小模型)。
    function uiWhere() { return (location.pathname || '/').replace(/^\/u\/\d+/, '') || '/'; }
    // 仅看 pathname 会误判: 本就停在 /app 时点 New chat, pathname 不变。
    // 故把"会话轮次数"一并纳入视图指纹, 两者任一变化即视为换会话成功。
    function uiTurnCount() {
        var sels = ['conversation-turn', 'model-response', 'user-query', '.conversation-container'];
        var n = 0;
        for (var i = 0; i < sels.length; i++) {
            var k = document.querySelectorAll(sels[i]).length;
            if (k > n) n = k;
        }
        return n;
    }
    function uiFingerprint() { return uiWhere() + '#' + uiTurnCount(); }
    function rectOf(el) {
        try { var b = el.getBoundingClientRect(); return Math.round(b.width) + 'x' + Math.round(b.height); }
        catch (e) { return '?'; }
    }
    // 侧栏折叠时 New chat 节点仍在 DOM 但尺寸为 0, click() 是空操作。
    // typeAndSend 对发送按钮做了可见性检查, newChat 之前漏了 —— 这里补上。
    // 新建会话的入口。实测当前真机 DOM 里**没有** new-chat-button 这个 test-id
    //   (旧写法两条全部落空), 真实结构是 gem-nav-list-item 里的 <a href="/app">,
    //   其 aria-label 为「发起新对话」。故这里补上 href 与多语言 aria 两条判据。
    function newChatEl() {
        return document.querySelector('[data-test-id="new-chat-button"]')
            || document.querySelector('[data-test-id*="new-chat" i]')
            || document.querySelector('gem-nav-list-item a[href="/app"], a[href$="/app"]')
            || (function () {
                var as = document.querySelectorAll('[aria-label]');
                for (var i = 0; i < as.length; i++) {
                    if (NEWCHAT_TEXT.test(as[i].getAttribute('aria-label') || '')) return as[i];
                }
                return null;
            })();
    }
    function expandSidebar() {
        // 文档记录 79 的真机按钮清单里有 aria-label="Open sidebar" 与 "Close sidebar",
        //   这两个是本页面的实际控件, 故排在最前; 其余为兜底。
        // 判据从文案改为图标名。中文界面下 aria-label 是「打开边栏」, 旧写法搜
        //   'Open sidebar' 恒失配 —— 侧栏打不开, 后面的会话项全是空壳(实测 22 个
        //   条目全无子节点), 切会话/新会话于是全链路失败。
        // 注意: 不能按 data-test-id="side-nav-sparkle-button" 找 —— 实测那个 test-id
        //   同时挂在两个元素上: 真正的展开 <button> 与顶部的 logo <a href="/">
        //   (aria-label「Gemini – 发起新对话」)。querySelector 取到哪个取决于文档顺序,
        //   取到 logo 就会跳首页, 既没展开侧栏又把当前会话切走。
        //   展开按钮的 mat-icon 是 side_nav_expand(收起态) / side_nav(展开态), 唯一可靠。
        var byIcon = document.querySelector('button mat-icon[data-mat-icon-name="side_nav_expand"]');
        if (byIcon) {
            var hb = byIcon.closest('button') || byIcon.parentElement;
            if (hb) { try { hb.click(); } catch (e0) { } return 'icon:side_nav_expand'; }
        }
        var cands = ['button[aria-label="打开边栏"]',
            'button[aria-label="Open sidebar"]',
            'button[aria-label*="Open sidebar" i]',
            'button[data-test-id="side-nav-menu-button"]',
            'button[data-test-id="expand-side-nav"]',
            'button[aria-label="Main menu"]',
            'button[aria-label*="Expand" i]'];
        for (var i = 0; i < cands.length; i++) {
            var e = document.querySelector(cands[i]);
            if (e) { try { e.click(); } catch (x) { } return cands[i]; }
        }
        return null;
    }

    // New chat 的第一策略命中 [data-test-id="new-chat-button"], 它是个自定义元素
    //   (gem-nav-list-item), 真正的 Angular 路由锚点是它内部的 <a href="/app">。
    //   实测: 点外层自定义元素是空操作(URL 不变), 点内部 <a> 才真正切到新会话
    //   —— 这正是「每轮都落回旧会话、上下文被污染」的根因。
    // 故点击前统一把命中元素解析成「可点节点」: <a>/<button> 原样返回;
    //   自定义元素则下钻到内部的 a[href] 或 button。
    function clickableOf(el) {
        if (!el) return el;
        try {
            var t = el.tagName ? String(el.tagName).toLowerCase() : '';
            if (t === 'a' || t === 'button') return el;
            var inner = el.querySelector('a[href]') || el.querySelector('button');
            return inner || el;
        } catch (e) { return el; }
    }
    function newChat() {
        var strategies = [
            ['testid', function () { return document.querySelector('[data-test-id="new-chat-button"]'); }],
            ['testid*', function () { return document.querySelector('[data-test-id*="new-chat" i]'); }],
            ['href', function () {
                var as = Array.prototype.slice.call(document.querySelectorAll('a[href]'));
                return as.filter(function (a) { return /^\/u\/\d+\/app\/?$|^\/app\/?$/.test(a.getAttribute('href') || ''); })[0];
            }],
            ['aria', function () {
                var all = Array.prototype.slice.call(document.querySelectorAll('[aria-label]'));
                return all.filter(function (x) { return NEWCHAT_TEXT.test(x.getAttribute('aria-label') || ''); })[0];
            }],
            ['text', function () {
                var all = Array.prototype.slice.call(document.querySelectorAll('button,a,[role="button"],side-nav-action-button,gem-icon-button'));
                return all.filter(function (x) { return NEWCHAT_TEXT.test((x.textContent || '').trim()); })[0];
            }]
        ];
        function tryOnce() {
            for (var i = 0; i < strategies.length; i++) {
                var el = null;
                try { el = strategies[i][1](); } catch (e) { }
                if (el) return { name: strategies[i][0], el: clickableOf(el) };
            }
            return null;
        }
        var before = uiFingerprint();
        var hit = tryOnce();
        if (!hit) {
            // 全失败: 报出所有可能是"新建"的候选(含标签名), 便于按真实 DOM 精确修
            var cands = Array.prototype.slice.call(document.querySelectorAll('[data-test-id],[aria-label],a[href],[role="button"]'))
                .map(function (x) {
                    var id = x.getAttribute('data-test-id') || x.getAttribute('aria-label') || x.getAttribute('href') || '';
                    return x.tagName.toLowerCase() + ':' + id;
                })
                .filter(function (s) { return /new|chat|app|新|对话|conversation/i.test(s); })
                .slice(0, 10);
            return Promise.resolve('newchat:NONE[' + (cands.join(' | ') || 'no-candidates') + ']');
        }
        var r0 = rectOf(hit.el);
        var zero = /^0x0$/.test(r0);
        var exp = null;
        if (zero) {
            // 侧栏展开有 CSS 过渡, 展开后立刻读 rect 仍是 0x0, 必须等它长出来再点
            exp = expandSidebar();
            return waitFor(function () {
                var e = newChatEl();
                if (!e) return null;
                var r = rectOf(e);
                return /^0x0$/.test(r) ? null : e;
            }, 2500).then(function (el2) {
                if (el2) { hit = { name: hit.name + '+expand', el: clickableOf(el2) }; }
                try { hit.el.click(); } catch (e) { }
                return afterClick();
            });
        }
        try { hit.el.click(); } catch (e) { }
        return afterClick();

        function afterClick() {
            var tag = 'newchat:' + hit.name + '(tag=' + hit.el.nodeName + ',rect=' + rectOf(hit.el) + (exp ? ',expand=' + exp : '') + ')';
            // 视图指纹只作诊断, 不作成败判据 —— 它区分不了"已经是空会话"与"点了没反应"。
            // 实测 UNCHANGED(/app#0) 的真正含义: 点击前后轮次都是 0, 即页面本就在全新空会话上,
            //   此时点 New chat 是合法 no-op, 而会话 id 每次仍会变(conv 字段可证)。
            //  旧写法把它与"点了没重置掉旧内容"报成同一个 UNCHANGED, 平白制造假警报。
            // 指纹本身也不可信: uiTurnCount 的选择器未经实测, 且本函数在新会话建立前就读它,
            //   轮次数本来就不会变。故这里只报"点了什么", 不再给换会话成功/失败的结论 ——
            //   真正的判据是 StreamGenerate 响应里的 conv id(p[1]), 那才是实测确定的事实。
            var conv0 = convFromUrl();
            return sleep(900).then(function () {
                var conv1 = convFromUrl();
                // 换会话成功的直接判据: 会话段变化(地址栏是给人看的, 最可信)。
                //   旧写法用 uiFingerprint, 它区分不了「点了没反应」与「本就在新会话」。
                var verdict = (conv1 !== conv0)
                    ? ' ->conv ' + (conv0 || 'none') + '=>' + (conv1 || 'none')
                    : ' ->conv-unchanged(' + (conv0 || 'none') + ')';
                return tag + verdict;
            });
        }
    }
    function turnCountOf(fp) { var m = /#(\d+)$/.exec(fp || ''); return m ? Number(m[1]) : -1; }
    // 轮询等待元素出现: New chat 会重建 DOM, 固定 sleep 太脆(实测 send:FAILED 就是抓到旧节点)
    function waitFor(fn, ms) {
        return new Promise(function (resolve) {
            var t0 = Date.now();
            (function tick() {
                var v = null;
                try { v = fn(); } catch (e) { }
                if (v) return resolve(v);
                if (Date.now() - t0 > ms) return resolve(null);
                setTimeout(tick, 120);
            })();
        });
    }
    // 选择器按实测优先级排列, 逐个兜底; 返回 {el, hit} 以便失败时能报出命中情况
    function findEditor() {
        var sels = ['.ql-editor', 'rich-textarea .ql-editor', 'div[contenteditable="true"]', 'textarea'];
        for (var i = 0; i < sels.length; i++) {
            var e = document.querySelector(sels[i]);
            if (e) return { el: e, hit: sels[i] };
        }
        return null;
    }
    function findSend() {
        // 文档实测: Send 不是原生 button, 而是自定义元素 gem-icon-button.send-button, 内部才包 button
        // .send-button 是 CSS class, 不受语言影响, 故排最前(实测中文界面下它仍命中);
        //   aria-label 判据补上中文「发送」, 并加一条图标判据(data-mat-icon-name=arrow_upward,
        //   实测发送态图标就是它 —— 这个也不随语言变)。
        var sels = ['gem-icon-button.send-button button', '.send-button',
            'button.send-button', 'gem-icon-button.send-button',
            'button[aria-label="Send message"]', 'button[aria-label="发送"]',
            'button[aria-label*="Send" i]'];
        for (var i = 0; i < sels.length; i++) {
            var e = document.querySelector(sels[i]);
            if (!e) continue;
            var dis = e.disabled === true;
            if (!dis && typeof e.getAttribute === 'function' && e.getAttribute('aria-disabled') === 'true') dis = true;
            return { el: e, hit: sels[i], disabled: dis };
        }
        return null;
    }
    function setEditorText(el, text) {
        el.focus();
        try {
            var r = document.createRange(); r.selectNodeContents(el);
            var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
            document.execCommand('delete');
        } catch (e) { }
        document.execCommand('insertText', false, text);
        // Quill 有时不接收 execCommand, 内容为空时退回直接改 DOM 再补发 input 事件
        var got = (el.value != null ? el.value : el.textContent) || '';
        if (got.indexOf(text.slice(0, 8)) < 0) {
            if (el.value != null) el.value = text;
            else el.textContent = text;
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return ((el.value != null ? el.value : el.textContent) || '').length;
    }
    function typeAndSend(prompt) {
        return waitFor(findEditor, 8000).then(function (ed) {
            if (!ed) return { ok: false, diag: 'editor:NONE' };
            var len = setEditorText(ed.el, prompt);
            // 正文没进去就绝不点发送 —— 否则会往会话里发一条只有标记的空消息(实测发生过)
            var head = prompt.slice(0, 6);
            if (len < head.length || ((ed.el.value != null ? ed.el.value : ed.el.textContent) || '').indexOf(head) < 0) {
                return { ok: false, diag: 'editor:EMPTY ed=' + ed.hit + ' len=' + len };
            }
            return waitFor(findSend, 5000).then(function (sb) {
                if (!sb) return { ok: false, diag: 'send:NONE ed=' + ed.hit + ' len=' + len };
                var tg = sb.el;
                try { tg.scrollIntoView({ block: 'center' }); } catch (e) { }
                var b = tg.getBoundingClientRect();
                if (!b.width && !b.height) return { ok: false, diag: 'send:hidden ' + sb.hit + ' len=' + len };
                // 只点一次。旧写法在合成序列里已经派发过一次 'click', 末尾又 tg.click(),
                //   等于双击 —— 发送按钮是提交型控件, 双击 = 发出去又被立刻撤回:
                //   表现为"send:OK 但消息没发、编辑器里文字还在、随后采不到任何记录(NO_CHANNEL)"。
                //   实测对照: 走旧序列无效; 单独 tg.click() 则 user-query 0->1、编辑器清空。
                //   这条与界面语言无关, 之前中文判据全灭、根本走不到发送, 所以一直没暴露。
                try { tg.click(); } catch (e) { }
                // 只报"点了"不算数: 必须确认真的发出去了, 否则会把"点了没反应"当成功,
                //   让调用方白等两分钟再报超时。
                //   判据用 user-query 的数量: 只有"用户消息真正进了会话"它才会 +1, 是硬事实。
                //   踩过的两个坑:
                //     a) 不能用 uiTurnCount(): 它取若干选择器的最大值, 其中 .conversation-container
                //        常驻存在, 于是发送后计数不变 —— 明明发出去了也判失败(实测)。
                //     b) 不能复用上面那个 ed.el 读文本: 发送后 Angular 会把编辑器节点换成新的,
                //        旧节点脱离文档、textContent 仍是旧文字, 永远等不到"清空"(实测)。
                //   故编辑器一律用 findEditor() 现取现读。
                var qBefore = document.querySelectorAll('user-query').length;
                return waitFor(function () {
                    if (document.querySelectorAll('user-query').length > qBefore) return 'sent';
                    var cur = findEditor();
                    if (!cur) return null;
                    var v = ((cur.el.value != null ? cur.el.value : cur.el.textContent) || '');
                    return v.trim() ? null : 'sent';
                }, 8000).then(function (v) {
                    if (!v) return { ok: false, diag: 'send:NOEFFECT(点击后 user-query 未增加且输入框未清空) ' + sb.hit + ' ed=' + ed.hit + ' len=' + len };
                    return { ok: true, diag: 'send:' + sb.hit + ' ed=' + ed.hit + ' len=' + len + (sb.disabled ? ' DISABLED' : '') };
                });
            });
        });
    }

    // ── 直连发送(后台可用) ─────────────────────────────────────────────────
    // 为什么要有它: 走 DOM 点发送按钮这条路, 在标签页 hidden 时彻底失效 ——
    //   实测即使伪造 visibilityState/hasFocus、把 rAF 用 setTimeout 顶替、动画 finish(),
    //   点击事件确实到达按钮(clickSeen=true), 但网络层 0 请求, 发送逻辑根本没被驱动。
    //   这不是"按钮点不到", 是整条 UI 发送链路依赖可见标签页的事件/动画帧, 后台救不活。
    // 所以生产环境(标签页必然在后台)必须绕开 UI, 直接复刻页面自己发的 StreamGenerate 请求。
    //   鉴权沿用页面登录态(cookie 自动带) + at(SNlM0e, CSRF) —— 与前台无关, 纯 HTTP。
    // 这套请求结构(81 位 inner 数组 + x-goog-ext-* 模型头)对照 Gemini-API 逆向:
    //   缺了 x-goog-ext-525001261-jspb 模型选择头, StreamGenerate 直接 400 —— 这正是
    //   早期"能拿 at 但发不出去"的根因。补上后实测后台 200、正文与 conv 正常产出。
    function uuidUpper() {
        try { return String(crypto.randomUUID()).toUpperCase(); } catch (e) { }
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            var r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        }).toUpperCase();
    }
    // 模型头 x-goog-ext-525001261-jspb:
    //   [1,null,null,null,"<modeId>",null,null,0,[4,5,6,8],null,null,<capTail>,null,null,<modelNum>,<streamFlag>,<sessionid>]
    //   streamFlag 恒为 1；modelNum=家族(1 flash / 3 pro / 6 flash-lite)；capTail=档位(1 基础 / 4 Plus / 2 Advanced)。
    function modelHeaderFor(modeId, capTail, modelNum, sessionid) {
        return [1, null, null, null, modeId || 'cf41b0e0dd7d53e5', null, null, 0, [4, 5, 6, 8], null, null,
            (capTail == null ? 1 : capTail), null, null, (modelNum == null ? 6 : modelNum), 1, sessionid];
    }
    // 构造 81 位 inner 请求数组(字段位置对照 Gemini-API _generate)。
    function buildInner(prompt, lang, cid, rid, rcid, modelNum, extThink, featureMode) {
        var a = new Array(81);
        for (var i = 0; i < 81; i++) a[i] = null;
        a[0] = [prompt, 0, null, null, null, null, 0];
        a[1] = [lang || 'zh-CN'];
        a[2] = (cid || rid || rcid) ? [cid || '', rid || '', rcid || '', null, null, null, null, null, null, ''] : ['', '', '', null, null, null, null, null, null, ''];
        a[6] = [1];
        a[7] = 1;
        a[10] = 1;
        a[11] = 0;
        a[17] = [[0]];
        a[18] = 0;
        a[27] = 1;
        a[30] = [4];
        a[41] = [1];
        a[53] = 0;
        a[61] = [];
        a[68] = 1;
        a[79] = (modelNum == null ? 6 : modelNum);
        a[80] = extThink ? 2 : 1;
        // 第 50 位(userSelectedFeatureMode): 前端 _.eHe = _.Og(a,50,b), 落到 JSON 数组下标 49。
        //   实测: 仅此一项 = 40, 其余(短模型头 + modeId cf41…)不变, 服务端返回 served="Helium"。
        if (featureMode != null) a[49] = featureMode;
        a[59] = uuidUpper();
        return a;
    }
    // 解析 StreamGenerate 流式响应: 逐块 JSON.parse, 取正文/思考/served/conv。
    function parseGenResponse(raw) {
        var blocks = [], L = String(raw || '').split(NL);
        for (var i = 0; i < L.length; i++) {
            var t = L[i].trim(), n = Number(t);
            if (t !== '' && Number.isInteger(n) && n >= 0) {
                var nx = L[i + 1];
                if (nx && nx[0] === '[') { try { blocks.push(JSON.parse(nx)); i++; } catch (e) { } }
            }
        }
        var text = '', thinking = '', served = null, conv = null, rid = null, cid = null;
        for (var b = 0; b < blocks.length; b++) {
            var arr = blocks[b];
            if (!Array.isArray(arr)) continue;
            for (var f = 0; f < arr.length; f++) {
                var rec = arr[f];
                if (!Array.isArray(rec) || rec[0] !== 'wrb.fr') continue;
                var p; try { p = JSON.parse(rec[2]); } catch (e) { continue; }
                if (!Array.isArray(p)) continue;
                if (typeof p[42] === 'string') served = p[42];
                if (Array.isArray(p[1])) { cid = cid || p[1][0] || null; rid = rid || p[1][1] || null; }
                if (p[26] != null) { var ta = []; leaves(p[26], ta); var tj = ta.join(''); if (tj.length >= text.length) text = tj; }
                // BUG 修复: 同上, 思考只取真实位 payload[4][0][37]; 空则无思考。
                if (p[4] != null && Array.isArray(p[4]) && Array.isArray(p[4][0]) && Array.isArray(p[4][0][37])) {
                    var th = []; leaves(p[4][0][37], th); var thj = th.join(NL + NL); if (thj.length >= thinking.length) thinking = thj;
                }
            }
        }
        return { text: text, thinking: stripRc(thinking), served: served, conv: cid ? (String(cid).indexOf('c_') === 0 ? cid : 'c_' + cid) : null, rid: rid, cid: cid };
    }
    // 直连发送: 一次 POST StreamGenerate, 返回 Promise<{ok,text,thinking,served,conv,diag}>。
    function directGenerate(prompt, opts) {
        opts = opts || {};
        var at = getAt();
        if (!at) return Promise.reject(new Error('NO_AT: 未能取得 at(CSRF)，请让页面加载完成或先手动发过一条消息'));
        var lang = opts.lang || 'zh-CN';
        try { var tl = (document.documentElement && document.documentElement.lang); if (tl) lang = tl; } catch (e) { }
        var reqid = Math.floor(Math.random() * 900000) + 10000;
        var sessionid = uuidUpper();
        var spec = tierSpec(opts.model) || tierSpec(TIER_DEFAULT);
        var modeId = spec.modeId, modelNum = spec.modelNum, capTail = spec.capTail;
        var inner = buildInner(prompt, lang, opts.cid || '', opts.rid || '', opts.rcid || '', modelNum, !!opts.extendedThinking, spec.featureMode);
        var mh = modelHeaderFor(modeId, capTail, modelNum, sessionid);
        var params = 'hl=' + encodeURIComponent(lang) + '&_reqid=' + reqid + '&rt=c';
        if (W.cfb2h) params += '&bl=' + encodeURIComponent(W.cfb2h);
        if (W.FdrFJe) params += '&f.sid=' + encodeURIComponent(W.FdrFJe);
        var url = 'https://gemini.google.com' + IDX + '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?' + params;
        var body = 'at=' + encodeURIComponent(at) + '&f.req=' + encodeURIComponent(JSON.stringify([null, JSON.stringify(inner)]));
        var headers = {
            'content-type': 'application/x-www-form-urlencoded;charset=utf-8',
            'origin': 'https://gemini.google.com',
            'referer': 'https://gemini.google.com/',
            'x-same-domain': '1',
            'x-goog-ext-525001261-jspb': JSON.stringify(mh),
            'x-goog-ext-73010989-jspb': '[0]',
            'x-goog-ext-73010990-jspb': '[0,0,0]',
            'x-goog-ext-525005358-jspb': JSON.stringify([inner[59], 1])
        };
        return fetch(url, { method: 'POST', headers: headers, body: body, credentials: 'include' }).then(function (r) {
            return r.text().then(function (raw) {
                if (r.status !== 200) {
                    return { ok: false, diag: 'HTTP ' + r.status + ' ' + String(raw).replace(/\s+/g, ' ').slice(0, 160) };
                }
                var sc = parseGenResponse(raw);
                if (!sc.text) return { ok: false, diag: 'EMPTY_TEXT rawLen=' + String(raw).length + ' head=' + String(raw).replace(/\s+/g, ' ').slice(0, 160), served: sc.served, conv: sc.conv };
                return { ok: true, text: sc.text, thinking: sc.thinking, served: sc.served, conv: sc.conv, rid: sc.rid, cid: sc.cid, diag: 'direct:200 len=' + sc.text.length };
            });
        });
    }

    // 直连版 runTask: 完全不碰 DOM 发送链路。
    //   - 模型: 只作为请求头里的档位(auto/flash-lite=cf41…；flash/pro 免费账号会被服务端兜底)。
    //   - 等级/工具: 直连接口不含这两者的写入位(它们是会话级 UI 状态), 如实忽略并在日志里标注。
    //   - 可见性无关: 后台标签页同样可发, 这是本路径存在的全部意义。
    function runTaskDirect(t) {
        if (!t || typeof t.prompt !== 'string' || !t.prompt.trim()) {
            return Promise.resolve({ text: '', thinking: '', served: 'BAD_TASK', rpc: 'task:EMPTY_PROMPT', conv: null });
        }
        var _tspec = tierSpec(t.model); var log = ['mode:' + (_tspec ? _tspec.tier : 'auto'), 'direct(后台可用)'];
        return directGenerate(t.prompt, { model: t.model, lang: t.lang }).then(function (r) {
            log.push((r.ok ? 'direct:OK' : 'direct:FAIL') + '[' + r.diag + ']');
            return { text: r.text || '', thinking: r.thinking || '', served: r.ok ? (r.served || (_tspec ? _tspec.tier : 'auto')) : 'DIRECT_FAILED', conv: r.conv || null, rid: r.rid || null, rpc: log.join(' | ') };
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
    }

    // ── 导出当前会话: 全部消息转 Markdown, 图片转 JPG ─────────────────────────
    // 需求: 把「当前所在会话」的所有消息导出为一个 md; 会话里若有图片, 图片导出为 jpg,
    //   并在 md 的对应位置留占位符(![图片 N](img-N.jpg))。
    //
    // 为什么不在页面里直接触发浏览器下载, 而把内容回传给 relay 由它落盘:
    //   1) md 与图片必须落在同一目录, 占位符才指得到; 而连续触发多个 <a download> 会被浏览器的
    //      「多文件下载」拦截挡掉(只落第一个), 于是还得自己打 zip —— 用户拿到的是压缩包, 不是文件。
    //   2) 标签页在后台时程序化下载会不会被拦, 我无法在不看下载目录的前提下确认;
    //      而 relay 写盘是可读可查的事实, 路径能直接回给调用方。
    //   所以本函数只做「读 DOM + 转文本/转 jpg」, 写盘交给 relay 处理 /export 的应答。
    //
    // 真机结构依据(会话 c_e99336278874ef07, 23 条消息):
    //   轮次容器 = div.conversation-container, 内含 user-query + model-response;
    //   用户文本 = user-query .query-text(其内 .cdk-visually-hidden 是「你说 …」屏幕阅读器标签,
    //     必须跳过, 否则每条提问前会多一句重复);
    //   用户附件 = user-query-file-preview button[aria-label](文件名含扩展名)与 [data-test-id=filename-label](不含);
    //   回答正文 = model-response-content > structured-content-container;
    //   生成图 = model-response 内的 img(父节点 button.image-button), 两种链接, 取法不同:
    //     blob:   → 页面内 fetch 被 CSP 拦(实测 Failed to fetch), 只能 canvas 重编码;
    //     https:  → 直接 canvas 会被标脏(lh3.googleusercontent 不回 CORS 头), 改为先 fetch(带登录 cookie)再画。
    //   必须排除的装饰图: 附件类型图标(drive-thirdparty, 32x32)、步骤品牌 logo(gstatic, 192x192)。
    var MD_BLOCK_TAGS = { div: 1, section: 1, article: 1, figure: 1, details: 1, summary: 1, header: 1, footer: 1, main: 1, nav: 1, form: 1 };

    function mdSkipEl(el) {
        var cl = String(el.className && el.className.baseVal != null ? el.className.baseVal : (el.className || ''));
        if (cl.indexOf('cdk-visually-hidden') >= 0) return true;   // 屏幕阅读器标签
        var tag = String(el.tagName || '').toLowerCase();
        if (tag === 'mat-icon' || tag === 'gem-icon' || tag === 'svg' || tag === 'script' || tag === 'style') return true;
        return false;
    }
    // 行内元素 → markdown 行内语法。块级元素若被 inline 遇到, 内容直接扁平化(不丢字)。
    function mdInline(n, ctx) {
        var out = '';
        for (var i = 0; i < n.childNodes.length; i++) {
            var c = n.childNodes[i];
            if (c.nodeType === 3) { out += String(c.nodeValue).replace(/\u00a0/g, ' '); continue; }
            if (c.nodeType !== 1) continue;
            var tag = String(c.tagName || '').toLowerCase();
            if (tag === 'br') { out += NL; continue; }
            if (tag === 'img') { var im = imgToken(c, ctx); if (im) out += im; continue; }
            if (mdSkipEl(c)) continue;
            var inner = mdInline(c, ctx);
            if (tag === 'strong' || tag === 'b') out += inner.trim() ? '**' + inner.trim() + '**' : inner;
            else if (tag === 'em' || tag === 'i') out += inner.trim() ? '*' + inner.trim() + '*' : inner;
            else if (tag === 'del' || tag === 's' || tag === 'strike') out += inner.trim() ? '~~' + inner.trim() + '~~' : inner;
            else if (tag === 'code') out += inner.trim() ? '`' + inner.trim() + '`' : inner;
            else if (tag === 'a') {
                var h = c.getAttribute('href') || '', t = inner.trim() || h;
                out += (/^https?:/i.test(h) && t) ? '[' + t + '](' + h + ')' : t;
            } else out += inner;
        }
        return out;
    }
    function codeLangOf(pre) {
        var c = pre.querySelector('code') || pre;
        var m = /language-([A-Za-z0-9_+#-]+)/.exec(String(c.className || ''));
        return m ? m[1] : '';
    }
    function mdList(el, ctx, indent) {
        var ordered = String(el.tagName || '').toLowerCase() === 'ol';
        var lines = [], n = 0;
        for (var i = 0; i < el.children.length; i++) {
            var li = el.children[i];
            if (String(li.tagName || '').toLowerCase() !== 'li') continue;
            n++;
            var buf = '', nested = [];
            for (var j = 0; j < li.childNodes.length; j++) {
                var c = li.childNodes[j];
                if (c.nodeType === 3) { buf += String(c.nodeValue).replace(/\u00a0/g, ' '); continue; }
                if (c.nodeType !== 1) continue;
                if (mdSkipEl(c)) continue;
                var tag = String(c.tagName || '').toLowerCase();
                if (tag === 'ul' || tag === 'ol') { nested.push(mdList(c, ctx, indent + '    ')); continue; }
                if (tag === 'p' || MD_BLOCK_TAGS[tag]) {
                    var sub = mdBlocks(c, ctx);
                    buf += sub.length ? (' ' + sub.join(' ')) : mdInline(c, ctx);
                    continue;
                }
                buf += mdInline(c, ctx);
            }
            var txt = buf.replace(/[ \t]*\n[ \t]*/g, ' ').replace(/\s{2,}/g, ' ').trim();
            lines.push(indent + (ordered ? (n + '. ') : '- ') + txt);
            for (var k = 0; k < nested.length; k++) if (nested[k]) lines.push(nested[k]);
        }
        return lines.join(NL);
    }
    // 容器判据: 用「含块级后代」而不是「标签名在白名单里」。
    //   实测表格外面包着 table-block > response-element > div > div, 这些自定义元素都不在白名单里,
    //   按标签名判断会把它们当行内元素, 整张表于是被压成一行无结构的文字(第一版就这么踩了)。
    var MD_BLOCK_DESC = 'p,ul,ol,pre,table,blockquote,h1,h2,h3,h4,h5,h6,hr,li,tr,code-block';
    function mdIsContainer(el) {
        var tag = String(el.tagName || '').toLowerCase();
        if (MD_BLOCK_TAGS[tag]) return true;
        return !!el.querySelector(MD_BLOCK_DESC);
    }
    function mdTable(el, ctx) {
        var rows = el.querySelectorAll('tr'), out = [];
        for (var i = 0; i < rows.length; i++) {
            var cells = rows[i].children, vals = [];
            for (var j = 0; j < cells.length; j++) {
                var tag = String(cells[j].tagName || '').toLowerCase();
                if (tag !== 'td' && tag !== 'th') continue;
                vals.push(mdInline(cells[j], ctx).replace(/\s*\n\s*/g, ' ').trim().replace(/\|/g, '\\|'));
            }
            if (!vals.length) continue;
            out.push('| ' + vals.join(' | ') + ' |');
            if (i === 0) out.push('| ' + vals.map(function () { return '---'; }).join(' | ') + ' |');
        }
        return out.join(NL);
    }
    // 块级元素 → markdown 块数组。容器类元素递归; 直接含块级子节点的未知元素也递归, 避免丢结构。
    function mdBlocks(n, ctx) {
        var out = [], buf = '';
        function flush() {
            var t = buf.replace(/[ \t]*\n[ \t]*/g, NL).replace(/[ \t]{2,}/g, ' ').trim();
            if (t) out.push(t);
            buf = '';
        }
        for (var i = 0; i < n.childNodes.length; i++) {
            var c = n.childNodes[i];
            if (c.nodeType === 3) { buf += String(c.nodeValue).replace(/\u00a0/g, ' '); continue; }
            if (c.nodeType !== 1) continue;
            var tag = String(c.tagName || '').toLowerCase();
            if (mdSkipEl(c)) continue;
            if (tag === 'br') { buf += NL; continue; }
            if (tag === 'img') { var tk = imgToken(c, ctx); if (tk) { flush(); out.push(tk); } continue; }
            if (tag === 'hr') { flush(); out.push('---'); continue; }
            if (/^h[1-6]$/.test(tag)) {
                flush();
                var ht = mdInline(c, ctx).replace(/\s+/g, ' ').trim();
                if (ht) out.push(new Array(Number(tag.charAt(1)) + 1).join('#') + ' ' + ht);
                continue;
            }
            if (tag === 'p') { flush(); var pt = mdInline(c, ctx).trim(); if (pt) out.push(pt); continue; }
            if (tag === 'pre' || tag === 'code-block') {
                flush();
                out.push('```' + codeLangOf(c) + NL + String(c.textContent || '').replace(/^\n+|\n+$/g, '') + NL + '```');
                continue;
            }
            if (tag === 'ul' || tag === 'ol') { flush(); var lt = mdList(c, ctx, ''); if (lt) out.push(lt); continue; }
            if (tag === 'blockquote') {
                flush();
                var bt = mdBlocks(c, ctx).join(NL + NL);
                if (bt) out.push(bt.split(NL).map(function (l) { return l ? '> ' + l : '>'; }).join(NL));
                continue;
            }
            if (tag === 'table') { flush(); var tb = mdTable(c, ctx); if (tb) out.push(tb); continue; }
            if (mdIsContainer(c)) {
                var sub = mdBlocks(c, ctx);
                if (sub.length) { flush(); for (var s = 0; s < sub.length; s++) out.push(sub[s]); }
                else buf += mdInline(c, ctx);
                continue;
            }
            buf += mdInline(c, ctx);
        }
        flush();
        return out;
    }

    // ── 图片: 只认内容图, 装饰图标一律排除 ────────────────────────────────────
    function imgIsContent(im) {
        var src = String(im.getAttribute('src') || '');
        if (!src) return false;
        if (/^https:\/\/drive-thirdparty\.googleusercontent\.com\//i.test(src)) return false;   // 附件类型图标
        if (/^https:\/\/www\.gstatic\.com\//i.test(src)) return false;                          // 步骤品牌 logo
        var w = im.naturalWidth || 0, h = im.naturalHeight || 0;
        if ((w && w < 120) || (h && h < 120)) return false;                                     // 小图标
        if (im.closest && im.closest('gem-icon, .step-icon, message-actions, .buttons-container-v2, .response-container-footer, .response-container-header')) return false;
        return true;
    }
    // 先在 md 里留一个唯一占位 token, 图片字节之后异步提取再替换:
    //   https 图必须先 fetch 才画得动(canvas 被标脏后 toDataURL 抛 SecurityError), 那一步是异步的。
    function imgToken(im, ctx) {
        if (!ctx || !ctx.pending) return '';
        if (!imgIsContent(im)) return '';
        var tok = '@@GAIMG' + ctx.pending.length + '@@';
        ctx.pending.push({ node: im, tok: tok });
        return tok;
    }
    function canvasJpeg(imgEl) {
        try {
            var w = imgEl.naturalWidth || imgEl.width || 0, h = imgEl.naturalHeight || imgEl.height || 0;
            if (!w || !h) return null;
            var cv = document.createElement('canvas');
            cv.width = w; cv.height = h;
            var g = cv.getContext('2d');
            g.fillStyle = '#ffffff';
            g.fillRect(0, 0, w, h);          // jpg 没有透明通道, 先铺白底, 否则透明区会变黑
            g.drawImage(imgEl, 0, 0, w, h);
            var d = cv.toDataURL('image/jpeg', 0.92);
            return (d && d.indexOf('data:image/jpeg') === 0) ? d : null;
        } catch (e) { return null; }
    }
    function imgToJpeg(im) {
        var src = String(im.getAttribute('src') || '');
        var direct = canvasJpeg(im);
        if (direct) return Promise.resolve(direct);
        if (!/^https?:/i.test(src)) return Promise.resolve(null);
        return fetch(src, { credentials: 'include' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.blob();
        }).then(function (b) {
            return new Promise(function (resolve) {
                var u = URL.createObjectURL(b), im2 = new Image();
                im2.onload = function () { var d = canvasJpeg(im2); try { URL.revokeObjectURL(u); } catch (e) { } resolve(d); };
                im2.onerror = function () { try { URL.revokeObjectURL(u); } catch (e) { } resolve(null); };
                im2.src = u;
            });
        }).then(function (d) { return d || null; }, function () { return null; });
    }

    // ── 一条用户消息 / 一条回答 → markdown ────────────────────────────────────
    function userMd(uq, ctx) {
        var names = [], i, nm;
        var bs = uq.querySelectorAll('user-query-file-preview button[aria-label], user-query-file-preview [data-test-id="filename-label"]');
        for (i = 0; i < bs.length; i++) {
            nm = String(bs[i].getAttribute('aria-label') || bs[i].textContent || '').replace(/\s+/g, ' ').trim();
            if (nm && names.indexOf(nm) < 0) names.push(nm);
        }
        // 同一个附件在 DOM 里出现两处: aria-label「对话.md」与标签文本「对话」—— 只留带扩展名的那个
        var files = names.filter(function (x) {
            for (var k = 0; k < names.length; k++) if (names[k] !== x && names[k].indexOf(x + '.') === 0) return false;
            return true;
        });
        var out = [];
        if (files.length) out.push('> 附件：' + files.join('、'));
        var q = uq.querySelector('.query-text') || uq.querySelector('user-query-content') || uq;
        var bl = mdBlocks(q, ctx);
        if (!bl.length) { var t = String(uq.textContent || '').trim(); if (t) bl = [t]; }
        out = out.concat(bl);
        return out.join(NL + NL) || '_（空消息）_';
    }
    function modelMd(mr, ctx) {
        var root = mr.querySelector('model-response-content') || mr.querySelector('structured-content-container')
            || mr.querySelector('message-content') || mr.querySelector('.markdown');
        var bl = root ? mdBlocks(root, ctx) : [];
        if (!bl.length) { var t = String(mr.textContent || '').trim(); if (t) bl = [t]; }
        return bl.join(NL + NL) || '_（空回答）_';
    }

    // ── 小工具: 文件名 / 时间戳 / data-url 转纯 base64 ────────────────────────
    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function stamp() {
        var d = new Date();
        return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
    }
    function safeName(s) {
        var t = String(s == null ? '' : s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
        if (t.length > 60) t = t.slice(0, 60).trim();
        return t || 'gemini-chat';
    }
    // data:image/jpeg;base64,xxx → xxx。只传 base64 本体: relay 落盘时按 jpg 原样写字节。
    function b64OfDataUrl(d) {
        var s = String(d || ''), i = s.indexOf(',');
        return i < 0 ? '' : s.slice(i + 1);
    }
    function convTitle(convId) {
        // 会话 id 在地址栏里是裸 hex(/app/<hex>), 侧栏属性上是 c_<hex> —— 两种都试。
        //   只试一种会恒不中: 标题于是退化成第一条提问, 文件名跟侧栏对不上(第一版就是这里错了)。
        var bare = String(convId || '').replace(/^c_/, '');
        var ids = [bare, 'c_' + bare];
        try {
            for (var i = 0; i < ids.length; i++) {
                if (!ids[i]) continue;
                var it = document.querySelector('gem-nav-list-item[data-conversation-id="' + ids[i] + '"]');
                if (!it) continue;
                var t = String(it.textContent || '').replace(/\s+/g, ' ').trim();
                if (t) return t;
            }
        } catch (e) { }
        return '';
    }
    // 导出当前会话。opt.conv 非空且与当前会话不同时先切过去(DOM 路径, 需要侧栏可展开)。
    // 返回 {ok, conv, title, md(全文), md_bytes, messages, images:[{name,w,h,b64}], ms} 或 {ok:false, err}。
    function exportCurrentChat(opt) {
        opt = opt || {};
        var t0 = Date.now();
        var want = String(opt.conv || '').trim();
        var cur = convFromUrl() || convFromSidebar();
        var pre = Promise.resolve(null);
        if (want && String(want).replace(/^c_/, '') !== String(cur || '').replace(/^c_/, '')) pre = switchConv(want);
        return pre.then(function (sw) {
            if (sw && !sw.ok) return { ok: false, err: 'SWITCH_FAILED: ' + String(sw.note || '') };
            // 地址栏与会话列表给的都是裸 hex, 统一补成 c_ 形式(与侧栏 data-conversation-id、
            //   与 deleteConversation 的入参一致), 免得同一个会话在不同地方有两个写法。
            var convId = String(convFromUrl() || convFromSidebar() || want || '').trim();
            if (convId && convId.indexOf('c_') !== 0) convId = 'c_' + convId;
            if (!convId) return { ok: false, err: 'NO_CONV: 当前页面不在任何会话里(先打开一个会话再导出)' };
            var conts = document.querySelectorAll('div.conversation-container');
            if (!conts.length) return { ok: false, err: 'NO_TURNS: 当前会话没有可导出的消息(页面可能还没渲染完)' };
            var ctx = { pending: [] }, blocks = [], uN = 0, mN = 0, i, c;
            for (i = 0; i < conts.length; i++) {
                c = conts[i];
                var uq = c.querySelector('user-query'), mr = c.querySelector('model-response');
                if (uq) { uN++; blocks.push('## 用户 ' + uN + NL + NL + userMd(uq, ctx)); }
                if (mr) { mN++; blocks.push('## Gemini ' + mN + NL + NL + modelMd(mr, ctx)); }
            }
            var md = blocks.join(NL + NL);
            var title = convTitle(convId);
            if (!title) {
                // 侧栏没展开时拿不到标题, 退一步用第一条提问当标题(只用于命名文件)
                for (i = 0; i < conts.length && !title; i++) {
                    var q = conts[i].querySelector('.query-text');
                    if (!q) continue;
                    var ps = q.querySelectorAll('p');
                    var pt = ps.length ? String(ps[ps.length - 1].textContent || '').trim() : '';
                    if (pt) title = pt.replace(/\s+/g, ' ').slice(0, 30);
                }
            }
            // 图片逐个异步提取: 串行而非并发, 避免一次把整会话的大图全塞进内存
            var images = [], chain = Promise.resolve();
            ctx.pending.forEach(function (p) {
                chain = chain.then(function () {
                    return imgToJpeg(p.node).then(function (d) {
                        if (!d) {
                            md = md.split(p.tok).join('> [图片导出失败：' + String(p.node.getAttribute('src') || '').slice(0, 80) + ']');
                            return;
                        }
                        var n = images.length + 1, fn = 'img-' + n + '.jpg';
                        images.push({ name: fn, w: p.node.naturalWidth || 0, h: p.node.naturalHeight || 0, b64: b64OfDataUrl(d) });
                        md = md.split(p.tok).join('![图片 ' + n + '](' + fn + ')');
                    }, function () {
                        md = md.split(p.tok).join('> [图片导出失败]');
                    });
                });
            });
            return chain.then(function () {
                var head = [
                    '# ' + (title || 'Gemini 会话'),
                    '',
                    '- 会话 ID：' + convId,
                    '- 导出时间：' + stamp(),
                    '- 消息数：用户 ' + uN + ' · Gemini ' + mN,
                    '- 图片数：' + images.length + (images.length ? '（同目录 img-1.jpg … img-' + images.length + '.jpg）' : ''),
                    '',
                    '---',
                    '',
                ].join(NL);
                var full = head + md + NL;
                return {
                    ok: true, conv: convId, title: title || '',
                    base: safeName(title || ('gemini-chat-' + convId)) + '-' + stamp(),
                    md_name: safeName(title || ('Gemini 会话 ' + convId)) + '.md',
                    md: full, md_bytes: full.length,
                    messages: { user: uN, model: mN },
                    images: images,
                    ms: Date.now() - t0,
                };
            });
        });
    }
    // 时序即生效条件: 模型(账号级)与 等级/工具(会话级)分两次写, New chat 之后必须再写一次
    function runTask(t) {
        return new Promise(function (resolve) {
            // 空 prompt 直接拒绝: 只发标记没有意义, 还会在账号里留垃圾会话
            if (!t || typeof t.prompt !== 'string' || !t.prompt.trim()) {
                resolve({ text: '', thinking: '', served: 'BAD_TASK', rpc: 'task:EMPTY_PROMPT' });
                return;
            }
            var p = t.prompt;
            var rpcLog = [];
            var sgBaseline = Date.now();   // 时间戳基线: 跨 realm 后下标不再是全局单调序
            var sendOk = null;             // null=发送流程尚未走完; false=确定没发出去
            var domBase = null;            // 发送时刻的 DOM 基线(方案2: DOM 主判据的对照点)
            var pill0 = uiPill();
            function note(tag, rs) {
                // 只取判据所需: HTTP 码 + wrb.fr 返回码([1]=被处理, [3]=结构非法, [7]=at 无效)。
                // 注意 [1] 只是"RPC 被处理"的宽口径回执, 不能当生效判据(文档实测: 越界长度也返回 OK),
                //   真正判据是同一条日志里的 pill 文案。
                var arr = Array.isArray(rs) ? rs : [rs];
                var parts = [];
                for (var i = 0; i < arr.length; i++) {
                    var r = arr[i] || {};
                    var code = '?';
                    if (r.text) {
                        var m = /\["wrb.fr","L5adhe",("\[(\d+)\]"|null)/.exec(r.text);
                        code = m ? m[1] : String(r.text).slice(0, 24);
                    }
                    parts.push((r.tag || tag) + '=http' + (r.status || '?') + ':' + code);
                }
                rpcLog.push(tag + '[{' + parts.join('} {') + '}]@' + uiPill());
            }
            // UI 优先(本地态同步改), 选择器失配时退回 RPC 注入。
            // 退回只是不崩, 不代表能控住 —— 实测纯 RPC 注入会被本地状态回写覆盖,
            //   故 fallback 触发时在日志里显式标出, 避免把失败误读成成功。
            function setModel(where) {
                // 一律经 resolveModeId: 调用方传的可能是一个界面档位名(如「自动」),
                //   也可能是已经的 mode id, 或者一个早已不存在的旧模型名。
                var mid = resolveModeId(t.model);
                return clickModeItem(mid).then(function (a) {
                    rpcLog.push(where + '.' + a);
                    // LOCKED = 当前套餐没有这一档(实测免费账号除「自动」外全带 lock 图标)。
                    //   这种情况退回 RPC 注入没有意义 —— 那只会把"没生效"伪装成看过报文。
                    if (a.indexOf('modeUI:LOCKED') >= 0) return null;
                    // already = 本就是当前档, 无需任何动作
                    if (a.indexOf('modeUI:already') >= 0) return null;
                    if (a.indexOf('modeUI:NONE') < 0 && a.indexOf('pickerNONE') < 0) return null;
                    rpcLog.push(where + '.fallbackRPC');
                    return setModelAndSession(t.model, t.level, t.tool)
                        .then(function (rs) { note(where + '.rpc', rs); });
                });
            }
            // 工具: UI 优先, 打不动(CDK 过滤合成手势)才退回 RPC 注入, 并显式标出
            function setTool() {
                return clickToolItem(t.tool).then(function (c) {
                    rpcLog.push(c);
                    // 只有"确实没设上"才回退 RPC: NONE(找不到项)/NO_DRAWER(抽屉没开)。
                    //   LOCKED 是套餐限制(实测免费账号「制作视频」带 lock 图标), RPC 也改不动,
                    //   回退只会把"没生效"伪装成"看过报文"。already 说明本来就选着。
                    if (/toolUI:FAILED|toolUI:NONE|toolUI:NO_DRAWER|NO_DRAWER_BTN/.test(c)) {
                        rpcLog.push('tool.fallbackRPC');
                        return rpcOne('tool', 45, 44, TOOL[t.tool] == null ? null : TOOL[t.tool])
                            .then(function (r) { return 'toolRPC:http' + r.status; })
                            .then(function (s) { rpcLog.push(s); });
                    }
                });
            }
            // 模型=账号级, 换会话前用真实 UI 设一次(本地态与服务端同时改)
            setModel('pre')
                .then(function () { return sleep(400); })
                .then(function () { return newChat(); })
                .then(function (s) { rpcLog.push(s); return sleep(900); })
                .then(function () {
                    // 顺序即生效: New chat 会重置会话级状态, 故换会话后再设一次。
                    // 这次走真实 UI(本地态与服务端同时改), 避免被后续回写覆盖。
                    var l5From = Date.now();
                    rpcLog.push('pillAfterNew:' + uiPill());
                    return setModel('post')
                        .then(function () { return clickLevelItem(t.level || 'High'); })
                        .then(function (b) { rpcLog.push(b); return setTool(); })
                        .then(function () {
                            var tr = l5Traffic(l5From);
                            if (tr) rpcLog.push('l5traffic[' + tr + ']');
                        });
                })
                .then(function () { return sleep(300); })
                .then(function () {
                    return uiChipsExpanded().then(function (ch) {
                        rpcLog.push('pillFinal:' + uiPill() + ' chips:' + ch);
                    });
                })
                .then(function () {
                    sgBaseline = Date.now();   // 记下发送时刻, 之后只看比它新的记录
                    try { domBase = domSnapshot(); } catch (e) { domBase = null; }   // DOM 主判据的对照基线
                    return typeAndSend(p);
                })
                .then(function (s) {
                    sendOk = !!s.ok;
                    rpcLog.push('send:' + (s.ok ? 'OK' : 'FAILED') + '[' + s.diag + ']');
                })
                .catch(function (e) { sendOk = false; rpcLog.push('err:' + e.message); });
            rpcLog.push('pillAtStart:' + pill0 + ' mode=' + (uiModeId() || '?'));
            rpcLog.push('hooks:' + hookReport());

            var t0 = 0;                          // 计时从「确实发出去了」开始, 而非建轮询时
            var hardEnd = Date.now() + 180000;   // 设态链路卡死的兜底时限
            var st = {};                         // turnCheck 的跨轮询会话态
            var poll = setInterval(function () {
                // 没发出去就没什么可等的: 直接失败, 别让调用方陪着干等两分钟。
                //   sendOk 为 null 表示发送流程还在走(设态/换会话要几秒), 此时不能下结论。
                if (sendOk === false) {
                    clearInterval(poll);
                    resolve({ text: '', thinking: '', served: 'SEND_FAILED', rpc: rpcLog.join(' | '), conv: null, sctx: '' });
                    return;
                }
                if (sendOk !== true) {
                    // 设态链路卡死(既不置 true 也不置 false)的兜底: 不能无限挂着
                    if (Date.now() > hardEnd) {
                        clearInterval(poll);
                        resolve({ text: '', thinking: '', served: 'SEND_HANG', rpc: rpcLog.join(' | '), conv: null, sctx: '' });
                    }
                    return;
                }
                if (!t0) t0 = Date.now();   // 计时从「确实发出去了」开始, 而不是从建轮询开始
                // 完成判据已换: DOM 主判据 + 包络补充(见 turnCheck)。
                //   旧写法认 URL 含 StreamGenerate, 而新版生成请求改走 batchexecute + 不透明
                //   rpcid, 该字面量恒不出现 -> sgDoneSince 恒 false -> 必然 NO_CHANNEL 空手而归。
                var done = turnCheck(sgBaseline, domBase, st);
                if (done) {
                    clearInterval(poll);
                    rpcLog.push('via:' + (done.via || '?'));
                    done.rpc = rpcLog.join(' | ');
                    done.served = done.served || null;
                    resolve(done);
                    return;
                }
                if (Date.now() - t0 > 120000) {
                    // 判定只在时限到点做, 不做任何提前抢跑。
                    //   到点仍无判据时先 collectTurn(DOM 相比基线有变化则用 DOM, 否则用包络),
                    //   只有真的一无所有才报空 —— 杜绝「页面有字却报超时」。
                    clearInterval(poll);
                    var col = collectTurn(sgBaseline, domBase);
                    if (col) {
                        rpcLog.push('via:' + (col.via || '?'));
                        col.rpc = rpcLog.join(' | ');
                        col.served = col.served || null;
                        resolve(col);
                        return;
                    }
                    var rq = sgDoneSince(sgBaseline);
                    var noChannel = (rq === false);
                    resolve({
                        text: '', thinking: '',
                        served: noChannel ? 'NO_CHANNEL' : 'TIMEOUT',
                        rpc: rpcLog.join(' | ') + (noChannel ? ' | hooks:' + hookReport() : ''),
                        conv: null, sctx: '',
                    });
                }
            }, 700);
        });
    }

    // ── 记忆(Remy Memory): 导出 / 编辑 / 删除 ────────────────────────────────
    // 网页端「已保存的信息」(/saved-info) 读的是 Remy 记忆, 走三个 batchexecute:
    //   ListRemyMemories   rc=s3QzUb  入参 [null]                     → JSON 字符串 [[[id,"remy",desc,content,ts],...],null,["remy"]]
    //   UpdateRemyMemory   rc=VAsXTd  入参 [id,"remy",desc,content]   → 成功 [true,[entry]] / 失败 [false]
    //   DeleteRemyMemory   rc=Suu1dc  入参 [id]                       → 成功 [true]
    // 实测(2026-12-24): 给 VAsXTd 传一个不存在的 id 返回 [false] —— 没有「新建记忆」的 RPC,
    //   故导入只能覆盖已存在的条目(新建只能靠对话里让 Gemini 自己记)。
    function memCall(rpcid, inner) {
        var at = getAt();
        if (!at) return Promise.resolve({ ok: false, error: 'NO_AT' });
        var params = 'rpcids=' + rpcid + '&source-path=%2Fapp';
        if (W.cfb2h) params += '&bl=' + encodeURIComponent(W.cfb2h);
        if (W.FdrFJe) params += '&f.sid=' + encodeURIComponent(W.FdrFJe);
        params += '&hl=zh-CN&_reqid=' + (Math.floor(Math.random() * 1e6)) + '&rt=c';
        var url = 'https://gemini.google.com' + IDX + '/_/BardChatUi/data/batchexecute?' + params;
        var body = 'f.req=' + encodeURIComponent(JSON.stringify([[ [rpcid, JSON.stringify(inner), null, 'generic'] ]])) + '&at=' + encodeURIComponent(at) + '&';
        return fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'x-same-domain': '1' },
            body: body, credentials: 'include'
        }).then(function (r) {
            return r.text().then(function (t) {
                // wrb.fr 的载荷是一个「JSON 字符串」而不是对象, 需要二次 JSON.parse
                var m = /\["wrb\.fr","[^"]+","((?:[^"\\]|\\.)*)"/.exec(String(t));
                if (!m) return { ok: false, error: 'NO_PAYLOAD http=' + r.status, status: r.status, raw: String(t).replace(/\s+/g, ' ').slice(0, 200) };
                var payload = null;
                try { payload = JSON.parse('"' + m[1] + '"'); } catch (e) { return { ok: false, error: 'PAYLOAD_ESCAPE', status: r.status }; }
                var arr = null;
                try { arr = JSON.parse(payload); } catch (e2) { return { ok: false, error: 'PAYLOAD_PARSE', status: r.status, raw: String(payload).slice(0, 200) }; }
                return { ok: r.status === 200, status: r.status, payload: arr };
            });
        }, function (e) { return { ok: false, error: 'NET:' + String((e && e.message) || e).slice(0, 120) }; });
    }
    function memList() {
        return memCall('s3QzUb', [null]).then(function (r) {
            if (!r.ok) return { ok: false, error: r.error || ('HTTP ' + r.status) };
            var arr = r.payload, list = (Array.isArray(arr) && Array.isArray(arr[0])) ? arr[0] : [];
            var items = [];
            for (var i = 0; i < list.length; i++) {
                var e = list[i];
                if (!Array.isArray(e)) continue;
                items.push({ id: String(e[0] || ''), namespace: String(e[1] || ''), description: String(e[2] || ''), content: String(e[3] || ''), updated: Number(e[4]) || 0 });
            }
            return { ok: true, count: items.length, items: items };
        });
    }
    function memUpdate(memId, description, content) {
        var id = String(memId || '').trim();
        if (!id) return Promise.resolve({ ok: false, error: 'EMPTY_ID' });
        return memCall('VAsXTd', [id, 'remy', String(description == null ? '' : description), String(content == null ? '' : content)]).then(function (r) {
            if (!r.ok) return { ok: false, error: r.error || ('HTTP ' + r.status) };
            var ok = !!(Array.isArray(r.payload) && r.payload[0] === true);
            var en = (ok && Array.isArray(r.payload[1])) ? r.payload[1] : null;
            return {
                ok: ok,
                error: ok ? '' : 'REJECTED(条目不存在或字段被拒)',
                entry: en ? { id: en[0], namespace: en[1], description: en[2], content: en[3], updated: en[4] } : null
            };
        });
    }
    function memDelete(memId) {
        var id = String(memId || '').trim();
        if (!id) return Promise.resolve({ ok: false, error: 'EMPTY_ID' });
        return memCall('Suu1dc', [id]).then(function (r) {
            if (!r.ok) return { ok: false, error: r.error || ('HTTP ' + r.status) };
            return { ok: !!(Array.isArray(r.payload) && r.payload[0] === true), error: 'REJECTED' };
        });
    }
    function memHandle(d) {
        var op = String(d.op || '');
        if (op === 'list') return memList();
        if (op === 'update') return memUpdate(d.memId, d.description, d.content);
        if (op === 'delete') return memDelete(d.memId);
        return Promise.resolve({ ok: false, error: 'UNKNOWN_OP:' + op });
    }

    // 消息监听: 用一个"当前代"指针而不是每次 addEventListener。
    //   重载扩展会让本文件在新实例里再跑一次, 若只是每次挂新监听, 旧监听不会消失,
    //   同一条 videos 消息会被旧实例(旧代码)先处理并回一个没有 report 的响应
    //   —— 这正是"消息收到了却回不出 report"的来源。
    //   改为: 每次只保留最新一代的处理器, 旧监听看到代次不符即静默退出。
    var GEN = (window.__GA_GEN || 0) + 1;
    window.__GA_GEN = GEN;
    window.addEventListener('message', function (ev) {
        if (window.__GA_GEN !== GEN) return;   // 已有更新一代接管, 本监听作废
        if (ev.source !== window) return;
        var d = ev.data;
        if (!d || typeof d !== 'object') return;
        // 丢弃本文件自己回出去的结果包: 同窗口 postMessage 的 ev.source 也是 window,
        //   不过滤的话会收到自己刚回的 videos 包, 命中同一分支再回一次 -> 无限回环。
        //   不能按 from==='bridge' 过滤 —— bridge 发的 task/probe 请求同样带该标记,
        //   滤掉就等于把整条指令链切断(写错过一次)。本文件的回包一律带 pb, 用它区分。
        if (typeof d.pb === 'number') return;
        // bridge 可能先于本文件完成注入, 它到位后会来问一次, 这里补发握手
        if (d.__ga === 'bridge-ready') { window.postMessage({ __ga: 'page-ready', pb: PB }, '*'); return; }
        // 视频回捞: 只读 DOM, 不触发生成, 可任意次调用(异步生成的成品过几分钟才出现)
        //   d.convId 非空时先切回该会话 —— 生成期间页面可能已被后续请求切走。
        if (d.__ga === 'videos') {
            videoReport(d.convId).then(function (rep) {
                window.postMessage({ __ga: 'videos', id: d.id, pb: PB, report: rep }, '*');
            }, function (e) {
                window.postMessage({ __ga: 'videos', id: d.id, pb: PB, report: { count: 0, videos: [], note: 'READ_ERR:' + e.message } }, '*');
            });
            return;
        }
        // 探针通道: 用真实 UI 选模型后直接发送, 不注入 L5adhe。
        // 用来把"注入是否生效"与"served 判据是否可信"两个变量分开。
        if (d.__ga === 'probe') {
            runUiModelProbe(d.prompt || '').then(function (r) {
                window.postMessage({ __ga: 'result', id: d.id, thinking: r.thinking || '', text: r.text || '', served: r.served || '', rpc: r.log, conv: r.conv, sctx: r.sctx }, '*');
            });
            return;
        }
        // 导出当前会话(整条会话 → md + jpg 图片)。只读 DOM, 不触发任何生成; 落盘由 relay 做。
        if (d.__ga === 'export') {
            exportCurrentChat({ conv: d.conv || '' }).then(function (r) {
                r.pb = PB;
                window.postMessage({ __ga: 'export', id: d.id, pb: PB, report: r }, '*');
            }, function (e) {
                window.postMessage({ __ga: 'export', id: d.id, pb: PB, report: { ok: false, err: 'EXPORT_ERR: ' + String(e && e.message || e).slice(0, 200) } }, '*');
            });
            return;
        }
        // 记忆(Remy Memory): 导出/编辑/删除都走这里。只碰 batchexecute, 与生成链路无关。
        if (d.__ga === 'memory') {
            memHandle(d).then(function (r) {
                window.postMessage({ __ga: 'memory', id: d.id, pb: PB, report: r }, '*');
            }, function (e) {
                window.postMessage({ __ga: 'memory', id: d.id, pb: PB, report: { ok: false, error: 'MEMORY_ERR: ' + String(e && e.message || e).slice(0, 200) } }, '*');
            });
            return;
        }
        if (d.__ga !== 'task' || !d.task) return;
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
    });

    window.postMessage({ __ga: 'page-ready', pb: PB }, '*');
})();
