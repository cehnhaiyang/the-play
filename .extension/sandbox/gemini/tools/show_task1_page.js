const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const lines = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n').split('\n');
for (let i = 270; i <= 315; i++) console.log(i + ': ' + lines[i - 1]);
console.log('=== buildInner ===');
for (let i = 1486; i <= 1512; i++) console.log(i + ': ' + lines[i - 1]);
console.log('=== directGenerate ===');
for (let i = 1541; i <= 1580; i++) console.log(i + ': ' + lines[i - 1]);
