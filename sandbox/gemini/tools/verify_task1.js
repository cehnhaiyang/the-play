const fs = require('fs');
const vm = require('vm');
const dir = 'D:/the-play/sandbox/gemini/gemini-relay-extension/';
for (const f of ['page.js', 'bridge.js', 'background.js', 'popup.js']) {
  try { new vm.Script(fs.readFileSync(dir + f, 'utf8'), { filename: f }); console.log(f + ' syntax OK'); }
  catch (e) { console.log(f + ' SYNTAX FAIL: ' + e.message); }
}
try { new vm.Script(fs.readFileSync('D:/the-play/sandbox/gemini/relay.js', 'utf8'), { filename: 'relay.js' }); console.log('relay.js syntax OK'); }
catch (e) { console.log('relay.js SYNTAX FAIL: ' + e.message); }

const p = fs.readFileSync(dir + 'page.js', 'utf8').replace(/\r\n/g, '\n');
console.log('PB line: ' + (p.match(/var PB = \d+/) || [])[0]);
console.log('task_1 in TIER: ' + /'task_1':/.test(p));
console.log('a[49] set: ' + /a\[49\] = featureMode/.test(p));
console.log('featureMode passed: ' + /spec\.featureMode\)/.test(p));
const r = fs.readFileSync('D:/the-play/sandbox/gemini/relay.js', 'utf8');
console.log('EXPECT_PB line: ' + (r.match(/const EXPECT_PB = .*/) || [])[0]);
console.log('EXPECT_BUILD line: ' + (r.match(/const EXPECT_BUILD = .*/) || [])[0]);
const b = fs.readFileSync(dir + 'bridge.js', 'utf8');
console.log('BUILD line: ' + (b.match(/var BUILD = \d+/) || [])[0]);
