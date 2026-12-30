const fs = require('fs');
const dir = 'D:/the-play/sandbox/gemini/';
for (const f of ['relay.js', 'gemini-relay-extension/page.js', 'gemini-relay-extension/bridge.js', 'README.md']) {
  const b = fs.readFileSync(dir + f);
  const crlf = (b.toString('utf8').match(/\r\n/g) || []).length;
  const lf = (b.toString('utf8').match(/(?<!\r)\n/g) || []).length;
  console.log(f + ' bytes=' + b.length + ' crlf=' + crlf + ' lf=' + lf);
}
