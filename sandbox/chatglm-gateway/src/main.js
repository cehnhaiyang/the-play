'use strict';

/**
 * 入口
 *
 *   node src/main.js           → 显示控制台菜单（默认）
 *   node src/main.js --serve   → 跳过菜单，直接起网关（e2e 测试用）
 */

const { loadConfig } = require('./config');
const { AuthManager } = require('./auth');
const { createLogger, startGateway } = require('./app');

const CHAT_PATH = '/chatglm/backend-api/assistant/stream';

async function serveDirect() {
  const config = loadConfig();
  const logger = createLogger(config);
  logger.info('boot', `配置来源: ${config.paths.configFile}（--serve 直接启动）`);

  const auth = new AuthManager({ config, logger });
  let instance;
  try {
    instance = await startGateway({ config, logger, auth });
  } catch (err) {
    logger.error('boot', `启动失败：${err.message}`);
    process.exitCode = 1;
    logger.close();
    return;
  }

  const shutdown = async (sig) => {
    await instance.stop(sig);
    logger.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (err) => {
    logger.error('boot', `未处理的 Promise 拒绝：${err?.stack || err}`);
  });
  process.on('uncaughtException', (err) => {
    logger.error('boot', `未捕获异常：${err?.stack || err}`);
  });
}

async function main() {
  if (process.argv.includes('--serve')) {
    await serveDirect();
    return;
  }
  const { runMenu } = require('./menu');
  await runMenu();
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`致命错误: ${err?.stack || err}\n`);
    process.exit(1);
  });
}

module.exports = { main, CHAT_PATH };
