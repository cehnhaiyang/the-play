'use strict';

/**
 * 入口
 *
 *   node src/main.js            前台运行，日志直接打在 .bat 窗口里
 *   node src/main.js --serve    同上（脚本 / 自检用，跳过任何交互）
 *
 * 本文件没有菜单：启动即监听，Ctrl+C 停止。
 * 双击 start-gateway.bat 时先由 src/cli.js 给出菜单（日志等级 / 删会话 / 启动网关），
 * 选「启动网关」才会跑到这里。
 */

const { loadConfig } = require('./config');
const { Logger } = require('./logger');
const { Gateway } = require('./gateway');

function printBanner({ config, logger, main }) {
  const bar = '='.repeat(64);
  const width = (s) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  const item = (label, value) => `   ${label}${' '.repeat(Math.max(1, 12 - width(label)))}${value}`;

  console.log('');
  console.log(bar);
  console.log('   Web Gateway  ·  OpenAI 兼容接口');
  console.log(bar);
  logger.info('SYS', item('监听地址', `http://${main.host}:${main.port}`));
  logger.info('SYS', item('默认模型', config.qwen.upstream.model));
  logger.info('SYS', item('健康检查', `http://${main.host}:${main.port}/health`));
  logger.info('SYS', item('页面脚本', '由浏览器扩展注入 chat.qwen.ai 页面'));
  console.log('');
  logger.info('SYS', '首次使用需在 chrome://extensions 加载一次 extension 文件夹：');
  logger.info('SYS', '开启「开发者模式」→「加载已解压的扩展程序」→ 选 extension');
  logger.info('SYS', '网关与脚本的状态看工具栏的 Web Gateway 图标');
  console.log('');
  logger.info('SYS', '网关已就绪（Ctrl+C 停止）');
  console.log('');
}

async function serve() {
  const config = loadConfig();
  const logger = new Logger({
    level: config.log.level,
    fileLevel: config.log.fileLevel,
    dir: config.paths.logs,
    filePrefix: 'gateway',
  });

  logger.info('SYS', `配置来源: ${config.paths.configFile}`);

  const gateway = new Gateway({ config, logger });

  let main;
  try {
    main = await gateway.listen();
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      logger.error('ERR', `端口 ${config.server.port} 已被占用，请关掉旧网关进程或改 config.json 的 server.port`);
    } else {
      logger.error('ERR', `启动失败：${(err && err.stack) || err}`);
    }
    logger.close();
    process.exit(1);
    return;
  }

  printBanner({ config, logger, main });

  // chatglm 的 access_token 约 6 天过期：快过期了就先刷一次，别等第一个请求才刷
  gateway.chatglm.ensureFreshToken().catch(() => {});

  const heartbeat = setInterval(() => {
    const q = gateway.qwen.queue.stats();
    logger.info('SYS', `心跳 · 排队 ${q.waiting} · 进行中 ${q.active}`
      + ` · 请求 ${gateway.stats.requests}（成功 ${gateway.stats.ok} / 失败 ${gateway.stats.failed}）`
      + ` · 累计 ${gateway.qwen.stats.frames || 0} 帧`);
  }, 30000);

  let stopping = false;
  const shutdown = async (sig) => {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    logger.info('SYS', `收到 ${sig}，正在关闭……`);
    const t = setTimeout(() => process.exit(0), 1500);
    if (typeof t.unref === 'function') t.unref();
    try { await gateway.close(); } catch { /* ignore */ }
    logger.info('SYS', '网关已关闭');
    logger.close();
    process.exit(0);
  };

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { shutdown(sig); });
  }

  process.on('unhandledRejection', (err) => {
    logger.error('ERR', `未处理的 Promise 拒绝：${(err && err.stack) || err}`);
  });
  process.on('uncaughtException', (err) => {
    logger.error('ERR', `未捕获异常：${(err && err.stack) || err}`);
  });
}

if (require.main === module) {
  serve().catch((err) => {
    process.stderr.write(`致命错误: ${(err && err.stack) || err}\n`);
    process.exit(1);
  });
}

module.exports = { serve, printBanner };
