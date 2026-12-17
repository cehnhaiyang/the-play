'use strict';

/**
 * 端到端冒烟测试：启动网关 → 调 /health → 流式对话 → 多轮 → 非流式
 *   node tools/e2e-test.js
 */

const path = require('node:path');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8899;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function waitHealth(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) return await r.json();
    } catch { /* not ready */ }
    if (Date.now() > deadline) throw new Error('网关启动超时');
    await sleep(300);
  }
}

async function readSse(res, onEvent) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of block.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.replace(/^data:\s*/, '').trim();
        if (payload === '[DONE]') { onEvent({ done: true }); continue; }
        try { onEvent({ chunk: JSON.parse(payload) }); } catch { onEvent({ raw: payload }); }
      }
    }
  }
}

(async () => {
  const base = `http://127.0.0.1:${PORT}`;
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'main.js'), '--serve'], {
    cwd: ROOT,
    env: { ...process.env, CHATGLM_PORT: String(PORT), CHATGLM_LOG_LEVEL: 'info' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d.toString(); });
  child.stderr.on('data', d => { serverLog += d.toString(); });

  let ok = 0; let bad = 0;
  const t = async (name, fn) => {
    try { await fn(); ok += 1; process.stdout.write(`  ✓ ${name}\n`); }
    catch (e) { bad += 1; process.stdout.write(`  ✗ ${name}\n      ${e.message}\n`); }
  };

  try {
    const health = await waitHealth(base);
    process.stdout.write('\n── 网关已启动 ─────────────────────────────────────────────────────\n');
    process.stdout.write(`  upstream=${health.upstream}  auth.hasAccess=${health.auth.hasAccess}  uid=${health.auth.userId}\n\n`);

    await t('GET /health 返回 ok', async () => {
      assert.strictEqual(health.status, 'ok');
      assert.strictEqual(health.auth.hasAccess, true, 'access token 应已载入');
    });

    await t('GET /v1/models 列出 3 个模型', async () => {
      const r = await fetch(`${base}/v1/models`);
      const j = await r.json();
      assert.strictEqual(j.object, 'list');
      assert.strictEqual(j.data.length, 3);
      assert.deepStrictEqual(j.data.map(m => m.id), ['glm-5.4', 'glm-5.3', 'glm-5.3-flash']);
    });

    await t('流式对话：能收到增量并正常收尾', async () => {
      const r = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'glm-5.4-fast',
          stream: true,
          messages: [{ role: 'user', content: '只回复两个字：测试' }],
        }),
      });
      assert.strictEqual(r.status, 200);
      assert.ok((r.headers.get('content-type') || '').includes('text/event-stream'));
      let text = ''; let done = false; let chunks = 0; let sawRole = false;
      await readSse(r, (ev) => {
        if (ev.done) { done = true; return; }
        if (!ev.chunk) return;
        chunks += 1;
        const d = ev.chunk.choices?.[0]?.delta;
        if (d?.role) sawRole = true;
        if (typeof d?.content === 'string') text += d.content;
      });
      assert.ok(chunks > 0, '应收到 chunk');
      assert.ok(sawRole, '首个 chunk 应带 role');
      assert.ok(done, '应以 [DONE] 收尾');
      assert.ok(text.length > 0, '应有正文');
      process.stdout.write(`      回复="${text.replace(/\s+/g, ' ').slice(0, 60)}"  chunks=${chunks}\n`);
    });

    await t('多轮：第二轮复用 conversation_id 并记得上下文', async () => {
      const turn = async (messages) => {
        const r = await fetch(`${base}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'glm-5.4-fast', stream: true, messages }),
        });
        let text = '';
        await readSse(r, (ev) => { if (ev.chunk) { const d = ev.chunk.choices?.[0]?.delta; if (typeof d?.content === 'string') text += d.content; } });
        return text;
      };

      const t1 = await turn([{ role: 'user', content: '我叫小明，记住这个名字。只回复"好"' }]);
      const t2 = await turn([
        { role: 'user', content: '我叫小明，记住这个名字。只回复"好"' },
        { role: 'assistant', content: t1 },
        { role: 'user', content: '我叫什么？只回答名字' },
      ]);
      assert.ok(t2.includes('小明'), `第二轮应记得名字，实际="${t2.slice(0, 60)}"`);
      process.stdout.write(`      第1轮="${t1.replace(/\s+/g, ' ').slice(0, 30)}"  第2轮="${t2.replace(/\s+/g, ' ').slice(0, 30)}"\n`);
    });

    await t('非流式：返回 chat.completion 结构', async () => {
      const r = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'glm-5.4-fast',
          stream: false,
          messages: [{ role: 'user', content: '只回复两个字：成功' }],
        }),
      });
      assert.strictEqual(r.status, 200);
      const j = await r.json();
      assert.strictEqual(j.object, 'chat.completion');
      assert.strictEqual(j.choices[0].message.role, 'assistant');
      assert.strictEqual(j.choices[0].finish_reason, 'stop');
      assert.ok(j.choices[0].message.content.length > 0);
      process.stdout.write(`      回复="${j.choices[0].message.content.replace(/\s+/g, ' ').slice(0, 60)}"\n`);
    });

    await t('错误处理：空 messages 返回 400', async () => {
      const r = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'glm-5.4', messages: [] }),
      });
      assert.strictEqual(r.status, 400);
    });

    await t('错误处理：未知路径返回 404', async () => {
      const r = await fetch(`${base}/v1/nope`);
      assert.strictEqual(r.status, 404);
    });
  } finally {
    child.kill();
    await sleep(500);
  }

  process.stdout.write(`\n结果：${ok} 通过 / ${bad} 失败\n\n`);
  if (bad) {
    process.stdout.write('── 网关日志尾部 ───────────────────────────────────────────────────\n');
    process.stdout.write(`${serverLog.split('\n').slice(-40).join('\n')}\n`);
  }
  process.exit(bad ? 1 : 0);
})();
