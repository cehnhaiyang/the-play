const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/bridge.js';
const lines = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n').split('\n');
lines.forEach((l, i) => { if (/model|BUILD = |task/.test(l)) console.log((i + 1) + ': ' + l); });
