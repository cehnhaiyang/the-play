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

