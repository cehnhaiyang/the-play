// 工具自检：写入 + 读取 + 执行
const os = require('os');

const info = {
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  cpus: os.cpus().length,
  cwd: process.cwd(),
  time: new Date().toISOString(),
  sum: [1, 2, 3, 4, 5].reduce((a, b) => a + b, 0),
};

console.log('tool-test.js OK (edited)');
for (const [k, v] of Object.entries(info)) console.log(`${k}: ${v}`);
