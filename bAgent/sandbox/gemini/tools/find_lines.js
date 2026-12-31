const fs = require('fs');
const p = process.argv[2] || 'gemini/gemini-relay-extension/page.js';
let s = fs.readFileSync(p, 'utf8');
const lines = s.split(/\r?\n/);
const anchors = [
  'function leaves(',
  'if (p[4] != null) { var b = []; leaves(p[4], b);',
  'if (p[4] != null) { var th = []; leaves(p[4], th);',
  'function runTaskDirect(t) {',
  '// 直连版 runTask',
  'function directGenerate(prompt, opts) {',
  'var PB = 35;',
];
for (const a of anchors) {
  let found = [];
  for (let i = 0; i < lines.length; i++) if (lines[i].indexOf(a) >= 0) found.push(i + 1);
  console.log(JSON.stringify(a) + ' -> lines ' + JSON.stringify(found));
}
console.log('total lines: ' + lines.length + ' | has CRLF: ' + (s.indexOf('\r\n') >= 0));
