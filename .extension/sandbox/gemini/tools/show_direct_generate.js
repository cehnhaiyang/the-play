const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const lines = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n').split('\n');
const hits = [];
for (let i = 0; i < lines.length; i++) {
  if (/directGenerate|x-goog-ext-525001261|featureMode|modeCategory|obfuscatedRemy/i.test(lines[i])) hits.push(i + 1);
}
const shown = new Set();
for (const h of hits) {
  for (let i = Math.max(1, h - 2); i <= Math.min(lines.length, h + 2); i++) shown.add(i);
}
const sorted = [...shown].sort((a, b) => a - b);
let last = 0;
for (const i of sorted) {
  if (i !== last + 1) console.log('---');
  console.log(i + ': ' + lines[i - 1]);
  last = i;
}
console.log('=== total lines: ' + lines.length + ' hits: ' + hits.length);
