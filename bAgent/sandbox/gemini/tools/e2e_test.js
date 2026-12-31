'use strict';
const http = require('http');
function post(path, obj) {
  const data = Buffer.from(JSON.stringify(obj), 'utf8');
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: 8787, method: 'POST', path,
      headers: { 'content-type': 'application/json', 'content-length': data.length }, timeout: 120000,
    }, res => {
      const c = [];
      res.on('data', d => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString('utf8') }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout 120s')));
    req.write(data); req.end();
  });
}
(async () => {
  const t0 = Date.now();
  const r = await post('/v1/chat/completions', {
    model: 'auto',
    messages: [{ role: 'user', content: '你好' }],
  });
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('HTTP', r.status, 'in', dt + 's');
  let j = null; try { j = JSON.parse(r.body); } catch (e) {}
  if (!j) { console.log('RAW', r.body.slice(0, 500)); return; }
  const ch = (j.choices && j.choices[0] && j.choices[0].message) || {};
  console.log('content   =', JSON.stringify(ch.content));
  console.log('reasoning =', JSON.stringify(ch.reasoning_content));
  console.log('relay     =', JSON.stringify(j.relay));
})();
