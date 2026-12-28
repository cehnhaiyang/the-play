const fs = require('fs');
const s = fs.readFileSync('D:/the-play/sandbox/gemini/README.md', 'utf8');
const a = s.indexOf('## 目录结构');
console.log(s.slice(a, a + 900));
