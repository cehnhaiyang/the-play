// relay.js: EXPECT_BUILD 27 -> 28 (bridge.js BUILD 已 +1)
const fs = require('fs');
const P = 'gemini/relay.js';
let src = fs.readFileSync(P, 'utf8');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}
sub('EXPECT_BUILD', 1, 'const EXPECT_BUILD = Number(process.env.EXPECT_BUILD) || 27;', 'const EXPECT_BUILD = Number(process.env.EXPECT_BUILD) || 28;');
fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
