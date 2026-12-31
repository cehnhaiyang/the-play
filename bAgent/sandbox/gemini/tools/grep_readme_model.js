const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/README.md';
const lines = fs.readFileSync(P, 'utf8').split('\n');
lines.forEach((l, i) => {
  if (/model|模型|flash|pro|PB|BUILD/.test(l)) console.log((i + 1) + ': ' + l);
});
