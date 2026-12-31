const fs = require('fs');
const p = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const src = fs.readFileSync(p, 'utf8');
const lines = src.split(/\r?\n/);
const re = /^\s*(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/;
const out = [];
lines.forEach((l, i) => {
  const m = l.match(re);
  if (m) out.push((i + 1) + ': ' + m[1]);
  else if (/^var\s+[A-Za-z0-9_$]+\s*=\s*function/.test(l)) out.push((i + 1) + ': ' + l.trim().slice(0, 80));
});
console.log(out.join('\n'));
console.log('---- total lines', lines.length);
