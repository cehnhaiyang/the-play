const fs = require('fs');
const s = fs.readFileSync('gemini/README.md', 'utf8');
const L = s.split('\n');
console.log('TOTAL', L.length);
L.forEach((l, i) => {
  if (/^#{1,4} /.test(l) || /PB=|BUILD=|EXPECT_PB|popup|弹窗|扩展图标|task_1/.test(l)) console.log((i + 1) + ': ' + l.slice(0, 150));
});
