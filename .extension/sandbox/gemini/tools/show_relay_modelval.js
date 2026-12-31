const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/relay.js';
const lines = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n').split('\n');
const hits = [];
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  if (/auto|flash-lite|flash|pro|model/i.test(l) && /(===|!==|includes|indexOf|Set\(|\[\s*'|allowed|whitelist|invalid|unknown|reject|400)/i.test(l)) hits.push(i + 1);
}
const shown = new Set();
for (const h of hits) for (let i = Math.max(1, h - 3); i <= Math.min(lines.length, h + 3); i++) shown.add(i);
let last = 0;
for (const i of [...shown].sort((a, b) => a - b)) {
  if (i !== last + 1) console.log('---');
  console.log(i + ': ' + lines[i - 1]);
  last = i;
}
console.log('=== hits: ' + hits.length + ' total: ' + lines.length);
