'use strict';

/**
 * 独立测试入口：用 tsc 将 src/domain 与 src/engine 编译到 test/build/，
 * 再执行 agenttools.test.js。
 *
 * 优先使用 bAgent/node_modules 中的 TypeScript，找不到时回退到上级目录
 * node_modules（与 scripts/check.js 保持同一约定）。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const testDir = __dirname;
const extDir = path.join(testDir, '..');
const repoRoot = path.join(extDir, '..');

const candidates = [
    path.join(extDir, 'node_modules', 'typescript', 'bin', 'tsc'),
    path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
];
const tsc = candidates.find((p) => fs.existsSync(p));

if (!tsc) {
    console.error('未找到 TypeScript 编译器（tsc）。请先安装 typescript（如：npm install -D typescript）。');
    process.exit(1);
}

execFileSync(process.execPath, [tsc, '-p', path.join(testDir, 'tsconfig.json')], {
    cwd: extDir,
    stdio: 'inherit',
});

const { run } = require('./agenttools.test.js');
run().then(
    (ok) => { process.exitCode = ok ? 0 : 1; },
    (err) => {
        console.error(err);
        process.exitCode = 1;
    },
);
