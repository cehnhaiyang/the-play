'use strict';

/** 语法检查所有源文件 + 校验关键导出存在 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const dirs = ['src', 'tools'];
let bad = 0;

for (const dir of dirs) {
  for (const f of fs.readdirSync(path.join(ROOT, dir))) {
    if (!f.endsWith('.js')) continue;
    const full = path.join(ROOT, dir, f);
    try {
      execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
      console.log(`  ✓ ${dir}/${f}`);
    } catch (err) {
      bad += 1;
      console.log(`  ✗ ${dir}/${f}`);
      console.log(String(err.stderr || err.message).split('\n').slice(0, 8).join('\n'));
    }
  }
}

console.log('\n── 模块导出检查 ──');
const expect = {
  'src/sign.js': ['signOnce', 'signHeaders', 'computeTimestamp', 'md5'],
  'src/logger.js': ['Logger', 'mask', 'oneLine'],
  'src/sse.js': ['SseSplitter', 'UpstreamAccumulator'],
  'src/session.js': ['SessionStore'],
  'src/created.js': ['CreatedLog'],
  'src/config.js': ['loadConfig', 'updateConfigFile', 'resolveModel', 'MODEL_TABLE'],
  'src/auth.js': ['AuthManager'],
  'src/upstream.js': ['UpstreamClient', 'UpstreamError'],
  'src/translate.js': ['buildUpstreamPayload', 'normalizeMessages', 'makeChunk'],
  'src/server.js': ['Gateway'],
  'src/app.js': ['createLogger', 'startGateway'],
  'src/menu.js': ['runMenu'],
};
for (const [rel, names] of Object.entries(expect)) {
  try {
    const mod = require(path.join(ROOT, rel));
    const missing = names.filter(n => mod[n] === undefined);
    if (missing.length) { bad += 1; console.log(`  ✗ ${rel} 缺少: ${missing.join(', ')}`); }
    else console.log(`  ✓ ${rel}`);
  } catch (err) {
    bad += 1;
    console.log(`  ✗ ${rel} 加载失败: ${err.message}`);
  }
}

console.log(bad ? `\n${bad} 处问题` : '\n全部通过');
process.exit(bad ? 1 : 0);
