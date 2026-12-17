'use strict';
const fs = require('node:fs');
const path = require('node:path');
const dir = path.resolve(__dirname, '..', 'logs');
const files = fs.readdirSync(dir).filter(f => f.startsWith('gateway-')).sort();
const latest = files[files.length - 1];
const full = fs.readFileSync(path.join(dir, latest), 'utf8');
const lines = full.split('\n').filter(Boolean);
console.log('file:', latest, 'bytes:', full.length, 'lines:', lines.length);
console.log('--- 前 20 行 ---');
console.log(lines.slice(0, 20).join('\n'));
console.log('--- 含 #帧 的样例行 ---');
console.log(lines.filter(l => l.includes('#00')).slice(0, 6).join('\n'));
console.log('--- 最后 12 行 ---');
console.log(lines.slice(-12).join('\n'));
const counts = {};
for (const l of lines) { const m = l.match(/\] \[(\w+)\s*\]/); if (m) counts[m[1]] = (counts[m[1]] || 0) + 1; }
console.log('level counts:', JSON.stringify(counts));
