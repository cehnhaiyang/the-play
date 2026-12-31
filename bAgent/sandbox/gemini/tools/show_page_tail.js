const fs=require('fs');
const s=fs.readFileSync('gemini/gemini-relay-extension/page.js','utf8').replace(/\r\n/g,'\n').split('\n');
console.log('TOTAL', s.length);
console.log(s.slice(2139,2240).join('\n'));
