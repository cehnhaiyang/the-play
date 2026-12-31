const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/relay.js';
const lines = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n').split('\n');
for (let i = 230; i <= 330; i++) console.log(i + ': ' + lines[i - 1]);
console.log('=== 640..710 ===');
for (let i = 645; i <= 715; i++) console.log(i + ': ' + lines[i - 1]);
