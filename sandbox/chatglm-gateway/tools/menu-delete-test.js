'use strict';

/**
 * 验证菜单选项 [2]「删除网页端通过该网关创建的所有会话」
 * 真删：先跑一次取消（应不删），再跑一次确认（应删掉并清本地记录）。
 */

const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function runMenuWithInput(input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'main.js')], {
      cwd: ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('close', (code) => resolve({ code, out, err }));

    for (const line of input) child.stdin.write(`${line}\n`);
    child.stdin.end();

    setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 60000);
  });
}

(async () => {
  // ── 第一轮：取消 ───────────────────────────────────────
  const r1 = await runMenuWithInput(['2', 'n', '0']);
  process.stdout.write('── 取消分支输出 ──\n');
  process.stdout.write(r1.out.split('\n').filter(l => /共 \d+ 个会话|\[\s*\d+\]|已取消|删除完成/.test(l)).join('\n'));
  assert.ok(r1.out.includes('已取消，未删除任何会话'), '取消应生效');

  const ledgerFile = path.join(ROOT, 'data', 'created-conversations.json');
  const before = JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).items.length;
  assert.ok(before > 0, '取消后台账不应被清空');
  process.stdout.write(`\n✓ 取消分支正常，台账仍为 ${before} 条\n\n`);

  // ── 第二轮：确认删除 ───────────────────────────────────
  const r2 = await runMenuWithInput(['2', 'y', '0']);
  process.stdout.write('── 确认删除输出 ──\n');
  process.stdout.write(r2.out.split('\n').filter(l => /共 \d+ 个会话|\[\s*\d+\]|已删除|删除完成|台账清掉/.test(l)).join('\n'));

  const m = r2.out.match(/删除完成：成功 (\d+) 个，失败 (\d+) 个/);
  assert.ok(m, '应输出删除结果');
  const [ok, bad] = [Number(m[1]), Number(m[2])];
  process.stdout.write(`\n成功 ${ok}，失败 ${bad}\n`);
  assert.ok(ok > 0, '应至少删掉一个');
  assert.strictEqual(bad, 0, '不应有失败');

  const afterLedger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).items.length;
  assert.strictEqual(afterLedger, 0, '台账应被清空');
  const sessFile = path.join(ROOT, 'data', 'sessions.json');
  const afterSess = JSON.parse(fs.readFileSync(sessFile, 'utf8')).entries.length;
  assert.strictEqual(afterSess, 0, '会话映射应被清空');

  process.stdout.write('\n✓ 台账已清空\n✓ 会话映射已清空\n\n✓ 菜单 [2] 删除会话 通过\n');
  process.exit(0);
})().catch((err) => {
  console.error('\n✗ 失败：', err.message);
  process.exit(1);
});
