const fs = require('fs');
const vm = require('vm');
const files = {
  bridge: 'D:/the-play/sandbox/gemini/gemini-relay-extension/bridge.js',
  relay: 'D:/the-play/sandbox/gemini/relay.js',
  bg: 'D:/the-play/sandbox/gemini/gemini-relay-extension/background.js',
  page: 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js',
};
for (const k in files) {
  const s = fs.readFileSync(files[k], 'utf8');
  try { new vm.Script(s, { filename: k }); console.log('OK  ' + k + '  ' + Buffer.byteLength(s) + 'B'); }
  catch (e) { console.log('ERR ' + k + ': ' + e.message); }
}
const rl = fs.readFileSync(files.relay, 'utf8');
const i = rl.indexOf("if (path === '/export')");
console.log('---- relay /export ----');
console.log(rl.slice(i, i + 2600));
