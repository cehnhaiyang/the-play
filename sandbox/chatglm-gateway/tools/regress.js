'use strict';

/** 全套回归：依次跑 lint / self-test / menu / e2e / menu-serve / menu-delete / ghost / 复用开关 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const steps = [
  ['lint.js', '语法 + 导出检查'],
  ['self-test.js', '离线自检'],
  ['menu-test.js', '菜单渲染 + 日志等级'],
  ['e2e-test.js', '端到端（--serve）'],
  ['menu-serve-test.js', '菜单 [3] 启动网关'],
  ['menu-delete-test.js', '菜单 [2] 删会话'],
  ['menu-ghost-test.js', '上游已不存在的会话'],
  ['verify-reuse-opt.js', 'reuse_session:true 复用同一会话'],
  ['verify-idle-timeout.js', '空闲超时语义'],
];
let failed = 0;
for (const [file, label] of steps) {
  process.stdout.write(`\n${'═'.repeat(70)}\n▶ ${label}  (${file})\n${'═'.repeat(70)}\n`);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', file)], {
    cwd: ROOT,
    stdio: 'inherit',
    timeout: 300000,
  });
  if (r.status !== 0) {
    failed += 1;
    process.stdout.write(`\n✗ ${file} 失败（exit ${r.status}）\n`);
  } else {
    process.stdout.write(`\n✓ ${file} 通过\n`);
  }
}

process.stdout.write(`\n${'═'.repeat(70)}\n`);
process.stdout.write(failed ? `✗ ${failed} 个步骤失败\n` : '✓ 全部回归通过\n');
process.exit(failed ? 1 : 0);
