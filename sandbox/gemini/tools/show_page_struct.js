const fs=require('fs');
const P='gemini/gemini-relay-extension/page.js';
const raw=fs.readFileSync(P,'utf8');
const s=raw.replace(/\r\n/g,'\n');
console.log('PB', /var PB\s*=\s*(\d+)/.exec(s)&&RegExp.$1, 'len', s.length);
// find message listener & key functions
const lines=s.split('\n');
const pats=[/addEventListener\('message'/, /__ga ===/, /function rpc/, /function callRpc/, /function bclient/, /function api\(/, /__ga:/, /postMessage\(/, /PB\s*=/, /function handleTask/, /function directGenerate/];
lines.forEach((l,i)=>{ if(pats.some(p=>p.test(l))) console.log((i+1)+': '+l.slice(0,160)); });
console.log('---- head 40 ----');
console.log(lines.slice(0,40).join('\n'));
