const fs=require('fs');
const s=fs.readFileSync('gemini/gemini-relay-extension/page.js','utf8').replace(/\r\n/g,'\n').split('\n');
const [a,b]=process.argv.slice(2).map(Number);
console.log(s.slice(a-1,b).join('\n'));
