'use strict';

/**
 * 菜单冒烟测试：管道喂输入，验证菜单渲染、无效选择、日志等级写回 config.json
 */

const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const cfgFile = path.join(ROOT, 'config.json');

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

    setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 15000);
  });
}

(async () => {
  const before = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const originalLevel = before.log.level;

  // 菜单 → 非法输入 → 设置日志等级 → 退出
  const r1 = await runMenuWithInput(['9', '1', '3', '0']);

  process.stdout.write('── 菜单输出 ──\n');
  process.stdout.write(r1.out);
  if (r1.err) process.stdout.write(`── stderr ──\n${r1.err}`);

  assert.ok(r1.out.includes('[1] 设置日志等级'), '应有选项 1');
  assert.ok(r1.out.includes('[2] 删除网页端通过该网关创建的所有会话'), '应有选项 2');
  assert.ok(r1.out.includes('[3] 启动网关'), '应有选项 3');
  assert.ok(r1.out.includes('无效选择'), '非法输入应给出提示');
  assert.ok(r1.out.includes('日志等级已设为 info'), '应确认设置成功');

  const after = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  process.stdout.write(`\nconfig.json log.level: ${originalLevel} → ${after.log.level}\n`);
  assert.strictEqual(after.log.level, 'info', '日志等级应写回 config.json');

  // 恢复原值
  after.log.level = originalLevel;
  fs.writeFileSync(cfgFile, `${JSON.stringify(after, null, 2)}\n`, 'utf8');

  process.stdout.write('\n✓ 菜单冒烟测试通过\n');
  process.exit(0);
})();
