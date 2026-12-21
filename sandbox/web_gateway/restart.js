// 后台启动网关（命令行 / 脚本场景）。日常使用直接双击 start-gateway.bat
const { execSync, spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const PORT = Number(process.env.GATEWAY_PORT || process.env.PORT || 8790);
const LOG_FILE = path.join(__dirname, 'gateway.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 端口上是否有服务在响应 /health */
function probe() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/health', timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

/** 结束占用指定端口的进程（仅 Windows） */
function killPortHolders(port) {
  if (process.platform !== 'win32') return;
  let out = '';
  try { out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8' }); } catch { return; }
  const pids = new Set();
  for (const line of out.split(/\r?\n/)) {
    const m = line.trim().match(/LISTENING\s+(\d+)/);
    if (m) pids.add(m[1]);
  }
  for (const pid of pids) {
    try {
      execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' });
      console.log(`已结束占用端口 ${port} 的进程 PID ${pid}`);
    } catch { /* 进程可能已退出 */ }
  }
}

async function main() {
  // 主端口 + 兼容端口（8787）都清掉，免得 EADDRINUSE
  killPortHolders(PORT);
  if (PORT !== 8787) killPortHolders(8787);

  // 等旧进程真正释放端口，否则新进程会 EADDRINUSE
  const freeBy = Date.now() + 8000;
  while (await probe()) {
    if (Date.now() > freeBy) {
      console.log(`端口 ${PORT} 始终未释放，请手动结束占用它的进程`);
      process.exit(1);
    }
    await sleep(200);
  }

  const out = fs.openSync(LOG_FILE, 'a');
  const child = spawn(process.execPath, [path.join(__dirname, 'src', 'main.js')], {
    detached: true,
    stdio: ['ignore', out, out],
    env: process.env,
  });
  child.unref();

  const readyBy = Date.now() + 10000;
  for (;;) {
    if (child.exitCode !== null) {
      console.log(`网关启动后立即退出（code ${child.exitCode}），日志末尾：`);
      try { console.log(fs.readFileSync(LOG_FILE, 'utf8').slice(-1500)); } catch { /* 无日志 */ }
      process.exit(1);
    }
    if (await probe()) {
      console.log(`网关已就绪：http://127.0.0.1:${PORT}（PID ${child.pid}，日志 ${LOG_FILE}）`);
      process.exit(0);
    }
    if (Date.now() > readyBy) {
      console.log('启动超时，日志末尾：');
      try { console.log(fs.readFileSync(LOG_FILE, 'utf8').slice(-1500)); } catch { /* 无日志 */ }
      process.exit(1);
    }
    await sleep(200);
  }
}

main();
