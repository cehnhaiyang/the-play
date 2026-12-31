'use strict';
const http = require('http');
function get(path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: 8787, method: 'GET', path, timeout: 15000 }, res => {
      const c = [];
      res.on('data', d => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString('utf8') }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}
(async () => {
  const d = await get('/doctor');
  console.log('DOCTOR', d.status, d.body);
  const s = await get('/status');
  console.log('STATUS', s.status, s.body);
})();
