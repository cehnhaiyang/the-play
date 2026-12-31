// 只读自检: 打 /doctor, 打印原始 JSON
const http = require('http');
function get(path, ms) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: 8787, path: path, timeout: ms || 5000 }, (r) => {
      const cs = [];
      r.on('data', c => cs.push(c));
      r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(cs).toString('utf8') }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }); });
    req.on('error', e => resolve({ status: 0, body: 'ERR ' + e.code }));
  });
}
(async () => {
  const d = await get('/doctor');
  console.log('/doctor ->', d.status, d.body);
})();
