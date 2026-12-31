'use strict';

/**
 * 配置：一份 config.json 管两个上游
 *
 *   server    监听地址、主端口、兼容端口、可选 apiKey
 *   routing   模型名没命中任何一方时的默认上游
 *   log       控制台 / 文件日志级别
 *   data      凭证、会话映射、会话台账的目录
 *   qwen      chat.qwen.ai（页内转发）
 *   chatglm   chatglm.cn（Node 直连）
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const DEFAULTS = {
  server: {
    host: '127.0.0.1',
    port: 8790,
    /** 顺带监听的旧端口（原 chatglm 网关的 8787），绑不上不影响主端口 */
    extraPorts: [8787],
    /** 非空时，/v1/chat/completions 与 /admin/* 需要 Authorization: Bearer <apiKey> */
    apiKey: '',
  },
  routing: {
    /** 模型名既不是 qwen* 也不是 glm* 时交给谁 */
    defaultProvider: 'qwen',
  },
  log: {
    /** 控制台（.bat 窗口）：trace|debug|info|warn|error */
    level: 'debug',
    /** 文件：默认 trace，逐帧原文都落盘 */
    fileLevel: 'trace',
    dir: 'logs',
  },
  data: {
    dir: 'data',
  },
  qwen: {
    models: [
      'qwen3.8-max',
      'qwen3.7-max',
      'qwen3.7-plus',
      'qwen3.8-omni-flash',
      'qwen3.5-omni-plus',
      'qwen4-max',
    ],
    upstream: {
      baseUrl: 'https://chat.qwen.ai',
      model: 'qwen3.8-max',
      /** 以下协议常量由 extension/content.js 固定发出，写在这里是给读配置的人看的 */
      chatMode: 'normal',
      chatType: 't2t',
      subChatType: 't2t',
      version: '2.1',
      apiVersion: '0.3.67',
      idleTimeoutMs: 180000,
      /** 请求没写 thinking / reasoning_effort 时的默认思考模式 */
      thinkingEnabled: false,
    },
    page: {
      pollTimeoutMs: 25000,
      requestTtlMs: 120000,
    },
  },
  chatglm: {
    /** 上游实测可用的模型（来自 /chatglm/agent-api/operation/detail?tag=available_models_v2） */
    models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'],
    upstream: {
      baseUrl: 'https://chatglm.cn',
      assistantId: '65940acff94777010aa6b796',
      chatMode: 'main_chat',
      chatPath: '/chatglm/agent-api/chat/stream',
      defaultModel: 'glm-5.4',
      defaultReasoningEffort: 'high',
      platform: 'pc',
      appVersion: '0.0.1',
      networkSearch: false,
      injectSystem: true,
      injectHistory: true,
      reuseSession: false,
      includeReasoning: true,
      requestTimeoutMs: 180000,
    },
    auth: { refreshMarginMs: 300000 },
    session: { max: 2000 },
  },
};

function deepMerge(base, extra) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)
      && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function loadConfig({ configPath } = {}) {
  const file = configPath || process.env.GATEWAY_CONFIG || path.join(ROOT, 'config.json');
  let user = {};
  if (fs.existsSync(file)) {
    try {
      user = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      process.stderr.write(`[warn] 读取 ${file} 失败，改用默认配置：${err.message}\n`);
    }
  }

  const cfg = deepMerge(DEFAULTS, user);

  // 环境变量覆盖
  if (process.env.GATEWAY_PORT) cfg.server.port = Number(process.env.GATEWAY_PORT) || cfg.server.port;
  else if (process.env.PORT) cfg.server.port = Number(process.env.PORT) || cfg.server.port;
  if (process.env.GATEWAY_HOST) cfg.server.host = process.env.GATEWAY_HOST;
  if (process.env.GATEWAY_API_KEY !== undefined) cfg.server.apiKey = process.env.GATEWAY_API_KEY;
  if (process.env.GATEWAY_LOG_LEVEL) cfg.log.level = process.env.GATEWAY_LOG_LEVEL;
  if (process.env.GATEWAY_EXTRA_PORTS !== undefined) {
    // 传空字符串就是不监听兼容端口
    cfg.server.extraPorts = String(process.env.GATEWAY_EXTRA_PORTS)
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  }

  const dataDir = path.resolve(ROOT, cfg.data.dir || 'data');
  cfg.paths = {
    root: ROOT,
    configFile: file,
    data: dataDir,
    credentials: path.join(dataDir, 'credentials.json'),
    sessions: path.join(dataDir, 'sessions.json'),
    created: path.join(dataDir, 'created-conversations.json'),
    logs: path.resolve(ROOT, cfg.log.dir || 'logs'),
    extension: path.join(ROOT, 'extension'),
  };

  return cfg;
}

module.exports = { ROOT, DEFAULTS, deepMerge, loadConfig };
