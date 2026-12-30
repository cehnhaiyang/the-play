const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const lines = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n').split('\n');
for (let i = 1480; i <= 1600; i++) console.log(i + ': ' + lines[i - 1]);
