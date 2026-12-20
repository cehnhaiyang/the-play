const fs = require('fs');
const lines = fs.readFileSync('qwen-gateway/NOTES.md', 'utf8').split(/\r?\n/);
lines.forEach((l, i) => { if (/等待|接入|心跳|页面脚本/.test(l)) console.log(`${i + 1}: ${l}`); });
