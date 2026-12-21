const fs = require('fs');
// relay.js: EXPECT_PB 35 -> 36
const R = 'gemini/relay.js';
let r = fs.readFileSync(R, 'utf8');
const before = r;
r = r.replace("const EXPECT_PB = Number(process.env.EXPECT_PB) || 35;", "const EXPECT_PB = Number(process.env.EXPECT_PB) || 36;");
if (r === before) { console.log('relay.js: NO CHANGE (pattern not found)'); }
else { fs.writeFileSync(R, r); console.log('relay.js: EXPECT_PB 35->36 OK'); }
// show the line
const rl = r.split(/\r?\n/);
for (const ln of rl) if (ln.indexOf('EXPECT_PB') >= 0 || ln.indexOf('EXPECT_BUILD') >= 0) console.log('  > ' + ln.trim());
