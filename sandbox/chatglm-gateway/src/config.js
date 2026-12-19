'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** 项目根目录（src 的上一层） */
const ROOT = path.resolve(__dirname, '..');

/** 上游实测可用的模型（来自 /chatglm/agent-api/operation/detail?tag=available_models_v2） */
const MODEL_TABLE = [
  { id: 'glm-5.4', label: 'GLM-5.4', upstream: 'glm-5.4' },
  { id: 'glm-5.3', label: 'GLM-5.3', upstream: 'glm-5.3' },
  { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash', upstream: 'glm-5.3-flash' },
];

/**
 * 模型名后缀 → reasoning_effort
 * 前端真实逻辑（bundle 里）：
 *   chat 模式下 fast/thinking/deep_thinking；
 *   main_chat 模式下 low/high/max —— 我们统一走 main_chat + low/high/max（已实测）
 */
const EFFORT_SUFFIX = {
  fast: 'low',
  think: 'high',
  thinking: 'high',
  deep: 'max',
  max: 'max',
};

/** OpenAI 风格的 reasoning_effort → 上游取值 */
const EFFORT_REQUEST = {
  minimal: 'low',
  low: 'low',
  medium: 'high',
  high: 'high',
  max: 'max',
};

const DEFAULTS = {
  server: {
    host: '127.0.0.1',
    port: 8787,
    /** 非空时，客户端必须带 Authorization: Bearer <apiKey> 才能调用网关 */
    apiKey: '',
  },
  upstream: {
    baseUrl: 'https://chatglm.cn',
    assistantId: '65940acff94777010aa6b796',
    chatMode: 'main_chat',
    /**
     * 对话端点。
     *
     * ⚠️ 必须是 /chatglm/agent-api/chat/stream，不能用 /chatglm/backend-api/assistant/stream：
     *   · 网页端「普通对话」走的就是 chat/stream（generalStreamMode==='chat' → chat_mode main_chat）；
     *   · assistant/stream 是网页端 deep_thinking 专用的那条线，历史消息写在别的库里，
     *     用 page_messages_v2 / detail.latest_message 都读不到 →
     *     结果就是「会话在列表里能看到标题，点进去没有内容」。
     */
    chatPath: '/chatglm/agent-api/chat/stream',
    defaultModel: 'glm-5.4',
    defaultReasoningEffort: 'high',
    platform: 'pc',
    appVersion: '0.0.1',
    /** 联网搜索（is_networking）。默认关。 */
    networkSearch: false,
    /** 上游忽略 system 角色，网关把它拼到 prompt 前面 */
    injectSystem: true,
    /** 没命中会话时，把历史以文本形式注入 prompt（已验证有效） */
    injectHistory: true,
    /**
     * 是否复用已有上游会话。
     *
     * false（默认）= 每次请求都新建会话：payload 里 conversation_id 恒为空字符串，
     *   上下文完全靠「把历史渲染成上下文记录贴进 prompt」（injectHistory）。
     *   好处：网页端每次都是一条干净的新会话，不会出现「续在旧会话里」。
     * true = 老行为：拿历史指纹去 data/sessions.json 里找 conversation_id 复用。
     *
     * 单次请求可以用 body.reuse_session: true/false 覆盖。
     */
    reuseSession: false,
    /** 默认是否输出 reasoning_content（思考内容）。默认开：上游的 think 默认就会返回给客户端。 */
    includeReasoning: true,
    /**
     * ⚠️ 空闲超时（不是总时长上限）：
     *   只有在「连续这么久一个字节都没从上游收到」时才判超时并中止；
     *   只要上游还在出内容（think / text 增量），计时就不断重置 →
     *   模型思考几分钟也不会被误判超时。
     *   等响应头的阶段也受这个时间约束（建连卡死会报超时）。
     */
    requestTimeoutMs: 180000,
  },
  log: {
    /** 控制台级别：trace|debug|info|warn|error */
    level: 'debug',
    /** 文件级别：默认 trace，把所有交互原样落盘 */
    fileLevel: 'trace',
    dir: 'logs',
  },
  auth: {
    /** 距过期多久就提前刷新 */
    refreshMarginMs: 5 * 60 * 1000,
  },
  session: {
    max: 2000,
  },
};

function deepMerge(base, extra) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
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
  if (process.env.CHATGLM_PORT) cfg.server.port = Number(process.env.CHATGLM_PORT) || cfg.server.port;
  if (process.env.CHATGLM_HOST) cfg.server.host = process.env.CHATGLM_HOST;
  if (process.env.CHATGLM_API_KEY !== undefined) cfg.server.apiKey = process.env.CHATGLM_API_KEY;
  if (process.env.CHATGLM_UPSTREAM_BASE) cfg.upstream.baseUrl = process.env.CHATGLM_UPSTREAM_BASE;
  if (process.env.CHATGLM_LOG_LEVEL) cfg.log.level = process.env.CHATGLM_LOG_LEVEL;

  cfg.paths = {
    root: ROOT,
    configFile: file,
    credentials: path.join(ROOT, user.credentialsFile || 'data/credentials.json'),
    sessions: path.join(ROOT, user.sessionFile || 'data/sessions.json'),
    created: path.join(ROOT, user.createdFile || 'data/created-conversations.json'),
    logs: path.resolve(ROOT, cfg.log.dir),
  };

  return cfg;
}

/**
 * 把补丁合并写回 config.json（保留文件里其它字段）。
 * 菜单里的「设置日志等级」用它落盘，所以下次启动仍然生效。
 */
function updateConfigFile(patch, { configPath } = {}) {
  const file = configPath || process.env.GATEWAY_CONFIG || path.join(ROOT, 'config.json');
  let current = {};
  if (fs.existsSync(file)) {
    try { current = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { current = {}; }
  }
  const next = deepMerge(current, patch);
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

/**
 * 把客户端传来的模型名解析成「上游模型 + reasoning_effort」。
 * 支持： glm-5.4 / glm-5.4-fast / glm-5.4-deep / glm-5.3 / glm-5.3-flash / 任意别名
 */
function resolveModel(rawId, cfg, requestEffort) {
  const raw = String(rawId || '').trim().toLowerCase();
  let known = null;
  for (const item of [...MODEL_TABLE].sort((a, b) => b.id.length - a.id.length)) {
    if (raw === item.id || raw.startsWith(`${item.id}-`) || raw.startsWith(`${item.id}:`)) {
      known = item;
      break;
    }
  }

  let effort = null;
  if (known) {
    const rest = raw.slice(known.id.length).replace(/^[-:]/, '');
    if (rest && EFFORT_SUFFIX[rest]) effort = EFFORT_SUFFIX[rest];
  }

  const fromRequest = requestEffort ? EFFORT_REQUEST[String(requestEffort).toLowerCase()] : null;

  const model = known ? known.id : cfg.upstream.defaultModel;
  const upstreamModel = known ? known.upstream : cfg.upstream.defaultModel;
  const reasoningEffort = fromRequest || effort || cfg.upstream.defaultReasoningEffort;

  return {
    requested: rawId || null,
    model,
    upstreamModel,
    reasoningEffort,
    known: !!known,
  };
}

module.exports = {
  ROOT,
  MODEL_TABLE,
  EFFORT_SUFFIX,
  EFFORT_REQUEST,
  DEFAULTS,
  loadConfig,
  updateConfigFile,
  resolveModel,
};
