const fs = require('fs');
const s = fs.readFileSync('D:/the-play/sandbox/gemini/relay.js', 'utf8');
const lines = s.split(/\r?\n/);
const a = lines.findIndex(l => l.indexOf("if (path === '/export')") >= 0);
const b = lines.findIndex((l, i) => i > a && l.indexOf('service worker 的分阶段进度上报') >= 0);
for (let i = a; i < b; i++) console.log((i + 1) + ': ' + lines[i]);
