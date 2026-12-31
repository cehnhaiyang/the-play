'use strict';

/** 独立类型检查：直接调用本仓库已安装的 tsc，不需要 .extension 自带 node_modules。 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const extDir = path.join(__dirname, '..');
const repoRoot = path.join(extDir, '..');
const tsc = path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
const config = path.join(extDir, 'tsconfig.json');

execFileSync(process.execPath, [tsc, '--noEmit', '--pretty', 'false', '-p', config], {
    cwd: extDir,
    stdio: 'inherit',
});
