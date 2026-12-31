// 4) relay.js: EXPECT_BUILD 26 -> 27 (page.js PB 仍是 37, 没改)
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/relay.js';
let src = fs.readFileSync(P, 'utf8');
const from = 'const EXPECT_BUILD = Number(process.env.EXPECT_BUILD) || 26;';
const n = src.split(from).length - 1;
if (n !== 1) throw new Error('EXPECT_BUILD 期望 1 处, 实际 ' + n);
src = src.split(from).join('const EXPECT_BUILD = Number(process.env.EXPECT_BUILD) || 27;');
fs.writeFileSync(P, src, 'utf8');
console.log('ok, bytes=' + fs.statSync(P).size);
