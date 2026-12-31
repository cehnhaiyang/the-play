const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/relay.js';
const src = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n');
const lines = src.split('\n');
const hits = [];
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  if (/EXPECT_PB|EXPECT_BUILD|VALID_MODELS|MODEL_WHITELIST|model.*===.*'(auto|flash|pro)'|'flash-lite'.*'flash'|knownModel/i.test(l)) hits.push(i + 1);
}
const shown = new Set();
for (const h of hits) for (let i = Math.max(1, h - 3); i <= Math.min(lines.length, h + 5); i++) shown.add(i);
let last = 0;
for (const i of [...shown].sort((a, b) => a - b)) {
  if (i !== last + 1) console.log('---');
  console.log(i + ': ' + lines[i - 1]);
  last = i;
}
console.log('=== hits: ' + hits.length);
// 找 model 传给任务的地方
const t = src.split('\n');
for (let i = 0; i < t.length; i++) {
  if (/type: 'task'|type:"task"|task: \{|model: model|model: model\b/.test(t[i])) console.log('T ' + (i + 1) + ': ' + t[i]);
}
