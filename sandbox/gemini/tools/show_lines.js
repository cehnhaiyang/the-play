const fs = require('fs');
const P = 'gemini/gemini-relay-extension/page.js';
const s = fs.readFileSync(P, 'utf8');
const lines = s.split(/\r?\n/);
function findLine(sub){ for(let i=0;i<lines.length;i++) if(lines[i].indexOf(sub)>=0) return i+1; return -1; }
function show(a,b){ for(let i=a;i<=b;i++) console.log(String(i).padStart(4)+': '+lines[i-1]); }
console.log('==== runTaskDirect (clean) ====');
let rd=findLine('function runTaskDirect');
show(rd, rd+22);
console.log('==== handler-level delete ====');
let hd=findLine("if (d.__ga !== 'task' || !d.task) return;");
show(hd, hd+24);
