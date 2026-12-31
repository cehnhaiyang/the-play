const fs = require('fs');
const dir = 'D:/the-play/sandbox/gemini/gemini-relay-extension';
for (const f of fs.readdirSync(dir)) {
  const p = dir + '/' + f;
  const s = fs.readFileSync(p, 'utf8');
  const lines = s.split(/\r?\n/);
  const hits = [];
  lines.forEach((l, i) => {
    if (/export|导出|download|\.jpg|jpeg|zip/i.test(l)) hits.push((i + 1) + ': ' + l.trim().slice(0, 160));
  });
  console.log('==== ' + f + ' (' + hits.length + ')');
  console.log(hits.slice(0, 80).join('\n'));
}
