// 调一次 /export 导出「页面当前所在会话」, 打印 relay 应答(只回路径, 不回 base64)
const http = require('http');
function get(path, ms) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: 8787, path: path, timeout: ms || 150000 }, (r) => {
      const cs = [];
      r.on('data', c => cs.push(c));
      r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(cs).toString('utf8') }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }); });
    req.on('error', e => resolve({ status: 0, body: 'ERR ' + e.code }));
  });
}
(async () => {
  const t0 = Date.now();
  const d = await get('/export');
  console.log('/export ->', d.status, 'in', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  console.log(d.body);
})();
