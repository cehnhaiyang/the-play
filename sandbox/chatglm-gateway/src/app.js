'use strict';

/**
 * 网关运行时：创建日志 + 鉴权 + HTTP 服务，返回一个可反复启停的句柄。
 * 供 main.js（直接启动）和 menu.js（菜单启动）共用。
 */

const { Logger } = require('./logger');
const { AuthManager } = require('./auth');
const { Gateway } = require('./server');

function createLogger(config) {
  return new Logger({
    level: config.log.level,
    fileLevel: config.log.fileLevel,
    dir: config.paths.logs,
    filePrefix: 'gateway',
  });
}

function buildBanner(config, logger, auth) {
  const info = auth.accessInfo();
  const hours = info.expiresInMs ? (info.expiresInMs / 3600000).toFixed(1) : '?';
  return [
    '',
    '  ┌──────────────────────────────────────────────────────────────┐',
    '  │   智谱清言本地网关  (chatglm.cn → OpenAI 兼容 API)           │',
    '  └──────────────────────────────────────────────────────────────┘',
    '',
    `  监听地址   : http://${config.server.host}:${config.server.port}`,
    '    · POST  /v1/chat/completions   对话（支持 stream）',
    '    · GET   /v1/models             可用模型',
    '    · GET   /health                健康检查 / 令牌状态',
    '    · POST  /admin/credentials     更新凭证',
    '    · POST  /admin/refresh         手动刷新令牌',
    '',
    `  上游       : ${config.upstream.baseUrl}${config.upstream.chatPath || '/chatglm/agent-api/chat/stream'}`,
    `  默认模型   : ${config.upstream.defaultModel}   reasoning_effort=${config.upstream.defaultReasoningEffort}`,
    `  会话模式   : ${config.upstream.reuseSession === true ? '复用已有会话（指纹命中）' : '每次请求都新建会话（reuseSession=false）'}`,
    `  空闲超时   : ${Math.round((Number(config.upstream.idleTimeoutMs ?? config.upstream.requestTimeoutMs) || 180000) / 1000)}s`
      + '（连续这么久没收到任何数据才判超时；还在出内容就不会超时）',
    `  网关鉴权   : ${config.server.apiKey ? '已启用（Authorization: Bearer <apiKey>）' : '未启用（仅本机可访问时建议保持）'}`,
    '',
    '  凭证',
    `    · access_token : ${info.hasAccess ? `已载入，还剩 ${hours} 小时` : '缺失'}`,
    `    · refresh_token: ${info.hasRefresh ? '已载入' : '缺失'}`,
    `    · user_id      : ${info.userId || '(未知)'}`,
    '',
    `  日志       : 控制台 ${config.log.level} / 写文件 ${config.log.fileLevel}`,
    `    · ${logger.file}`,
    '',
  ].join('\n');
}

/** 启动时如果 access_token 快过期，先刷新一次 */
async function ensureFreshToken(config, auth, logger) {
  try {
    const info = auth.accessInfo();
    if (info.hasRefresh && (!info.hasAccess || info.expiresInMs < config.auth.refreshMarginMs)) {
      await auth.refresh({ reason: '启动检查' });
    }
    return true;
  } catch (err) {
    logger.warn('boot', `启动预刷新失败（运行期会自动重试）：${err.message}`);
    return false;
  }
}

/**
 * 启动网关。返回 { stop() }。
 * 调用方负责 signal 处理，方便「停止后回到菜单」。
 */
async function startGateway({ config, logger, auth }) {
  await ensureFreshToken(config, auth, logger);

  const gateway = new Gateway({ config, logger, auth });
  try {
    await gateway.listen();
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      throw new Error(`端口 ${config.server.port} 已被占用；请改 config.json 的 server.port 或设置环境变量 CHATGLM_PORT`);
    }
    throw err;
  }

  process.stdout.write(`${buildBanner(config, logger, auth)}\n`);
  logger.info('boot', '网关已就绪，等待请求…（Ctrl+C 停止）');

  let stopped = false;
  return {
    gateway,
    get running() { return !stopped; },
    async stop(reason = 'SIGINT') {
      if (stopped) return;
      stopped = true;
      logger.info('boot', `收到 ${reason}，正在关闭网关…`);
      try { await gateway.close(); } catch { /* ignore */ }
      logger.info('boot', '网关已关闭');
    },
  };
}

module.exports = { createLogger, buildBanner, ensureFreshToken, startGateway, Logger, AuthManager };
