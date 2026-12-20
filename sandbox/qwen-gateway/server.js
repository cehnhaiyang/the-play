'use strict';
/**
 * Qwen 网关 —— 把 chat.qwen.ai 包装成 OpenAI 兼容接口
 *
 * 链路：
 *   OpenAI 客户端 → 本网关(127.0.0.1) → 任务队列 → 浏览器页面脚本 fetch 上游
 *                 ← 帧回传 ← SSE 帧
 *
 * 为什么必须由浏览器发请求：
 *   阿里云 WAF 的 bx-ua / bx-umidtoken / isg 等指纹由页面 SDK 在内存中生成，
 *   Node 端无法复现，纯服务端请求会被 JS 挑战页拦下。
 *
 * 对外接口：
 *   GET  /v1/models
 *   POST /v1/chat/completions   （支持 stream）
 *   GET  /health
 *   内部：GET /page/client.js、GET /page/poll、POST /page/chunk
 *
 * 状态探测的职责边界：扩展探测网关（能不能连上 /health）与页面脚本（有没有注入），
 * 网关不反向判断扩展在不在线 —— 它只记录「有人来取过任务」这个事实。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

/* ────────────────────────────── 配置 ────────────────────────────── */

const CONFIG_FILE = path.join(__dirname, 'config.json');
const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || cfg.port || 8790);
const UP = cfg.upstream;
const PAGE = cfg.page;

/** 上游多久没吐新数据就判定超时（可用 QWEN_IDLE_TIMEOUT 环境变量覆盖） */
const IDLE_TIMEOUT_MS = Number(process.env.QWEN_IDLE_TIMEOUT || UP.idleTimeoutMs || 180000);

/* ────────────────────────────── 日志 ────────────────────────────── */

const USE_COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (USE_COLOR ? `\x1b[${code}m${s}\x1b[0m` : s);

const TAG_STYLE = {
  SYS: paint('36'),   // 青：启动、心跳
  PAGE: paint('35'),  // 紫：页面脚本连接状态
  REQ: paint('97'),   // 白：客户端请求
  JOB: paint('36'),   // 青：任务流转
  OK: paint('32'),    // 绿：成功
  WRN: paint('33'),   // 黄：提醒
  ERR: paint('31'),   // 红：错误
};

function timestamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function log(tag, msg) {
  const style = TAG_STYLE[tag] || ((s) => s);
  console.log(`${paint('2')(timestamp())} ${style(`[${tag.padStart(3)}]`)} ${msg}`);
}

/* ────────────────────────────── 运行状态 ────────────────────────────── */

const stats = { requests: 0, ok: 0, failed: 0, frames: 0 };

let jobSeq = 0;
const queue = [];        // 等待页面领取的任务
const jobs = new Map();  // id → 任务

let pageLastSeen = 0;    // 页面最后一次轮询时间，仅用于给 [PAGE] 日志去抖
let pageWaiter = null;   // 长轮询挂起的唤醒函数

/** 两次轮询间隔超过这个值就当成一次新连接，重新打一条 [PAGE] 日志 */
const PAGE_RECONNECT_GAP_MS = 60000;

function createJob(payload) {
  const job = {
    id: `job_${++jobSeq}_${Math.random().toString(36).slice(2, 8)}`,
    payload,
    createdAt: Date.now(),
    frames: [],       // 页面回传的原始 SSE 帧
    finished: false,
    error: null,
    wake: null,       // 有新帧时唤醒等待者
  };
  jobs.set(job.id, job);
  queue.push(job);
  wakePage();
  return job;
}

function wakePage() {
  const fn = pageWaiter;
  if (fn) { pageWaiter = null; fn(); }
}

function wakeJob(job) {
  const fn = job.wake;
  if (fn) { job.wake = null; fn(); }
}

/** 页面每次轮询都会调用，只记录事实，不做在线判定 */
function touchPage() {
  const now = Date.now();
  if (now - pageLastSeen > PAGE_RECONNECT_GAP_MS) log('PAGE', '页面脚本已连上，可以开始接收任务');
  pageLastSeen = now;
}

/* ────────────────────────── HTTP 小工具 ────────────────────────── */

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 8e6) { req.destroy(); reject(new Error('请求体超过 8MB')); }
    });
    req.on('end', () => resolve(buf));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** OpenAI 风格的错误体 */
function oaiError(message, type = 'upstream_error', code) {
  return { error: { message, type, ...(code ? { code } : {}) } };
}

/* ──────────────── OpenAI messages → Qwen 单条消息 ──────────────── */

/**
 * 上游只接受单条 message（多条会返回 "Invalid input too many messages."），
 * 所以这里把多轮上下文折叠成一段文本。
 *
 * content 可能是字符串，也可能是 OpenAI 多模态的分段数组
 * （[{"type":"text","text":"..."}]）。直接 String(content) 会把数组元素
 * 逐个转成 "[object Object]"，所以必须显式提取 text 字段。
 */
function buildPrompt(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return '';

  const text = (m) => {
    const content = m?.content;
    if (Array.isArray(content)) {
      return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
    }
    return String(content ?? '');
  };

  if (messages.length === 1) return text(messages[0]);

  const system = messages.filter((m) => m.role === 'system').map(text).join('\n').trim();
  const rest = messages.filter((m) => m.role !== 'system');
  const history = rest.slice(0, -1);
  const current = rest[rest.length - 1];

  const parts = [];
  if (system) parts.push(`【系统指令】\n${system}`);
  if (history.length) {
    parts.push('【历史对话记录】\n' + history
      .map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${text(m)}`)
      .join('\n'));
  }
  parts.push(`【当前问题】\n${text(current || {})}`);
  return parts.join('\n\n');
}

/* ─────────────────────── 上游 SSE 帧解析 ─────────────────────── */

/**
 * Qwen 帧形如：data: {"choices":[{"delta":{...}}],"usage":{...}}
 *
 *   phase=thinking_summary 时，extra.summary_thought.content 是「全文快照」会重复，
 *                          必须取最长者再 diff 出增量；
 *   phase=answer           时，delta.content 是真正的增量，直接拼接。
 *
 * 注意：额度用尽/报错也是 phase=answer + status=finished，但 content 非空；
 *      正常结束帧的 content 一定是空的。必须单独识别，否则错误会被静默丢掉。
 */
function parseFrame(raw) {
  const line = String(raw).replace(/^data:\s*/, '').trim();
  if (!line || line === '[DONE]') return null;

  let json;
  try { json = JSON.parse(line); } catch { return null; }

  if (json['response.created']) {
    return { kind: 'created', chatId: json['response.created'].chat_id };
  }
  if (json.success === false) {
    return { kind: 'error', message: json.data?.details || json.data?.code || '上游返回失败' };
  }

  const choice = json.choices && json.choices[0];
  if (!choice) return null;
  const delta = choice.delta || {};

  if (delta.status === 'finished' && delta.content) {
    return {
      kind: 'error',
      message: withRecoveryTime(String(delta.content), delta.extra?.recovery_time),
      quota: Boolean(delta.extra?.update_member),
    };
  }

  return {
    kind: 'delta',
    phase: delta.phase,
    status: delta.status,
    content: delta.content || '',
    thinking: delta.extra?.summary_thought?.content,
    usage: json.usage || null,
  };
}

/** 上游把恢复时间留成 {time} 占位符，这里补成可读时间 */
function withRecoveryTime(message, recoveryTime) {
  if (!message.includes('{time}')) return message;
  const t = recoveryTime ? new Date(recoveryTime) : new Date(Date.now() + 86400000);
  const p = (n) => String(n).padStart(2, '0');
  return message.replace('{time}', `${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`);
}

function thinkingText(frame) {
  const raw = frame.thinking;
  if (!raw) return '';
  return Array.isArray(raw) ? raw.join('') : String(raw);
}

/* ───────────────────── 逐帧消费任务结果 ───────────────────── */

/**
 * 边读边解析，内容通过 onDelta 实时输出。
 * @returns {{answer:string, thinking:string, usage:object|null, error:string|null}}
 */
async function consume(job, onDelta) {
  const result = { answer: '', thinking: '', usage: null, error: null };
  let cursor = 0;
  let lastDataAt = Date.now();

  for (;;) {
    if (Date.now() - lastDataAt > IDLE_TIMEOUT_MS) {
      result.error = `上游 ${Math.round(IDLE_TIMEOUT_MS / 1000)} 秒未返回任何数据（已收到 ${job.frames.length} 帧）`;
      break;
    }

    let progressed = false;
    while (cursor < job.frames.length) {
      progressed = true;
      const frame = parseFrame(job.frames[cursor++]);
      if (!frame) continue;
      if (frame.kind === 'error') { result.error = frame.message; break; }
      if (frame.kind !== 'delta') continue;
      if (frame.usage) result.usage = frame.usage;

      if (frame.phase === 'answer' && frame.status !== 'finished' && frame.content) {
        result.answer += frame.content;
        onDelta('answer', frame.content);
      } else if (frame.phase === 'thinking_summary' && frame.status !== 'finished') {
        const full = thinkingText(frame);
        if (full.length > result.thinking.length) {
          const increment = full.slice(result.thinking.length); // 快照转增量
          result.thinking = full;
          if (increment) onDelta('thinking', increment);
        }
      }
    }

    if (progressed) lastDataAt = Date.now();  // 有新数据就重置计时
    if (result.error) break;
    if (job.error) { result.error = job.error; break; }
    if (job.finished && cursor >= job.frames.length) break;
    if (!progressed) await new Promise((r) => { job.wake = r; setTimeout(r, 1000); });
  }

  return result;
}

/** 把上游错误翻成人能看懂的提示 */
function explainError(message, costMs) {
  if (/已达上限|quota|insufficient|credits/i.test(message)) {
    log('ERR', `上游拒绝：模型额度已用尽（${costMs}ms）`);
    log('WRN', '处理办法：换模型（如 qwen3.7-plus / qwen3.8-omni-flash），或等额度恢复 / 升级会员');
  } else if (/Token has expired|unauthorized|401/i.test(message)) {
    log('ERR', `上游拒绝：登录凭证已过期（${costMs}ms）`);
    log('WRN', '处理办法：到 chat.qwen.ai 按 F5 刷新页面，扩展会自动重新注入');
  } else {
    log('ERR', `上游报错（${costMs}ms）：${message}`);
  }
  log('ERR', `上游原话：${message}`);
}

/* ───────────────────────────── 路由 ───────────────────────────── */

const ROUTES = {
  '/health': handleHealth,
  '/page/client.js': handlePageScript,
  '/page/poll': handlePoll,
  '/page/chunk': handleChunk,
  '/v1/models': handleModels,
  '/v1/chat/completions': handleChat,
};

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const { pathname } = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const route = ROUTES[pathname];
  if (!route) {
    return sendJson(res, 404, oaiError(`未知路径 ${req.method} ${pathname}`, 'not_found_error', 'not_found'));
  }

  try {
    await route(req, res);
  } catch (err) {
    log('ERR', `${req.method} ${pathname} 处理异常：${(err && err.stack) || err}`);
    if (!res.headersSent) sendJson(res, 500, oaiError(String((err && err.message) || err), 'server_error'));
    else try { res.end(); } catch { /* 连接已断，忽略 */ }
  }
});

/* ───────────────────────── 各路由实现 ───────────────────────── */

function handleHealth(req, res) {
  sendJson(res, 200, {
    status: 'ok',
    mode: 'relay',
    upstream: 'https://chat.qwen.ai',
    queue: { waiting: queue.length, active: jobs.size },
    stats: { ...stats },
    model: UP.model,
  });
}

/** 扩展会自动注入同一份脚本；这里保留同源转发，便于扩展没装好时手动兜底 */
function handlePageScript(req, res) {
  const file = path.join(__dirname, 'extension', 'content.js');
  if (!fs.existsSync(file)) return sendJson(res, 404, oaiError('缺少 extension/content.js', 'server_error'));
  res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
  res.end(fs.readFileSync(file, 'utf8'));
}

/** 页面长轮询领取任务 */
async function handlePoll(req, res) {
  touchPage();

  let job = takeJob();
  if (!job) {
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      pageWaiter = finish;
      setTimeout(finish, PAGE.pollTimeoutMs);
    });
    job = takeJob();
  }

  if (!job) { res.writeHead(204); return res.end(); }
  return assignJob(res, job);
}

/** 从队列取一个任务，顺手清掉过期的 */
function takeJob() {
  const now = Date.now();
  for (let i = queue.length - 1; i >= 0; i--) {
    const job = queue[i];
    if (now - job.createdAt > PAGE.requestTtlMs) {
      queue.splice(i, 1);
      job.error = '页面脚本未及时领取，任务已过期';
      job.finished = true;
      wakeJob(job);
      log('WRN', `任务 ${job.id} 过期未领取，已丢弃`);
    }
  }
  return queue.shift() || null;
}

function assignJob(res, job) {
  log('JOB', `页面领取 ${job.id} · 模型 ${job.payload.model}${job.payload.thinking ? ' · 思考模式' : ''} · 提示词 ${job.payload.prompt.length} 字`);
  sendJson(res, 200, { id: job.id, payload: job.payload });
}

/** 页面回传上游帧（流式，可多次调用） */
async function handleChunk(req, res) {
  touchPage();

  let body;
  try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return sendJson(res, 400, { error: 'JSON 解析失败' }); }

  const job = jobs.get(body.id);
  if (!job) return sendJson(res, 404, { error: '任务不存在或已结束' });

  if (Array.isArray(body.frames) && body.frames.length) {
    for (const raw of body.frames) job.frames.push(String(raw));
    stats.frames += body.frames.length;
  }
  if (body.error) {
    job.error = String(body.error);
    job.finished = true;
  }
  if (body.done) {
    job.finished = true;
    log('JOB', `${job.id} 回传结束，共 ${job.frames.length} 帧`);
  }

  wakeJob(job);
  sendJson(res, 200, { ok: true, received: job.frames.length });
}

function handleModels(req, res) {
  sendJson(res, 200, {
    object: 'list',
    data: cfg.models.map((id) => ({
      id, object: 'model', created: 0, owned_by: 'qwen', root: id, parent: null, permission: [],
    })),
  });
}

/** 主接口：OpenAI 兼容的 chat/completions */
async function handleChat(req, res) {
  let body;
  try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return sendJson(res, 400, oaiError('请求体不是合法 JSON', 'invalid_request_error')); }

  if (cfg.gatewayToken) {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (token !== cfg.gatewayToken) {
      log('WRN', '请求被拒绝：api key 不匹配');
      return sendJson(res, 401, oaiError('invalid api key', 'invalid_request_error', 'invalid_api_key'));
    }
  }

  const prompt = buildPrompt(body.messages);
  if (!prompt.trim()) return sendJson(res, 400, oaiError('messages 为空', 'invalid_request_error'));

  const model = body.model || UP.model;
  const stream = body.stream === true;
  const thinking = pickThinking(body);

  stats.requests++;
  log('REQ', `模型 ${model} · ${stream ? '流式' : '非流式'}${thinking ? ' · 思考模式' : ''} · ${body.messages.length} 条消息 → ${prompt.length} 字`);

  const job = createJob({ prompt, model, thinking });
  const startedAt = Date.now();
  const id = `chatcmpl-${job.id}`;
  const created = Math.floor(startedAt / 1000);

  try {
    if (!stream) return await replyOnce(res, job, { id, created, model, startedAt });
    return await replyStream(res, job, { id, created, model, startedAt });
  } finally {
    jobs.delete(job.id);
  }
}

/** 思考模式：显式参数 > reasoning_effort > 配置默认 */
function pickThinking(body) {
  if (typeof body.thinking === 'boolean') return body.thinking;
  if (typeof body.enable_thinking === 'boolean') return body.enable_thinking;
  if (typeof body.reasoning_effort === 'string') return body.reasoning_effort !== 'none';
  return Boolean(UP.thinkingEnabled);
}

function toOpenAiUsage(usage) {
  if (!usage) return undefined;
  return {
    prompt_tokens: usage.input_tokens ?? 0,
    completion_tokens: usage.output_tokens ?? 0,
    total_tokens: usage.total_tokens ?? 0,
  };
}

function summaryOf(job, result, cost) {
  return `${job.id} 完成（${cost}ms）· 回答 ${result.answer.length} 字`
    + `${result.thinking ? ` · 思考 ${result.thinking.length} 字` : ''}`
    + ` · tokens ${result.usage?.total_tokens ?? 0}`;
}

/** 非流式 */
async function replyOnce(res, job, { id, created, model, startedAt }) {
  const result = await consume(job, () => {});
  const cost = Date.now() - startedAt;

  if (result.error && !result.answer) {
    stats.failed++;
    explainError(result.error, cost);
    return sendJson(res, 502, oaiError(result.error));
  }

  stats.ok++;
  log('OK', summaryOf(job, result, cost));

  const message = { role: 'assistant', content: result.answer };
  if (result.thinking) message.reasoning_content = result.thinking;

  sendJson(res, 200, {
    id, object: 'chat.completion', created, model,
    choices: [{ index: 0, message, finish_reason: 'stop' }],
    usage: toOpenAiUsage(result.usage) || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
}

/** 流式 */
async function replyStream(res, job, { id, created, model, startedAt }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const write = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
  const chunk = (delta, finishReason = null, extra = {}) => ({
    id, object: 'chat.completion.chunk', created, model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...extra,
  });

  write(chunk({ role: 'assistant', content: '' }));

  const result = await consume(job, (type, text) => {
    write(chunk(type === 'answer' ? { content: text } : { reasoning_content: text }));
  });
  const cost = Date.now() - startedAt;

  if (result.error) {
    if (!result.answer && !result.thinking) write({ error: oaiError(result.error) });
    else write(chunk({ content: `\n\n[上游中断] ${result.error}` }));
  }

  write(chunk({}, 'stop', { usage: toOpenAiUsage(result.usage) }));
  res.write('data: [DONE]\n\n');
  res.end();

  if (result.error) {
    stats.failed++;
    explainError(result.error, cost);
  } else {
    stats.ok++;
    log('OK', summaryOf(job, result, cost));
  }
}

/* ───────────────────────────── 启动 ───────────────────────────── */

function printBanner() {
  const bar = '='.repeat(64);
  // 中文按两格宽对齐
  const width = (s) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  const item = (label, value) => `   ${label}${' '.repeat(Math.max(1, 12 - width(label)))}${value}`;
  console.log('');
  console.log(paint('36')(bar));
  console.log(paint('36')('   Qwen Gateway  ·  OpenAI 兼容接口'));
  console.log(paint('36')(bar));
  log('SYS', item('监听地址', `http://${HOST}:${PORT}`));
  log('SYS', item('默认模型', UP.model));
  log('SYS', item('健康检查', `http://${HOST}:${PORT}/health`));
  log('SYS', item('页面脚本', '由浏览器扩展注入 chat.qwen.ai 页面'));
  console.log('');
  log('SYS', '首次使用需在 chrome://extensions 加载一次 extension 文件夹：');
  log('SYS', '开启「开发者模式」→「加载已解压的扩展程序」→ 选 extension');
  log('SYS', '网关与脚本的状态看工具栏的 Qwen Gateway 图标');
  console.log('');
  log('SYS', '网关已就绪（Ctrl+C 停止）');
  console.log('');
}

server.listen(PORT, HOST, printBanner);

/* 每 30 秒报一次状态，保证控制台不静默 */
setInterval(() => {
  log('SYS', `心跳 · 排队 ${queue.length} · 进行中 ${jobs.size} · 请求 ${stats.requests}（成功 ${stats.ok} / 失败 ${stats.failed}）· 累计 ${stats.frames} 帧`);
}, 30000);

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    log('ERR', `端口 ${PORT} 已被占用，请关掉旧网关进程或修改 config.json 的 port`);
  } else {
    log('ERR', `服务异常：${(err && err.stack) || err}`);
  }
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log('');
    log('SYS', `收到 ${signal}，正在关闭……`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500);
  });
}
