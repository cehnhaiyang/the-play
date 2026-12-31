const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/relay.js';
let raw = fs.readFileSync(P, 'utf8');
const report = [];
function sub(name, expect, from, to) {
  const n = raw.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  raw = raw.split(from).join(to);
  report.push(name + ' ok');
}
// relay.js 是 LF; 不能用 CRLF 回写
sub('EXPECT_PB', 1, 'const EXPECT_PB = Number(process.env.EXPECT_PB) || 37;', 'const EXPECT_PB = Number(process.env.EXPECT_PB) || 38;');
fs.writeFileSync(P, raw, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
