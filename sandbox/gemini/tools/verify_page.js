const fs = require('fs');
const vm = require('vm');
const P = 'gemini/gemini-relay-extension/page.js';
const s = fs.readFileSync(P, 'utf8');
try {
  new vm.Script(s, { filename: 'page.js' });
  console.log('SYNTAX OK, bytes=' + Buffer.byteLength(s));
} catch (e) {
  console.log('SYNTAX ERROR: ' + e.message);
  process.exit(1);
}
// show the key patched regions
const lines = s.split(/\r?\n/);
function findLine(sub){ for(let i=0;i<lines.length;i++) if(lines[i].indexOf(sub)>=0) return i+1; return -1; }
console.log('PB36 at line', findLine('var PB = 36;'));
console.log('stripRc at line', findLine('function stripRc('));
console.log('deleteConversation at line', findLine('function deleteConversation('));
console.log('del: in runTaskDirect at line', findLine("log.push('del:'"));
