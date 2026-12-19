'use strict';

const http = require('node:http');
const { URL } = require('node:url');

const { resolveModel, MODEL_TABLE } = require('./config');
const { UpstreamClient, UpstreamError } = require('./upstream');
const { UpstreamAccumulator } = require('./sse');
const { SessionStore } = require('./session');
const { CreatedLog } = require('./created');
const { mask, oneLine } = require('./logger');
const T = require('./translate');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...CORS,
  });
  res.end(body);
}

function apiError(res, status, message, type = 'invalid_request_error', code = null) {
  sendJson(res, status, { error: { message, type, code } });
}

class Gateway {
  constructor({ config, logger, auth }) {
    this.config = config;
    this.logger = logger;
    this.auth = auth;
    this.upstream = new UpstreamClient({ config, logger, auth });
    this.sessions = new SessionStore({ file: config.paths.sessions, logger, max: config.session.max });
    this.created = new CreatedLog({ file: config.paths.created, logger });
    this.server = http.createServer((req, res) => this.handle(req, res));
    this._seq = 0;
  }

  listen() {
    const { host, port } = this.config.server;
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => resolve({ host, port: this.server.address().port }));
    });
  }

  close() {
    this.sessions.flush();
    return new Promise(resolve => this.server.close(() => resolve()));
  }

  _nextId() {
    this._seq += 1;
    return `r${String(this._seq).padStart(4, '0')}`;
  }

  async handle(req, res) {
    const reqId = this._nextId();
    const started = Date.now();
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const tag = `${reqId}`;

    // 客户端断开连接时的中止信号
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });

    this.logger.info(tag, `▶ ${req.method} ${url.pathname}${url.search}  from ${req.socket.remoteAddress || '-'}`);

    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS);
        res.end();
        return;
      }

      // ── 鉴权（网关自身，可选）──────────────────────────────
      if (this.config.server.apiKey) {
        const auth = req.headers.authorization || '';
        const expect = `Bearer ${this.config.server.apiKey}`;
        if (auth !== expect) {
          this.logger.warn(tag, `网关鉴权失败，Authorization=${mask(auth, 8, 4)}`);
          apiError(res, 401, '网关 API Key 不正确', 'authentication_error', 'invalid_api_key');
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          upstream: this.config.upstream.baseUrl,
          auth: this.auth.accessInfo(),
          sessions: this.sessions.stats(),
          reuseSession: this.config.upstream.reuseSession === true,
          idleTimeoutMs: Number(this.config.upstream.idleTimeoutMs ?? this.config.upstream.requestTimeoutMs) || 180000,
          created: this.created.count(),
          uptimeSec: Math.round(process.uptime()),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/models') {
        sendJson(res, 200, T.makeModelsResponse(MODEL_TABLE));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/admin/credentials') {
        const info = this.auth.accessInfo();
        sendJson(res, 200, {
          deviceId: this.auth.getDeviceId(),
          hasAccessToken: info.hasAccess,
          hasRefreshToken: info.hasRefresh,
          userId: info.userId,
          expiresAt: info.expiresAt ? new Date(info.expiresAt).toISOString() : null,
          expiresInSec: info.expiresInMs ? Math.round(info.expiresInMs / 1000) : null,
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/admin/credentials') {
        const raw = await readBody(req);
        let body;
        try { body = JSON.parse(raw || '{}'); } catch { apiError(res, 400, '请求体不是合法 JSON'); return; }
        const info = this.auth.update(body);
        this.logger.info(tag, `凭证已更新：deviceId=${this.auth.getDeviceId().slice(0, 8)}… uid=${info.userId}`);
        sendJson(res, 200, { ok: true, ...info });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        await this.handleChat(req, res, tag, ac.signal);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/admin/refresh') {
        try {
          await this.auth.refresh({ reason: '手动触发' });
          sendJson(res, 200, { ok: true, ...this.auth.accessInfo() });
        } catch (err) {
          apiError(res, 500, err.message, 'server_error');
        }
        return;
      }

      apiError(res, 404, `未知路径：${req.method} ${url.pathname}`, 'not_found_error', 'not_found');
    } catch (err) {
      this.logger.error(tag, `未捕获异常：${err.stack || err.message}`);
      if (!res.headersSent) apiError(res, 500, err.message, 'server_error');
      else try { res.end(); } catch { /* ignore */ }
    } finally {
      this.logger.debug(tag, `◀ ${req.method} ${url.pathname} 处理完毕，用时 ${Date.now() - started}ms`);
    }
  }

  async handleChat(req, res, tag, signal) {
    const raw = await readBody(req);
    let body;
    try {
      body = JSON.parse(raw || '{}');
    } catch (err) {
      this.logger.warn(tag, `请求体 JSON 解析失败：${err.message}`);
      apiError(res, 400, '请求体不是合法 JSON');
      return;
    }

    const messages = T.normalizeMessages(body.messages);
    if (!messages.length) {
      apiError(res, 400, 'messages 不能为空');
      return;
    }

    const stream = body.stream !== false;
    const resolved = resolveModel(body.model, this.config, body.reasoning_effort);
    // 思考内容默认返回（reasoning_content）；显式 include_reasoning:false 才关掉
    const includeReasoning = body.include_reasoning === false
      ? false
      : (body.include_reasoning === true || this.config.upstream.includeReasoning !== false);

    this.logger.info(tag, `模型解析: 请求="${resolved.requested || '(空)'}" → 上游 ${resolved.upstreamModel}`
      + ` / reasoning_effort=${resolved.reasoningEffort} / stream=${stream}`
      + (resolved.known ? '' : '（未在已知模型表中，按默认模型转发）'));
    this.logger.debug(tag, `收到 ${messages.length} 条消息: `
      + messages.map(m => `${m.role}(${m.content.length}字)`).join(' → '));

    // ── 会话复用 ────────────────────────────────────────────
    // 默认不复用：每次请求都新建上游会话，上下文靠把历史贴进 prompt。
    // config.upstream.reuseSession === true 才回到「指纹命中 → 复用 conversation_id」的老行为。
    const reuse = body.reuse_session === undefined
      ? this.config.upstream.reuseSession === true
      : body.reuse_session === true;

    let matched = null;
    if (reuse) {
      const sticky = body.session_id ? this.sessions.getSticky(String(body.session_id)) : null;
      matched = sticky ? { conversationId: sticky, exact: true, turns: 1, sticky: true } : null;
      if (!matched) matched = this.sessions.resolve(messages);
    }

    let conversationId = matched?.conversationId || '';
    const isNewConversation = !conversationId;      // 本轮是否新建上游会话（用于台账）

    if (!reuse) {
      this.logger.info(tag, '每次请求都新建会话（reuseSession=false）→ conversation_id 留空，历史将注入 prompt');
    } else if (matched) {
      this.logger.info(tag, `会话命中(${matched.sticky ? 'session_id' : (matched.exact ? '精确指纹' : '模糊指纹')})`
        + ` → conversation_id=${conversationId}（该历史已复用 ${matched.turns} 次）`);
    } else {
      this.logger.info(tag, '会话未命中 → 新建 conversation_id，历史将注入 prompt');
    }

    // ── 组装上游请求 ────────────────────────────────────────
    const built = T.buildUpstreamPayload({
      messages,
      conversation: conversationId,
      model: resolved.upstreamModel,
      reasoningEffort: resolved.reasoningEffort,
      assistantId: this.config.upstream.assistantId,
      networkSearch: this.config.upstream.networkSearch,
      injectSystem: this.config.upstream.injectSystem,
      injectHistory: this.config.upstream.injectHistory,
      chatMode: this.config.upstream.chatMode,
    });
    if (built.injected) {
      this.logger.debug(tag, `已把 ${messages.length - 1} 条历史渲染进 prompt（共 ${built.prompt.length} 字）`);
    }
    this.logger.debug(tag, `最终 prompt（${built.prompt.length} 字）：${oneLine(built.prompt, 240)}`);

    const acc = new UpstreamAccumulator();
    const id = T.completionId();
    const t0 = Date.now();
    const created = Math.floor(t0 / 1000);
    const modelOut = resolved.model;
    let sentRole = false;
    let streamOpen = false;

    const writeFrame = (payload) => {
      if (res.writableEnded) return;
      res.write(payload);
    };

    const sendDelta = (delta, finishReason = null) => {
      if (!stream) return;
      const chunk = T.makeChunk({ id, model: modelOut, created, delta, finishReason });
      writeFrame(T.sseLine(chunk));
    };

    const openStream = () => {
      if (streamOpen) return;
      streamOpen = true;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...CORS,
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
    };

    try {
      await this.upstream.chatStream(built.payload, {
        signal,
        log: (level, msg) => {
          const fn = this.logger[level] || this.logger.debug;
          fn.call(this.logger, tag, msg);
        },
        onOpen: () => {
          if (stream) openStream();
        },
        onFrame: ({ index, frame, raw }) => {
          // 全量交互日志：原始帧（trace 级，落盘必留）
          this.logger.trace(tag, `  #${String(index).padStart(3, '0')} ← ${oneLine(raw, 600)}`);

          const deltas = acc.feed(frame);
          const snap = frame.status === 'finish' || (frame.parts || []).some(p => p.status === 'finish');

          // 逐帧摘要（debug 级，控制台也能看到交互过程）
          this.logger.debug(tag, `  #${String(index).padStart(3, '0')} 帧 status=${frame.status}`
            + ` parts=${(frame.parts || []).length}`
            + ` 增量=${deltas.map(d => `${d.kind}+${d.text.length}`).join(',') || '无'}`
            + (snap ? ' [快照]' : ''));

          if (stream) {
            if (!sentRole) {
              sentRole = true;
              sendDelta({ role: 'assistant', content: '' });
            }
            for (const d of deltas) {
              if (d.kind === 'think') {
                if (includeReasoning) sendDelta({ reasoning_content: d.text });
              } else {
                sendDelta({ content: d.text });
              }
            }
          }
        },
      });

      // ── 收尾 ──────────────────────────────────────────────
      conversationId = acc.conversationId || conversationId;
      this.logger.info(tag, `上游完成：${acc.frames} 帧，模型内部代号=${acc.model || '?'}，`
        + `conversation_id=${conversationId || '(无)'}，think=${acc.think.length}字，正文=${acc.text.length}字`
        + (acc.rewrites ? `，快照改写 ${acc.rewrites} 次` : ''));

      if (acc.rewrites) {
        this.logger.warn(tag, `增量累积与最终快照不一致 ${acc.rewrites} 次，已以快照为准`);
      }
      if (acc.lastError && Object.keys(acc.lastError).length) {
        this.logger.warn(tag, `上游 last_error: ${oneLine(JSON.stringify(acc.lastError), 240)}`);
      }

      // 登记「下一轮会发来的历史」→ conversation_id（只在启用复用时才有意义）
      if (conversationId) {
        if (reuse) {
          this.sessions.remember(messages, acc.text, conversationId);
          if (body.session_id) this.sessions.setSticky(String(body.session_id), conversationId);
          this.logger.debug(tag, `已登记会话映射（下一轮相同历史将复用 ${conversationId}）`);
        }

        // 通过本网关新建的会话记进台账，供菜单「删除网关创建的所有会话」使用
        if (isNewConversation) {
          this.created.add({ conversationId, label: built.latestUser, model: resolved.model });
          this.logger.debug(tag, `新会话已记入台账：${conversationId}`);
        }
      }

      if (stream) {
        if (!sentRole) {
          sentRole = true;
          sendDelta({ role: 'assistant', content: '' });
        }
        sendDelta({}, 'stop');
        writeFrame('data: [DONE]\n\n');
        res.end();
        this.logger.info(tag, `✔ 流式响应已结束，总用时 ${Date.now() - t0}ms`);
      } else {
        const completion = T.makeCompletion({
          id, model: modelOut, created,
          content: acc.text,
          reasoning: includeReasoning ? acc.think : '',
          finishReason: 'stop',
        });
        sendJson(res, 200, completion);
        this.logger.info(tag, `✔ 非流式响应已返回，总用时 ${Date.now() - t0}ms`);
      }
    } catch (err) {
      const aborted = err?.name === 'AbortError' || signal?.aborted;
      if (aborted) {
        this.logger.warn(tag, '客户端已断开，已中止上游请求');
        if (!res.writableEnded) try { res.end(); } catch { /* ignore */ }
        return;
      }

      const isUpstream = err instanceof UpstreamError;
      this.logger.error(tag, `请求失败：${err.message}`);

      if (stream && streamOpen) {
        try {
          writeFrame(T.sseLine({
            id, object: 'chat.completion.chunk', created, model: modelOut,
            choices: [{ index: 0, delta: {}, finish_reason: 'error' }],
            error: {
              message: err.message,
              type: isUpstream ? 'upstream_error' : 'server_error',
              code: err.code ?? null,
            },
          }));
          writeFrame('data: [DONE]\n\n');
          res.end();
        } catch { /* ignore */ }
        return;
      }

      if (!res.headersSent) {
        apiError(res, isUpstream ? 502 : 500, err.message,
          isUpstream ? 'upstream_error' : 'server_error', err.code ?? null);
      } else {
        try { res.end(); } catch { /* ignore */ }
      }
    }
  }
}

module.exports = { Gateway, readBody, sendJson, apiError, CORS };
