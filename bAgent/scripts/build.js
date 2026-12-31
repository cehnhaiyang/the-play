'use strict';

/** 独立构建：vite build + 清单自检。 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const extDir = path.join(__dirname, '..');
const repoRoot = path.join(extDir, '..');
const vite = path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');

execFileSync(process.execPath, [vite, 'build', '--config', path.join(extDir, 'vite.config.mts')], {
    cwd: extDir,
    stdio: 'inherit',
});
execFileSync(process.execPath, [vite, 'build', '--config', path.join(extDir, 'vite.config.mts'), '--mode', 'content'], {
    cwd: extDir,
    stdio: 'inherit',
});
execFileSync(process.execPath, [path.join(__dirname, 'manifest-check.js')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(__dirname, 'sw-check.js')], { stdio: 'inherit' });
