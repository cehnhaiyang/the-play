const fs = require('fs');
const dir = 'D:/the-play/sandbox/gemini/gemini-relay-extension/';
for (const f of ['page.js', 'bridge.js']) {
  const lines = fs.readFileSync(dir + f, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/normalizeTier|tierSpec|resolveModeId|TIER_DEFAULT|PB = |BUILD = |VALID_MODEL|allowedModel|非法|未知模型|model\)/.test(l)) hits.push(i + 1);
  }
  const shown = new Set();
  for (const h of hits) for (let i = Math.max(1, h - 1); i <= Math.min(lines.length, h + 2); i++) shown.add(i);
  console.log('######## ' + f + ' hits=' + hits.length);
  let last = 0;
  for (const i of [...shown].sort((a, b) => a - b)) {
    if (i !== last + 1) console.log('---');
    console.log(i + ': ' + lines[i - 1]);
    last = i;
  }
}
