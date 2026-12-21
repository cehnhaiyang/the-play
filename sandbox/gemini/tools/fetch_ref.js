const http = require('http');
const fs = require('fs');
function getOnce(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({
      host: '127.0.0.1', port: 10810, method: 'GET', path: url,
      headers: { host: u.hostname, 'user-agent': 'Mozilla/5.0', accept: '*/*' },
      timeout: 20000,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, raw: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}
async function getRetry(url, n) {
  for (let i = 0; i < n; i++) {
    try {
      const r = await getOnce(url);
      if (r.raw.length > 200) return r;
    } catch (e) { /* retry */ }
    await new Promise(r => setTimeout(r, 800));
  }
  return null;
}
(async () => {
  const urls = [
    'https://raw.githubusercontent.com/HanaokaYuzu/Gemini-API/main/src/gemini_webapi/types/candidate.py',
    'https://raw.githubusercontent.com/HanaokaYuzu/Gemini-API/main/src/gemini_webapi/client.py',
  ];
  for (const u of urls) {
    const r = await getRetry(u, 8);
    const name = u.split('/').pop();
    if (r) { fs.writeFileSync(__dirname + '/' + name, r.raw); console.log('OK ' + name + ' ' + r.status + ' ' + r.raw.length); }
    else console.log('FAIL ' + name);
  }
})();
