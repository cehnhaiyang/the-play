const fs = require('fs');
const vm = require('vm');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const s = fs.readFileSync(P, 'utf8');
try {
  new vm.Script(s, { filename: 'page.js' });
  console.log('SYNTAX OK, bytes=' + Buffer.byteLength(s));
} catch (e) {
  console.log('SYNTAX ERROR: ' + e.message);
  process.exit(1);
}
const lines = s.split(/\r?\n/);
function findLine(sub) { for (let i = 0; i < lines.length; i++) if (lines[i].indexOf(sub) >= 0) return i + 1; return -1; }
console.log('PB37 at line', findLine('var PB = 37;'));
console.log('exportCurrentChat at', findLine('function exportCurrentChat('));
console.log('zipStore at', findLine('function zipStore('));
console.log('export handler at', findLine("d.__ga === 'export'"));
console.log('task handler at', findLine("if (d.__ga !== 'task' || !d.task) return;"));
// top-level identifiers of the inserted block should not collide with earlier definitions
const ids = ['mdSkipEl','mdInline','mdBlocks','mdList','mdTable','imgToken','imgToJpeg','canvasJpeg','crc32','zipStore','downloadBytes','convTitle','exportCurrentChat','u8FromStr','u8FromDataUrl','safeName','stamp','pad2'];
for (const id of ids) {
  const n = lines.filter(l => l.indexOf('function ' + id + '(') >= 0).length;
  if (n !== 1) console.log('WARN dup ' + id + ' x' + n);
}
console.log('done');
