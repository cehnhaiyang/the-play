'use strict';

/**
 * 验证「复用开关」还有效：
 *   默认每轮新建会话，但请求里显式传 reuse_session:true 时，
 *   仍然会按历史指纹复用同一个 conversation_id（老行为）。
 *
 *   node tools/verify-reuse-opt.js
 */

const path = require('node:path');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8905;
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
    cwd: ROOT,
    env: { ...process.env, CHATGLM_PORT: String(PORT), CHATGLM_LOG_LEVEL: 'info' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });

  try {
    const health = await waitHealth(base);
    assert.strictEqual(health.reuseSession, false, '/health 应报 reuseSession=false（默认）');
    process.stdout.write(`✓ /health 报 reuseSession=${health.reuseSession}（默认每轮新建）\n`);

    const url = `${base}/v1/chat/completions`;
    const Q1 = '我叫小明，记住这个名字。只回复"好"';

    let t1 = '';
    await sse(url, { model: 'glm-5.4-fast', stream: true, reuse_session: true, messages: [{ role: 'user', content: Q1 }] },
      ev => { if (ev.chunk?.choices?.[0]?.delta?.content) t1 += ev.chunk.choices[0].delta.content; });

    let t2 = '';
    await sse(url, {
      model: 'glm-5.4-fast', stream: true, reuse_session: true,
      messages: [
        { role: 'user', content: Q1 },
        { role: 'assistant', content: t1 },
        { role: 'user', content: '我叫什么？只回答名字' },
      ],
    }, ev => { if (ev.chunk?.choices?.[0]?.delta?.content) t2 += ev.chunk.choices[0].delta.content; });

    process.stdout.write(`  第1轮=${JSON.stringify(t1.slice(0, 20))}  第2轮=${JSON.stringify(t2.slice(0, 20))}\n`);
    assert.ok(t2.includes('小明'), '第 2 轮应记得名字');
  } finally {
    child.kill();
    await sleep(400);
  }

  const lines = log.split('\n').filter(l => /会话命中|会话未命中|已登记会话映射|每次请求都新建会话/.test(l));
  process.stdout.write('\n── 会话相关日志 ──\n');
  process.stdout.write(`${lines.join('\n')}\n`);

  assert.ok(/会话命中/.test(log), 'reuse_session:true 时应出现「会话命中」');
  const ids = [...log.matchAll(/conversation_id=([0-9a-f]{24})/g)].map(m => m[1]);
  const uniq = [...new Set(ids)];
  process.stdout.write(`\nconversation_id 出现 ${ids.length} 次，去重后 ${uniq.length} 个 → ${uniq.join(', ')}\n`);
  assert.strictEqual(uniq.length, 1, 'reuse_session:true 时两轮应复用同一个 conversation_id');

  process.stdout.write('✓ reuse_session:true 仍然复用同一个会话\n\n');
})();
