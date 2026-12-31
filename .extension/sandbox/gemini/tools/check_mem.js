const { execFileSync } = require('child_process');
const fs = require('fs');
const files = ['gemini/relay.js', 'gemini/gemini-relay-extension/page.js',
  'gemini/gemini-relay-extension/bridge.js', 'gemini/gemini-relay-extension/background.js',
  'gemini/gemini-relay-extension/popup.js'];
for (const f of files) {
  const b = fs.readFileSync(f);
  const s = b.toString('utf8');
  const crlf = (s.match(/\r\n/g) || []).length, lf = (s.match(/(?<!\r)\n/g) || []).length;
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    console.log('SYNTAX OK  ' + f + '  bytes=' + b.length + ' crlf=' + crlf + ' lf=' + lf);
  } catch (e) {
    console.log('SYNTAX ERR ' + f + '\n' + String(e.stderr || e).slice(0, 600));
  }
}
// 关键锚点检查
const pg = fs.readFileSync('gemini/gemini-relay-extension/page.js', 'utf8');
console.log('PB39', /var PB = 39;/.test(pg), 'memCall', /function memCall/.test(pg), 'memory branch', /__ga === 'memory'/.test(pg));
const br = fs.readFileSync('gemini/gemini-relay-extension/bridge.js', 'utf8');
console.log('BUILD28', /var BUILD = 28;/.test(br), 'readMemory', /function readMemory/.test(br), 'memory-tab', /memory-tab/.test(br));
const bg = fs.readFileSync('gemini/gemini-relay-extension/background.js', 'utf8');
console.log('memory-op', /msg.type === 'memory-op'/.test(bg), 'doMemory', /async function doMemory/.test(bg), 'download-text', /download-text/.test(bg));
const rl = fs.readFileSync('gemini/relay.js', 'utf8');
console.log('EXPECT_BUILD28', /EXPECT_BUILD\) \|\| 28/.test(rl), 'EXPECT_PB39', /EXPECT_PB\) \|\| 39/.test(rl));
