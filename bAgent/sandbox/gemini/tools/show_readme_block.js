const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/README.md';
const lines = fs.readFileSync(P, 'utf8').split('\n');
for (let i = 44; i <= 62; i++) console.log(i + ': ' + lines[i - 1]);
console.log('==== 240..262');
for (let i = 240; i <= 262; i++) console.log(i + ': ' + lines[i - 1]);
