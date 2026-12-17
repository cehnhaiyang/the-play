'use strict';

/**
 * 验证菜单选项 [3]「启动网关」：启动后能真的处理请求，Ctrl+C 后回到菜单。
 * 同时验证台账 created-conversations.json 会被写入。
 */

const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8902;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'main.js')], {
    cwd: ROOT,
    env: { ...process.env, CHATGLM_PORT: String(PORT) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });

  const waitFor = async (predicate, timeoutMs = 20000, label = '') => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (predicate()) return true;
      if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
      await sleep(150);
    }
  };

  // 进入菜单 → 选 3 启动网关
  await waitFor(() => out.includes('请选择 [0-3]'), 8000, '菜单出现');
  child.stdin.write('3\n');

  await waitFor(() => out.includes('网关已就绪') || out.includes('监听地址'), 20000, '网关启动');
  console.log('✓ 网关已从菜单启动');

  // 发一个真实请求
  const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'glm-5.4-fast', stream: false, messages: [{ role: 'user', content: '只回复两个字：可用' }] }),
  });
  const j = await r.json();
  console.log('✓ 请求成功，回复：', JSON.stringify(j.choices?.[0]?.message?.content?.slice(0, 30)));
  assert.ok(j.choices[0].message.content.length > 0, '应有回复');

  // 台账应被写入
  const createdFile = path.join(ROOT, 'data', 'created-conversations.json');
  await sleep(400);
  assert.ok(fs.existsSync(createdFile), 'created-conversations.json 应被创建');
  const ledger = JSON.parse(fs.readFileSync(createdFile, 'utf8'));
  console.log('✓ 台账条目数：', ledger.items.length);
  assert.ok(ledger.items.length >= 1, '台账应至少 1 条');
  console.log('   最新一条：', JSON.stringify(ledger.items[ledger.items.length - 1]).slice(0, 160));

  // 输入 q 回车停止网关 → 应回到菜单
  // （Windows 下外部进程无法给 Node 投递 SIGINT，所以用 q 这条路径验证）
  child.stdin.write('q\n');
  await waitFor(() => out.includes('网关已停止，已回到主菜单'), 10000, '回到菜单');
  console.log('✓ 输入 q 后已回到菜单');

  // 回到菜单后网关应真的停了
  let alive = true;
  try { await fetch(`http://127.0.0.1:${PORT}/health`); } catch { alive = false; }
  assert.strictEqual(alive, false, '网关应已停止监听');
  console.log('✓ 网关端口已释放');

  // 再按 0 退出
  child.stdin.write('0\n');
  await new Promise(res => child.on('close', res));
  console.log('✓ 已退出');

  console.log('\n✓ 菜单 [3] 启动网关 全流程通过');
  process.exit(0);
})().catch(async (err) => {
  console.error('✗ 失败：', err.message);
  process.exit(1);
});
