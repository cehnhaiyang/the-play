const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const lines = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n').split('\n');
const hits = [];
for (let i = 0; i < lines.length; i++) {
  if (/tierSpec|TIER_|cf41b0e0dd7d53e5|fbb127bbb056c959|9d8ca3786ebdfbea/.test(lines[i])) hits.push(i + 1);
}
const shown = new Set();
for (const h of hits) for (let i = Math.max(1, h - 3); i <= Math.min(lines.length, h + 6); i++) shown.add(i);
let last = 0;
for (const i of [...shown].sort((a, b) => a - b)) {
  if (i !== last + 1) console.log('---');
  console.log(i + ': ' + lines[i - 1]);
  last = i;
}
console.log('=== hits: ' + hits.length);
