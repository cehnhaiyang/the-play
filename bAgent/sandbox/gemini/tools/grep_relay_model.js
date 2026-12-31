const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/relay.js';
const lines = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n').split('\n');
lines.forEach((l, i) => { if (/auto|flash|pro\b/i.test(l)) console.log((i + 1) + ': ' + l); });
