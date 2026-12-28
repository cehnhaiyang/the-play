const fs = require('fs');
const vm = require('vm');
const files = [
  'D:/the-play/sandbox/gemini/gemini-relay-extension/bridge.js',
  'D:/the-play/sandbox/gemini/relay.js',
  'D:/the-play/sandbox/gemini/gemini-relay-extension/background.js',
];
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  try { new vm.Script(s, { filename: f }); console.log('OK  ' + f.split('/').pop() + '  ' + Buffer.byteLength(s) + 'B'); }
  catch (e) { console.log('ERR ' + f.split('/').pop() + ': ' + e.message); }
}
// 版本号三处必须一致: bridge BUILD / relay EXPECT_BUILD、page PB / relay EXPECT_PB
const br = fs.readFileSync(files[0], 'utf8'), rl = fs.readFileSync(files[1], 'utf8'), pg = fs.readFileSync('D:/the-play/sandbox/gemini/gemini-relay-extension/page.js', 'utf8');
const pick = (s, re) => (re.exec(s) || [])[1];
console.log('bridge BUILD = ' + pick(br, /var BUILD = (\d+);/));
console.log('relay EXPECT_BUILD = ' + pick(rl, /EXPECT_BUILD\) \|\| (\d+)/));
console.log('page PB = ' + pick(pg, /var PB = (\d+);/));
console.log('relay EXPECT_PB = ' + pick(rl, /EXPECT_PB\) \|\| (\d+)/));
