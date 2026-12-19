'use strict';

/**
 * 验证超时语义：现在是「空闲超时」而不是「总时长上限」。
 *
 *   1) 上游一直在吐增量（think / text），总时长 > requestTimeoutMs 也不能报超时
 *   2) 只有「连续 requestTimeoutMs 一个字节都没来」才判超时，并且错误信息说清楚
 *   3) 等响应头阶段也会被空闲超时兜住（建连卡死）
 *
 *   node tools/verify-idle-timeout.js
 */

const path = require('node:path');
const assert = require('node:assert');

const ROOT = path.resolve(__dirname, '..');
const { UpstreamClient, UpstreamError } = require(path.join(ROOT, 'src', 'upstream'));

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 假的 auth（不发网络） */
const fakeAuth = {
  getDeviceId: () => 'd'.repeat(32),
  getAccessToken: async () => 'tok',
  refresh: async () => { throw new Error('不该走到刷新'); },
};

function makeConfig(requestTimeoutMs) {
  return {
    upstream: {
      baseUrl: 'https://chatglm.cn',
      chatPath: '/chatglm/agent-api/chat/stream',
      platform: 'pc',
      appVersion: '0.0.1',
      requestTimeoutMs,
    },
  };
}

/** 把一个 async generator 包成 Response 形状（只要有 ok/status/headers/body 就够） */
function sseResponse(gen) {
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
    body: { [Symbol.asyncIterator]: () => gen[Symbol.asyncIterator]() },
    text: async () => '',
  };
}

function frame(i, kind, text) {
  const c = kind === 'think' ? { type: 'think', think: text } : { type: 'text', text };
  return `data:  ${JSON.stringify({
    id: `m${i}`, conversation_id: 'conv-1', assistant_id: 'a1',
    parts: [{ id: 'p1', logic_id: 'l1', role: 'assistant', status: 'init', content: [c], model: 'moe_54', meta_data: {} }],
    created_at: '2026-12-18 13:00:00', status: 'init', last_error: {}, meta_data: {},
  })}\n\n`;
}

let passed = 0;
let failed = 0;
async function t(name, fn) {
  try { await fn(); passed += 1; process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed += 1; process.stdout.write(`  ✗ ${name}\n      ${e.message}\n`); }
}

(async () => {
  process.stdout.write('\n── 空闲超时验证 ───────────────────────────────────────────────────\n');

  // 1) 一直有增量 → 总时长 900ms > 超时阈值 300ms，但不应超时
  await t('一直吐增量（总时长 > 阈值）不算超时', async () => {
    const gen = (async function* () {
      for (let i = 0; i < 18; i += 1) {
        await sleep(50);
        yield new TextEncoder().encode(frame(i, i % 2 ? 'text' : 'think', `片段${i}`));
      }
    })();

    const client = new UpstreamClient({
      config: makeConfig(300), auth: fakeAuth,
      fetchImpl: async () => sseResponse(gen),
    });

    let thinkLen = 0;
    let textLen = 0;
    const t0 = Date.now();
    await client.chatStream({ messages: [] }, {
      onFrame: ({ frame: f }) => {
        for (const p of f.parts || []) for (const c of p.content || []) {
          if (c.type === 'think') thinkLen += c.think.length;
          if (c.type === 'text') textLen += c.text.length;
        }
      },
    });
    const elapsed = Date.now() - t0;
    process.stdout.write(`      用时 ${elapsed}ms（阈值 300ms），think=${thinkLen} 字 text=${textLen} 字\n`);
    assert.ok(elapsed > 300, '这个用例本身必须超过阈值才有意义');
    assert.ok(thinkLen > 0 && textLen > 0, '应收到 think 与 text');
  });

  // 2) 中途彻底静默 → 必须超时，且错误信息能看出是「空闲」超时
  await t('连续静默超过阈值 → 判空闲超时，并说明已收到多少帧', async () => {
    const gen = (async function* () {
      yield new TextEncoder().encode(frame(0, 'think', '先想一下'));
      await sleep(700);          // 之后什么都不来
    })();

    const client = new UpstreamClient({
      config: makeConfig(250), auth: fakeAuth,
      fetchImpl: async () => sseResponse(gen),
    });

    let err = null;
    const t0 = Date.now();
    try {
      await client.chatStream({ messages: [] }, {});
    } catch (e) { err = e; }
    const elapsed = Date.now() - t0;
    process.stdout.write(`      ${elapsed}ms 后抛出：${err && err.message}\n`);
    assert.ok(err instanceof UpstreamError, '应是 UpstreamError');
    assert.ok(/空闲超时/.test(err.message), `错误信息应写明「空闲超时」：${err && err.message}`);
    assert.ok(/已收到 1 帧/.test(err.message), `错误信息应带上已收到帧数：${err && err.message}`);
    assert.ok(elapsed < 700, '应在阈值附近就中止，而不是等上游自己结束');
  });

  // 3) 响应头卡死 → 也要被空闲超时兜住
  await t('等响应头卡死 → 判空闲超时', async () => {
    const client = new UpstreamClient({
      config: makeConfig(200), auth: fakeAuth,
      fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason || new Error('aborted')), { once: true });
      }),
    });

    let err = null;
    try { await client.chatStream({ messages: [] }, {}); } catch (e) { err = e; }
    process.stdout.write(`      ${err && err.message}\n`);
    assert.ok(err instanceof UpstreamError, '应是 UpstreamError');
    assert.ok(/超时/.test(err.message), `错误信息应含「超时」：${err && err.message}`);
  });

  process.stdout.write(`\n结果：${passed} 通过 / ${failed} 失败\n\n`);
  process.exit(failed ? 1 : 0);
})();
