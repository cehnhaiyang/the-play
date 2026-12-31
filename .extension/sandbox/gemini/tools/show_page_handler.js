const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const lines = fs.readFileSync(P, 'utf8').split(/\r?\n/);
const at = lines.findIndex(l => l.indexOf("d.__ga === 'export'") >= 0) + 1;
for (let i = at - 8; i < at + 14; i++) console.log((i + 1) + ': ' + lines[i]);
