'use strict';
const net = require('net');
function probe(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: port, timeout: 1200 });
    s.once('connect', () => { s.destroy(); resolve(port + ' LISTEN'); });
    s.once('timeout', () => { s.destroy(); resolve(port + ' timeout'); });
    s.once('error', (e) => { resolve(port + ' ' + e.code); });
  });
}
(async () => {
  for (const p of [8787, 8788, 8789, 8790]) console.log(await probe(p));
})();
