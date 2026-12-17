'use strict';

/** 验证：会话命中复用 + 深度思考 reasoning_content 通道 */
const path = require('node:path');
const assert = require('node:assert');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8901;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitHealth(base) {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { const r = await fetch(`${base}/health`); if (r.ok) return r.json(); } catch {}
    if (Date.now() > deadline) throw new Error('timeout');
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
      const blk = buf.slice(0, i); buf = buf.slice(i + 2);
      for (const line of blk.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const p = line.replace(/^data:\s*/, '').trim();
        if (p === '[DONE]') { onEvent({ done: true }); continue; }
        try { onEvent({ chunk: JSON.parse(p) }); } catch {}
      }
    }
  }
}

(async () => {
  const base = `http://127.0.0.1:${PORT}`;
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'main.js'), '--serve'], {
    cwd: ROOT, env: { ...process.env, CHATGLM_PORT: String(PORT), CHATGLM_LOG_LEVEL: 'info' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });

  try {
    await waitHealth(base);
    const url = `${base}/v1/chat/completions`;

    // 1) 多轮 → 第二次必须「会话命中」
    let t1 = '';
    await sse(url, { model: 'glm-5.4-fast', stream: true, messages: [{ role: 'user', content: '我叫小明，记住这个名字。只回复"好"' }] },
      ev => { if (ev.chunk?.choices?.[0]?.delta?.content) t1 += ev.chunk.choices[0].delta.content; });

    let t2 = '';
    await sse(url, {
      model: 'glm-5.4-fast', stream: true,
      messages: [
        { role: 'user', content: '我叫小明，记住这个名字。只回复"好"' },
        { role: 'assistant', content: t1 },
        { role: 'user', content: '我叫什么？只回答名字' },
      ],
    }, ev => { if (ev.chunk?.choices?.[0]?.delta?.content) t2 += ev.chunk.choices[0].delta.content; });

    console.log('第1轮:', JSON.stringify(t1.slice(0, 20)), ' 第2轮:', JSON.stringify(t2.slice(0, 20)));
    assert.ok(t2.includes('小明'), '第2轮应记得名字');

    // 2) 深度思考 + include_reasoning
    //    注意：上游只在模型真的"想"的时候才发 think 内容，
    //    简单问题（如 9.11 和 9.9 谁大）即使 max 也可能 thinkLen=0。
    let reason = ''; let text = '';
    await sse(url, {
      model: 'glm-5.4-deep', stream: true, include_reasoning: true,
      messages: [{ role: 'user', content: '一个笼子里有鸡和兔共10只脚，鸡兔各几只？请说明推理过程' }],
    }, ev => {
      const d = ev.chunk?.choices?.[0]?.delta;
      if (typeof d?.reasoning_content === 'string') reason += d.reasoning_content;
      if (typeof d?.content === 'string') text += d.content;
    });
    console.log('reasoning 长度:', reason.length, ' 正文长度:', text.length);
    console.log('reasoning 头部:', JSON.stringify(reason.slice(0, 90)));
    console.log('正文:', JSON.stringify(text.slice(0, 60)));
    assert.ok(reason.length > 0, '应输出 reasoning_content');
    assert.ok(text.length > 0, '应输出正文');
  } finally {
    child.kill();
    await sleep(400);
  }

  const hit = log.split('\n').filter(l => /会话命中|会话未命中|已登记会话映射/.test(l));
  console.log('\n── 会话相关日志 ──');
  console.log(hit.join('\n'));
})();
