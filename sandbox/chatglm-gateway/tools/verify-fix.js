'use strict';

/**
 * 验证修复：
 *   1) thinking 默认就返回（不传 include_reasoning 也能收到 reasoning_content）
 *   2) 上游走的是 /chatglm/agent-api/chat/stream（日志里能看到）
 *   3) 建出来的会话在网页端有内容（用网关自己的凭证查 page_messages_v2）
 *   4) include_reasoning:false 能关掉
 *
 *   node tools/verify-fix.js
 */

const path = require('node:path');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8903;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitHealth(base) {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { const r = await fetch(`${base}/health`); if (r.ok) return r.json(); } catch { /* retry */ }
    if (Date.now() > deadline) throw new Error('网关启动超时');
    await sleep(250);
  }
}

async function sse(url, body, onEvent) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) !== -1) {
      const blk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of blk.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const p = line.replace(/^data:\s*/, '').trim();
        if (p === '[DONE]') { onEvent({ done: true }); continue; }
        try { onEvent({ chunk: JSON.parse(p) }); } catch { /* ignore */ }
      }
    }
  }
}

(async () => {
  const base = `http://127.0.0.1:${PORT}`;
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'main.js'), '--serve'], {
    cwd: ROOT, env: { ...process.env, CHATGLM_PORT: String(PORT), CHATGLM_LOG_LEVEL: 'debug' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });

  let ok = 0; let bad = 0;
  const t = async (name, fn) => {
    if (ok + bad === 0) process.stdout.write('\n── 修复验证 ───────────────────────────────────────────────────────\n');
    try { await fn(); ok += 1; process.stdout.write(`  ✓ ${name}\n`); }
    catch (e) { bad += 1; process.stdout.write(`  ✗ ${name}\n      ${e.message}\n`); }
  };

  try {
    await waitHealth(base);
    const url = `${base}/v1/chat/completions`;

    // 需要一个「模型一定会思考」的问题（实测就这个稳）
    const HARD = '一个笼子里有鸡和兔共10只脚，鸡兔各几只？请说明推理过程';

    await t('thinking 默认返回：不传 include_reasoning 也能收到 reasoning_content', async () => {
      let reason = ''; let text = '';
      await sse(url, { model: 'glm-5.4-deep', stream: true, messages: [{ role: 'user', content: HARD }] }, ev => {
        const d = ev.chunk?.choices?.[0]?.delta;
        if (typeof d?.reasoning_content === 'string') reason += d.reasoning_content;
        if (typeof d?.content === 'string') text += d.content;
      });
      console.log(`      reasoning=${reason.length} 字  正文=${text.length} 字`);
      console.log(`      reasoning 头部: ${JSON.stringify(reason.slice(0, 70))}`);
      assert.ok(reason.length > 0, '默认应输出 reasoning_content');
      assert.ok(text.length > 0, '应输出正文');
    });

    await t('include_reasoning:false 能关掉 reasoning_content', async () => {
      let reason = ''; let text = '';
      await sse(url, { model: 'glm-5.4-fast', stream: true, include_reasoning: false, messages: [{ role: 'user', content: '只回复两个字：关掉' }] }, ev => {
        const d = ev.chunk?.choices?.[0]?.delta;
        if (typeof d?.reasoning_content === 'string') reason += d.reasoning_content;
        if (typeof d?.content === 'string') text += d.content;
      });
      console.log(`      reasoning=${reason.length} 字  正文=${text.length} 字`);
      assert.strictEqual(reason.length, 0, '显式关掉后不应有 reasoning_content');
      assert.ok(text.length > 0, '正文仍应有');
    });

    await t('非流式也带 reasoning_content', async () => {
      const r = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'glm-5.4-deep', stream: false, messages: [{ role: 'user', content: HARD }] }),
      });
      const j = await r.json();
      const msg = j.choices[0].message;
      console.log(`      reasoning=${(msg.reasoning_content || '').length} 字  正文=${(msg.content || '').length} 字`);
      assert.ok((msg.reasoning_content || '').length > 0, '非流式 message 应带 reasoning_content');
    });

    await t('上游端点是 /chatglm/agent-api/chat/stream', async () => {
      const line = log.split('\n').find(l => l.includes('→ upstream POST'));
      console.log(`      ${line ? line.trim().slice(0, 120) : '(日志里没找到)'}`);
      assert.ok(log.includes('/chatglm/agent-api/chat/stream'), '日志里应出现 chat/stream');
      assert.ok(!log.includes('→ upstream POST https://chatglm.cn/chatglm/backend-api/assistant/stream'), '不应再打 assistant/stream');
    });

    // 用网关的凭证去查刚建的会话，确认网页端能读到内容
    await t('网关建的会话在网页端有内容（page_messages_v2 非空）', async () => {
      const cred = JSON.parse(require('node:fs').readFileSync(path.join(ROOT, 'data', 'credentials.json'), 'utf8'));
      const { signHeaders } = require(path.join(ROOT, 'src', 'sign.js'));
      const h = signHeaders({
        deviceId: cred.deviceId, accessToken: cred.accessToken,
        platform: 'pc', appVersion: '0.0.1',
      });

      // 从日志里捞最后一条 conversation_id
      const m = [...log.matchAll(/conversation_id=([0-9a-f]{24})/g)].pop();
      assert.ok(m, '日志里应出现 conversation_id');
      const id = m[1];

      const detail = await (await fetch(`https://chatglm.cn/chatglm/agent-api/conversation/detail?conversation_id=${id}`, { headers: h })).json();
      const page = await (await fetch(`https://chatglm.cn/chatglm/agent-api/conversation/page_messages_v2?conversation_id=${id}&page=1&page_size=10`, { headers: h })).json();
      const latest = detail.result?.message?.latest_message?.content || '';
      const items = page.result?.list || [];
      console.log(`      会话 ${id}`);
      console.log(`      标题="${detail.result?.title}"  latest_message=${latest.length} 字  page_messages_v2=${items.length} 条`);
      assert.ok(latest.length > 0, 'detail.latest_message 应非空（网页端才看得到）');
      assert.ok(items.length > 0, 'page_messages_v2 应有消息');
    });
  } finally {
    child.kill();
    await sleep(400);
  }

  process.stdout.write(`\n结果：${ok} 通过 / ${bad} 失败\n\n`);
  if (bad) process.stdout.write(log.split('\n').slice(-30).join('\n'));
  process.exit(bad ? 1 : 0);
})();
