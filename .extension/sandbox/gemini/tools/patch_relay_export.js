// relay.js: 期望版本号对齐 + GET /export 路由
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/relay.js';
let src = fs.readFileSync(P, 'utf8');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

sub('EXPECT_BUILD', 1, 'const EXPECT_BUILD = Number(process.env.EXPECT_BUILD) || 25;', 'const EXPECT_BUILD = Number(process.env.EXPECT_BUILD) || 26;');
sub('EXPECT_PB', 1, 'const EXPECT_PB = Number(process.env.EXPECT_PB) || 36;', 'const EXPECT_PB = Number(process.env.EXPECT_PB) || 37;');

sub('route', 1,
  '    // service worker 的分阶段进度上报。',
  [
    "    // 导出当前会话: 整条会话 → 一个 md + 会话里的图片(jpg), 由页面打包成 zip 并触发下载。",
    "    //   只读 DOM, 不触发生成, 不改会话历史, 可反复调用。",
    "    //   ?conv= 为空 = 导出页面当前所在的那个会话; 非空且不是当前会话时会先切过去(需要侧栏可展开)。",
    "    //   ?timeout= 是扩展侧等待上限(毫秒, 默认 120000): 每张图都要重编码, 图多图大时耗时会长。",
    "    if (path === '/export') {",
    "        if (!agentOnline()) { sendJson(res, 200, { ok: false, err: 'browser agent offline' }); return; }",
    "        const cq = /[?&]conv=([^&]+)/.exec(req.url || '');",
    "        const tq = /[?&]timeout=([0-9]+)/.exec(req.url || '');",
    "        const convId = cq ? decodeURIComponent(cq[1]) : '';",
    "        const waitMs = tq ? Math.min(Math.max(Number(tq[1]), 5000), 180000) : 120000;",
    "        const id = 'x' + (++seq);",
    "        tasks[id] = { id: id, export: true, conv: convId, timeoutMs: waitMs, done: false };",
    "        // 兜底: page.js 没回执(页面被刷新/切走)时不能让调用方无限等, 到点必须给出明确失败。",
    "        const guard = setTimeout(() => {",
    "            const t = tasks[id];",
    "            if (!t || t.done) return;",
    "            t.done = true; delete tasks[id];",
    "            sendJson(res, 200, { ok: false, err: '导出超时(' + waitMs + 'ms): 页面未回执(是否被刷新或切走了?)' });",
    "        }, waitMs + 30000);",
    "        tasks[id].notify = () => {",
    "            const t = tasks[id];",
    "            if (!t) return;",
    "            clearTimeout(guard);",
    "            let rep = null;",
    "            try { rep = JSON.parse(t.text || 'null'); } catch (e) { rep = { ok: false, err: '回传非 JSON: ' + String(t.text || '').slice(0, 160) }; }",
    "            log('[导出] ' + id + ' conv=' + (convId || '(当前会话)') + ' -> ' + (rep && rep.ok ? ('zip=' + rep.zip + ' ' + rep.bytes + 'B 图' + ((rep.images || []).length) + '张') : ('失败: ' + ((rep && rep.err) || '?'))));",
    "            sendJson(res, 200, rep || { ok: false, err: '空响应' });",
    "            delete tasks[id];",
    "        };",
    "        const w = waitingPoll;",
    "        if (w) { waitingPoll = null; clearTimeout(w.timer); log('[派发] ' + id + ' -> agent (立即, 导出)'); sendJson(w.res, 200, tasks[id]); }",
    "        else { pendingTasks.push(id); log('[排队] ' + id + ' 等待 agent 轮询 (导出)'); }",
    "        return;",
    "    }",
    "",
    "    // service worker 的分阶段进度上报。",
  ].join('\n'));

fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
