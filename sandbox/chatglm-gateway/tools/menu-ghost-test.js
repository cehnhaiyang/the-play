'use strict';

/**
 * 验证「已不存在的会话」会被标出来并顺带清掉本地记录
 * 做法：往台账里塞一个假 id，然后跑菜单 [2] 看提示
 */

const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const ledgerFile = path.join(ROOT, 'data', 'created-conversations.json');

(async () => {
  const fake = {
    conversationId: '0000000000000000000000ff',
    createdAt: Date.now(),
    label: '这是条已经不存在的会话',
    model: 'glm-5.4',
  };
  const cur = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
  cur.items.push(fake);
  fs.writeFileSync(ledgerFile, `${JSON.stringify(cur, null, 2)}\n`, 'utf8');

  const out = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'main.js')], {
      cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d.toString(); });
    child.on('close', () => resolve(buf));
    for (const line of ['2', 'y', '0']) child.stdin.write(`${line}\n`);
    child.stdin.end();
    setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 60000);
  });

  const relevant = out.split('\n').filter(l => /共 \d+ 个会话|上游已不存在|\[\s*\d+\] 0000|删除完成|台账清掉/.test(l));
  process.stdout.write(relevant.join('\n'));
  process.stdout.write('\n');

  assert.ok(out.includes('上游已不存在'), '应标出上游已不存在的会话');
  assert.ok(/台账清掉 1 条/.test(out), '应把本地那条记录一起清掉');

  const after = JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).items;
  assert.strictEqual(after.length, 0, '台账应清空');

  process.stdout.write('\n✓ 已不存在的会话能被识别并清理\n');
  process.exit(0);
})().catch((err) => {
  console.error('\n✗ 失败：', err.message);
  process.exit(1);
});
