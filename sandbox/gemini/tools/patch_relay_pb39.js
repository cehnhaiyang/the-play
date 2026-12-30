// relay.js: EXPECT_PB 38 -> 39 (page.js 新增记忆通道, PB 已 +1)
const fs = require('fs');
const P = 'gemini/relay.js';
let src = fs.readFileSync(P, 'utf8');
if (/\r\n/.test(src)) throw new Error('relay.js 是 CRLF');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}
sub('EXPECT_PB', 1, 'const EXPECT_PB = Number(process.env.EXPECT_PB) || 38;', 'const EXPECT_PB = Number(process.env.EXPECT_PB) || 39;');
fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
