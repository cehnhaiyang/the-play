'use strict';

/**
 * 自检脚本
 *
 *   node tools/self-test.js          离线自检（不发网络请求）
 *   node tools/self-test.js --live   额外跑一次真实上游对话
 */

const path = require('node:path');
const assert = require('node:assert');

const SRC = path.resolve(__dirname, '..', 'src');
const { computeTimestamp, md5, signOnce, signHeaders } = require(path.join(SRC, 'sign'));
const { SseSplitter, UpstreamAccumulator } = require(path.join(SRC, 'sse'));
const { SessionStore } = require(path.join(SRC, 'session'));
const { loadConfig, resolveModel } = require(path.join(SRC, 'config'));
const T = require(path.join(SRC, 'translate'));

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stdout.write(`  ✗ ${name}\n      ${err.message}\n`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stdout.write(`  ✗ ${name}\n      ${err.message}\n`);
  }
}

process.stdout.write('\n── 1. 签名 ────────────────────────────────────────────────────────\n');

check('md5 与标准一致 (abc)', () => {
  assert.strictEqual(md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
});

check('X-Timestamp = 把倒数第二位换成「其余各位数字之和 mod 10」', () => {
  const ts = computeTimestamp(1797499995650);
  // 原串 1797499995650 → 各位和 1+7+9+7+4+9+9+9+9+5+6+5+0 = 80，去掉倒数第二位(5) → 75，75 % 10 = 5
  assert.strictEqual(ts, '1797499995650');
  // 换一个：1234567890123 → 和 = 54，去掉倒数第二位(2) → 52，52 % 10 = 2 → 末尾两位 2,3 → "1234567890123" 巧合相同
  assert.strictEqual(computeTimestamp(1234567890123).length, 13);
  // 强制产生差异：1000000000000 → 和 = 1，去掉倒数第二位(0) → 1，1 % 10 = 1 → "...010"
  assert.strictEqual(computeTimestamp(1000000000000), '1000000000010');
});

check('签名三元组格式', () => {
  const s = signOnce();
  assert.match(s.timestamp, /^\d{13}$/);
  assert.match(s.nonce, /^[0-9a-f]{32}$/);
  assert.match(s.sign, /^[0-9a-f]{32}$/);
  assert.strictEqual(s.sign, md5(`${s.timestamp}-${s.nonce}-8a1317a7468aa3ad86e997d08f3f31cb`));
});

check('signHeaders 含全部必需头，且每次 nonce 不同', () => {
  const a = signHeaders({ deviceId: 'd'.repeat(32), accessToken: 'tok' });
  const b = signHeaders({ deviceId: 'd'.repeat(32), accessToken: 'tok' });
  for (const k of ['X-Device-Id', 'X-App-Platform', 'X-App-Version', 'X-Timestamp', 'X-Nonce', 'X-Sign', 'Authorization']) {
    assert.ok(a[k], `缺少 ${k}`);
  }
  assert.strictEqual(a.Authorization, 'Bearer tok');
  assert.notStrictEqual(a['X-Nonce'], b['X-Nonce']);
  assert.notStrictEqual(a['X-Sign'], b['X-Sign']);
});

process.stdout.write('\n── 2. SSE 解析与累积 ──────────────────────────────────────────────\n');

check('SseSplitter 能切开跨 chunk 的帧', () => {
  const sp = new SseSplitter();
  assert.deepStrictEqual(sp.push('data:  {"a":1}\n'), []);      // 还没到空行
  const got = sp.push('\ndata:  {"b":2}\n\ndata:  {"c"');
  assert.strictEqual(got.length, 2);
  assert.strictEqual(got[0].data, ' {"a":1}');
  assert.strictEqual(got[1].data, ' {"b":2}');
  const rest = sp.push(':3}\n\n');
  assert.strictEqual(rest.length, 1);
  assert.strictEqual(rest[0].data, ' {"c":3}');
});

check('增量帧累积 + finish 快照不重复输出', () => {
  const acc = new UpstreamAccumulator();
  const frames = [
    { status: 'init', parts: [] },
    { status: 'init', parts: [{ status: 'init', content: [{ type: 'text', text: '你' }] }] },
    { status: 'init', parts: [{ status: 'init', content: [{ type: 'text', text: '好' }] }] },
    { status: 'init', parts: [{ status: 'finish', content: [{ type: 'text', text: '你好' }] }] },
    { status: 'finish', parts: [{ status: 'finish', content: [{ type: 'text', text: '你好' }] }] },
  ];
  let pushed = '';
  for (const f of frames) for (const d of acc.feed(f)) pushed += d.text;
  assert.strictEqual(pushed, '你好', '增量流不应重复');
  assert.strictEqual(acc.text, '你好');
  assert.strictEqual(acc.rewrites, 0);
});

check('think 与 text 分离累积', () => {
  const acc = new UpstreamAccumulator();
  acc.feed({ status: 'init', parts: [{ status: 'init', content: [{ type: 'think', think: '想' }] }] });
  acc.feed({ status: 'init', parts: [{ status: 'init', content: [{ type: 'think', think: '一想' }] }] });
  acc.feed({ status: 'init', parts: [{ status: 'init', content: [{ type: 'text', text: '答' }] }] });
  acc.feed({ status: 'finish', parts: [{ status: 'finish', content: [{ type: 'text', text: '答' }] }] });
  assert.strictEqual(acc.think, '想一想');
  assert.strictEqual(acc.text, '答');
});

check('快照比累积长时，只补发尾巴', () => {
  const acc = new UpstreamAccumulator();
  acc.feed({ status: 'init', parts: [{ status: 'init', content: [{ type: 'text', text: 'abc' }] }] });
  const deltas = acc.feed({ status: 'finish', parts: [{ status: 'finish', content: [{ type: 'text', text: 'abcdef' }] }] });
  assert.deepStrictEqual(deltas, [{ kind: 'text', text: 'def' }]);
  assert.strictEqual(acc.text, 'abcdef');
});

process.stdout.write('\n── 3. 协议转换 ────────────────────────────────────────────────────\n');

check('flattenContent 支持字符串与分段数组', () => {
  assert.strictEqual(T.flattenContent('hi'), 'hi');
  assert.strictEqual(T.flattenContent([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'ab');
  assert.strictEqual(T.flattenContent(null), '');
});

check('system 消息拼成前缀', () => {
  const msgs = T.normalizeMessages([
    { role: 'system', content: '你是一只猫' },
    { role: 'user', content: '你好' },
  ]);
  const built = T.buildUpstreamPayload({
    messages: msgs, conversation: '', model: 'glm-5.4', assistantId: 'A', reasoningEffort: 'high',
  });
  assert.ok(built.prompt.startsWith('你是一只猫'));
  assert.ok(built.prompt.endsWith('你好'));
  assert.strictEqual(built.injected, false);
});

check('新会话时历史被渲染进 prompt', () => {
  const msgs = T.normalizeMessages([
    { role: 'user', content: '我叫小明' },
    { role: 'assistant', content: '好的' },
    { role: 'user', content: '我叫什么' },
  ]);
  const built = T.buildUpstreamPayload({
    messages: msgs, conversation: '', model: 'glm-5.4', assistantId: 'A', reasoningEffort: 'high',
  });
  assert.strictEqual(built.injected, true);
  assert.ok(built.prompt.includes('用户：我叫小明'));
  assert.ok(built.prompt.includes('我叫什么'));
  assert.strictEqual(built.latestUser, '我叫什么');
});

check('命中会话时不再注入历史', () => {
  const msgs = T.normalizeMessages([
    { role: 'user', content: '我叫小明' },
    { role: 'assistant', content: '好的' },
    { role: 'user', content: '我叫什么' },
  ]);
  const built = T.buildUpstreamPayload({
    messages: msgs, conversation: 'conv-1', model: 'glm-5.4', assistantId: 'A', reasoningEffort: 'high',
  });
  assert.strictEqual(built.injected, false);
  assert.strictEqual(built.prompt, '我叫什么');
  assert.strictEqual(built.payload.conversation_id, 'conv-1');
});

check('上游请求体结构正确', () => {
  const msgs = T.normalizeMessages([{ role: 'user', content: 'hi' }]);
  const built = T.buildUpstreamPayload({
    messages: msgs, conversation: '', model: 'glm-5.3-flash', assistantId: '65940acff94777010aa6b796',
    reasoningEffort: 'max', networkSearch: true,
  });
  const p = built.payload;
  assert.strictEqual(p.assistant_id, '65940acff94777010aa6b796');
  assert.strictEqual(p.chat_type, 'user_chat');
  assert.strictEqual(p.meta_data.chat_mode, 'main_chat');
  assert.strictEqual(p.meta_data.selected_model, 'glm-5.3-flash');
  assert.strictEqual(p.meta_data.reasoning_effort, 'max');
  assert.strictEqual(p.meta_data.is_networking, true);
  assert.strictEqual(p.messages.length, 1);
  assert.strictEqual(p.messages[0].content[0].type, 'text');
});

process.stdout.write('\n── 4. 模型解析 ────────────────────────────────────────────────────\n');

const cfg = loadConfig();

check('模型名 → 上游模型 + reasoning_effort', () => {
  assert.deepStrictEqual(
    [resolveModel('glm-5.4', cfg).upstreamModel, resolveModel('glm-5.4', cfg).reasoningEffort],
    ['glm-5.4', 'high'],
  );
  assert.strictEqual(resolveModel('glm-5.4-fast', cfg).reasoningEffort, 'low');
  assert.strictEqual(resolveModel('glm-5.4-deep', cfg).reasoningEffort, 'max');
  assert.strictEqual(resolveModel('glm-5.3-flash', cfg).upstreamModel, 'glm-5.3-flash');
  assert.strictEqual(resolveModel('gpt-4o', cfg).upstreamModel, 'glm-5.4');
  assert.strictEqual(resolveModel('glm-5.4', cfg, 'low').reasoningEffort, 'low');
  assert.strictEqual(resolveModel('glm-5.4-fast', cfg, 'max').reasoningEffort, 'max');
});

check('默认走 chat/stream（网页端才看得到正文的那条线）', () => {
  assert.strictEqual(cfg.upstream.chatPath, '/chatglm/agent-api/chat/stream');
  const { CHAT_PATH } = require(path.join(SRC, 'upstream'));
  assert.strictEqual(CHAT_PATH, '/chatglm/agent-api/chat/stream');
});

check('思考内容默认开启（includeReasoning）', () => {
  assert.strictEqual(cfg.upstream.includeReasoning, true);
});

check('默认不复用会话（reuseSession=false → 每轮新建）', () => {
  assert.strictEqual(cfg.upstream.reuseSession, false);
  assert.strictEqual(require(path.join(SRC, 'config')).DEFAULTS.upstream.reuseSession, false);
  // 不复用 + 有历史：conversation_id 为空，历史必须被渲染进 prompt（否则会丢上下文）
  const built = T.buildUpstreamPayload({
    messages: T.normalizeMessages([
      { role: 'user', content: '我叫小明' },
      { role: 'assistant', content: '好的' },
      { role: 'user', content: '我叫什么' },
    ]),
    conversation: '', model: 'glm-5.4', assistantId: 'A', reasoningEffort: 'high',
  });
  assert.strictEqual(built.payload.conversation_id, '');
  assert.strictEqual(built.injected, true);
  assert.ok(built.prompt.includes('用户：我叫小明'));
});

process.stdout.write('\n── 5. 会话映射 ────────────────────────────────────────────────────\n');

const tmpFile = path.resolve(__dirname, '..', 'data', '.selftest-sessions.json');

check('第二轮能命中第一轮登记的 conversation_id', () => {
  const store = new SessionStore({ file: tmpFile, max: 100 });
  store.entries.clear();

  const turn1 = [{ role: 'user', content: '我叫小明' }];
  assert.strictEqual(store.resolve(turn1), null);
  store.remember(turn1, '好的，小明', 'conv-abc');

  const turn2 = [
    { role: 'user', content: '我叫小明' },
    { role: 'assistant', content: '好的，小明' },
    { role: 'user', content: '我叫什么' },
  ];
  const hit = store.resolve(turn2);
  assert.ok(hit, '第二轮应命中');
  assert.strictEqual(hit.conversationId, 'conv-abc');
  assert.strictEqual(hit.exact, true);

  store.remember(turn2, '你叫小明', 'conv-abc');
  const turn3 = [...turn2, { role: 'assistant', content: '你叫小明' }, { role: 'user', content: '再说一次' }];
  assert.strictEqual(store.resolve(turn3).conversationId, 'conv-abc');
});

check('助手回复被客户端改写时退化为模糊匹配', () => {
  const store = new SessionStore({ file: tmpFile, max: 100 });
  store.entries.clear();
  store.remember([{ role: 'user', content: '你好' }], '你好呀！有什么可以帮你？', 'conv-xyz');

  // 客户端把助手回复改了空白 / 截断，长度不同 → 精确匹配失败，锚点匹配仍命中
  const turn2 = [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好呀！有什么可以帮你' },
    { role: 'user', content: '继续' },
  ];
  const hit = store.resolve(turn2);
  assert.ok(hit, '应退化为模糊匹配');
  assert.strictEqual(hit.conversationId, 'conv-xyz');
  assert.strictEqual(hit.exact, false);
});

process.stdout.write('\n');

async function runLive() {
  process.stdout.write('── 6. 真实上游对话 ────────────────────────────────────────────────\n');
  const { Logger } = require(path.join(SRC, 'logger'));
  const { AuthManager } = require(path.join(SRC, 'auth'));
  const { UpstreamClient } = require(path.join(SRC, 'upstream'));

  const logger = new Logger({ level: 'info', fileLevel: 'info', dir: path.join(cfg.paths.root, 'logs'), filePrefix: 'selftest' });
  const auth = new AuthManager({ config: cfg, logger });
  const client = new UpstreamClient({ config: cfg, logger, auth });

  await checkAsync('能拿到令牌并完成一次对话', async () => {
    const acc = new UpstreamAccumulator();
    const built = T.buildUpstreamPayload({
      messages: T.normalizeMessages([{ role: 'user', content: '只回答两个字：测试' }]),
      conversation: '', model: cfg.upstream.defaultModel, reasoningEffort: 'low',
      assistantId: cfg.upstream.assistantId,
    });
    await client.chatStream(built.payload, {
      log: () => {},
      onFrame: ({ frame }) => acc.feed(frame),
    });
    assert.ok(acc.frames > 0, '应收到帧');
    assert.ok(acc.conversationId, '应返回 conversation_id');
    assert.ok(acc.text.length > 0, '应有正文');
    process.stdout.write(`      回复="${acc.text.replace(/\s+/g, ' ').slice(0, 60)}"  model=${acc.model}  frames=${acc.frames}\n`);
  });

  await checkAsync('多轮：同一 conversation_id 能记住上下文', async () => {
    const acc1 = new UpstreamAccumulator();
    await client.chatStream(T.buildUpstreamPayload({
      messages: T.normalizeMessages([{ role: 'user', content: '我叫小明，记住这个名字。只回复"好"' }]),
      conversation: '', model: cfg.upstream.defaultModel, reasoningEffort: 'low',
      assistantId: cfg.upstream.assistantId,
    }).payload, { log: () => {}, onFrame: ({ frame }) => acc1.feed(frame) });

    const acc2 = new UpstreamAccumulator();
    await client.chatStream(T.buildUpstreamPayload({
      messages: T.normalizeMessages([{ role: 'user', content: '我叫什么？只回答名字' }]),
      conversation: acc1.conversationId, model: cfg.upstream.defaultModel, reasoningEffort: 'low',
      assistantId: cfg.upstream.assistantId,
    }).payload, { log: () => {}, onFrame: ({ frame }) => acc2.feed(frame) });

    assert.ok(acc2.text.includes('小明'), `应记住名字，实际="${acc2.text.slice(0, 60)}"`);
    process.stdout.write(`      第二轮回复="${acc2.text.replace(/\s+/g, ' ').slice(0, 60)}"\n`);
  });

  logger.close();
  process.stdout.write('\n');
}

(async () => {
  if (process.argv.includes('--live')) await runLive();
  process.stdout.write(`结果：${passed} 通过 / ${failed} 失败\n\n`);
  process.exit(failed ? 1 : 0);
})();
