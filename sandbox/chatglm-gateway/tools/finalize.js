'use strict';

/** 收尾检查：bat 换行、残留、目录清单、config.json 状态 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const bat = fs.readFileSync(path.join(ROOT, 'start-gateway.bat'));
const text = bat.toString('utf8');
const crlf = (text.match(/\r\n/g) || []).length;
const lf = (text.match(/\n/g) || []).length;
console.log(`bat: ${bat.length} bytes, LF=${lf}, CRLF=${crlf} → ${crlf === lf ? '✓ 全 CRLF' : '✗ 有裸 LF'}`);

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
console.log(`config.json log.level = ${cfg.log.level}`);

for (const f of ['data/created-conversations.json', 'data/sessions.json']) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) { console.log(`${f}: 不存在`); continue; }
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  const n = Array.isArray(j.items) ? j.items.length : (Array.isArray(j.entries) ? j.entries.length : '?');
  console.log(`${f}: ${n} 条`);
}

console.log('\n── 文件清单 ──');
function walk(dir, prefix = '') {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      console.log(`${prefix}${e.name}/`);
      if (e.name !== 'logs') walk(full, `${prefix}  `);
    } else {
      console.log(`${prefix}${e.name}  (${fs.statSync(full).size} B)`);
    }
  }
}
walk(ROOT);

const logDir = path.join(ROOT, 'logs');
if (fs.existsSync(logDir)) {
  const logs = fs.readdirSync(logDir);
  console.log(`\nlogs/: ${logs.length} 个文件`);
}
