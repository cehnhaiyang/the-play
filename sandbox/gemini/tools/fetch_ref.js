const http = require('http');
const fs = require('fs');

function getOnce(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({
      host: '127.0.0.1', port: 10810, method: 'GET', path: url,
      headers: {
        host: u.hostname, 'user-agent': 'Mozilla/5.0',
        accept: '*/*', 'proxy-connection': 'keep-alive',
      },
      timeout: 15000,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}
async function getRetry(url, tries) {
  for (let i = 0; i < tries; i++) {
    try { const r = await getOnce(url); if (r.raw.length > 200) return r; }
    catch (e) {}
    await new Promise(r => setTimeout(r, 500));
  }
  return null;
}
(async () => {
  const urls = [
    'https://cdn.jsdelivr.net/gh/HanaokaYuzu/Gemini-API@main/src/gemini_webapi/constants.py',
  ];
  for (const u of urls) {
    const r = await getRetry(u, 5);
    const name = 'jsd_' + u.split('/').pop();
    if (r) { fs.writeFileSync(__dirname + '/' + name, r.raw); console.log('OK ' + name + ' status ' + r.status + ' len ' + r.raw.length); }
    else console.log('FAIL ' + u);
  }
})();
