'use strict';

/**
 * 统一网关：一个端口同时服务两条上游
 *
 *   qwen     chat.qwen.ai   页内转发（浏览器标签页里的页面脚本发请求）
 *   chatglm  chatglm.cn     Node 直连（签名头纯算法，不用浏览器）
 *
 * 模型名决定走哪条：
 *   qwen*  → qwen
 *   glm-*  → chatglm
 *   其它   → config.routing.defaultProvider
 */

const http = require('node:http');
const { URL } = require('node:url');

const { setCors, readBody, sendJson, oaiError, apiError } = require('./http');
const { QwenProvider } = require('./providers/qwen');
const { buildPrompt } = require('./providers/qwen/relay');
const { ChatglmProvider } = require('./providers/chatglm');

const HOST = '127.0.0.1';

class Gateway {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;

    this.qwen = new QwenProvider({ config, logger });
    this.chatglm = new ChatglmProvider({ config, logger });
    this.providers = { qwen: this.qwen, chatglm: this.chatglm };

    this.stats = { requests: 0, ok: 0, failed: 0 };
    this._seq = 0;

    this.servers = [];
    this.server = http.createServer((req, res) => this.handle(req, res));
  }

  /* ─────────────────── 端口 ─────────────────── */

  listen() {
    const { port } = this.config.server;
    const extra = Array.isArray(this.config.server.extraPorts)
      ? this.config.server.extraPorts.filter((p) => Number.isInteger(p) && p !== port)
      : [];

    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, HOST, () => {
        resolve({ host: HOST, port: this.server.address().port });
      });
    }).then(async (main) => {
      // 兼容端口：绑不上只提示，不影响主端口
      for (const p of extra) {
        const s = http.createServer((req, res) => this.handle(req, res));
        try {
          await new Promise((ok, bad) => {
            s.once('error', bad);
            s.listen(p, HOST, () => ok());
          });
          this.servers.push({ port: p, server: s });
          this.logger.info('SYS', `兼容端口 http://${HOST}:${p} 也在监听（同一个网关）`);
        } catch (err) {
          this.logger.warn('WRN', `兼容端口 ${p} 没绑上（${err.code || err.message}），只服务主端口 ${main.port}`);
        }
      }
      return main;
    });
  }

  close() {
    try { this.chatglm.sessions.flush(); } catch { /* ignore */ }
    const all = [this.server, ...this.servers.map((s) => s.server)];
    return Promise.all(all.map((s) => new Promise((resolve) => {
      try { s.close(() => resolve()); } catch { resolve(); }
    })));
  }

  /* ─────────────────── 模型 ─────────────────── */

  allModels() {
    const out = [];
    for (const p of Object.values(this.providers)) {
      for (const id of p.models()) out.push({ id, provider: p.name });
    }
    return out;
  }

  /** 决定这次请求交给哪个 provider */
  route(model) {
    const raw = String(model || '').trim().toLowerCase();
    if (raw && this.qwen.matchModel(raw)) return this.qwen;
    if (raw && this.chatglm.matchModel(raw)) return this.chatglm;
    const fallback = this.config.routing.defaultProvider === 'chatglm' ? this.chatglm : this.qwen;
    return fallback;
  }

  /* ─────────────────── 请求分发 ─────────────────── */

  _nextTag() {
    this._seq += 1;
    return `r${String(this._seq).padStart(4, '0')}`;
  }

  async handle(req, res) {
    setCors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const path = url.pathname;
    const tag = this._nextTag();

    try {
      // ── 网关自身鉴权（可选，server.apiKey 非空时生效）──────────
      // /health 与 /page/* 豁免：扩展要靠 /health 探活，页面脚本拿不到 apiKey
      if (this.config.server.apiKey && path !== '/health' && !path.startsWith('/page/')) {
        const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (auth !== this.config.server.apiKey) {
          this.logger.warn('WRN', `${tag} 鉴权失败：${req.method} ${path} 的 api key 不匹配`);
          return apiError(res, 401, '网关 API Key 不正确', 'authentication_error', 'invalid_api_key');
        }
      }

      // ── 页面脚本通道（qwen 专用）──────────────────────────
      if (req.method === 'GET' && path === '/page/client.js') {
        return this.qwen.serveClientScript(res);
      }
      if (req.method === 'GET' && path === '/page/poll') {
        return await this.qwen.handlePoll(res);
      }
      if (req.method === 'POST' && path === '/page/chunk') {
        let body;
        try { body = JSON.parse((await readBody(req)) || '{}'); }
        catch { return sendJson(res, 400, { error: 'JSON 解析失败' }); }
        return this.qwen.handleChunk(body, res);
      }

      // ── 健康检查 ──────────────────────────────────────────
      if (req.method === 'GET' && path === '/health') {
        return this.handleHealth(res);
      }

      // ── 模型列表 ──────────────────────────────────────────
      if (req.method === 'GET' && path === '/v1/models') {
        return sendJson(res, 200, {
          object: 'list',
          data: this.allModels().map(({ id, provider }) => ({
            id, object: 'model', created: 0, owned_by: provider,
            root: id, parent: null, permission: [],
          })),
        });
      }

      // ── 凭证管理（chatglm）─────────────────────────────────
      if (path.startsWith('/admin/')) {
        return await this.handleAdmin(req, res, path, tag);
      }

      // ── 对话 ──────────────────────────────────────────────
      if (req.method === 'POST' && path === '/v1/chat/completions') {
        return await this.handleChat(req, res, tag);
      }

      return apiError(res, 404, `未知路径 ${req.method} ${path}`, 'not_found_error', 'not_found');
    } catch (err) {
      this.logger.error('ERR', `${tag} ${req.method} ${path} 处理异常：${(err && err.stack) || err}`);
      if (!res.headersSent) return apiError(res, 500, String((err && err.message) || err), 'server_error');
      try { res.end(); } catch { /* 连接已断，忽略 */ }
      return undefined;
    }
  }

  handleHealth(res) {
    const q = this.qwen.queue.stats();
    const c = this.chatglm.healthInfo();
    return sendJson(res, 200, {
      status: 'ok',
      mode: 'unified',
      providers: ['qwen', 'chatglm'],
      queue: q,
      stats: {
        requests: this.stats.requests,
        ok: this.stats.ok,
        failed: this.stats.failed,
        frames: this.qwen.stats.frames || 0,
      },
      model: this.config.qwen.upstream.model,
      routing: {
        default: this.config.routing.defaultProvider,
        qwen: this.qwen.models(),
        chatglm: this.chatglm.models(),
      },
      chatglm: c,
    });
  }

  async handleAdmin(req, res, path, tag) {
    if (path === '/admin/credentials' && req.method === 'GET') {
      return sendJson(res, 200, this.chatglm.credentialsInfo());
    }
    if (path === '/admin/credentials' && req.method === 'POST') {
      let body;
      try { body = JSON.parse((await readBody(req)) || '{}'); }
      catch { return apiError(res, 400, '请求体不是合法 JSON'); }
      const info = this.chatglm.updateCredentials(body);
      this.logger.info(tag, `凭证已更新：deviceId=${this.chatglm.auth.getDeviceId().slice(0, 8)}… uid=${info.userId}`);
      return sendJson(res, 200, info);
    }
    if (path === '/admin/refresh' && req.method === 'POST') {
      try {
        return sendJson(res, 200, await this.chatglm.refresh());
      } catch (err) {
        return apiError(res, 500, err.message, 'server_error');
      }
    }
    return apiError(res, 404, `未知路径 ${req.method} ${path}`, 'not_found_error', 'not_found');
  }

  async handleChat(req, res, tag) {
    let body;
    try { body = JSON.parse((await readBody(req)) || '{}'); }
    catch { return apiError(res, 400, '请求体不是合法 JSON', 'invalid_request_error'); }

    const provider = this.route(body.model);
    const stream = body.stream === true;
    const messages = Array.isArray(body.messages) ? body.messages : [];

    this.stats.requests += 1;

    if (provider === this.qwen) {
      const prompt = buildPrompt(messages);
      if (!prompt.trim()) return apiError(res, 400, 'messages 为空', 'invalid_request_error');
      this.logger.info('REQ', `模型 ${body.model || this.config.qwen.upstream.model}`
        + ` · ${stream ? '流式' : '非流式'}${this.qwen.pickThinking(body) ? ' · 思考模式' : ''}`
        + ` · ${messages.length} 条消息 → ${prompt.length} 字 · 走 qwen`);
      const before = { ...this.qwen.stats };
      await provider.handleChat({ res, body, prompt });
      this.absorb(this.qwen, before);
      return undefined;
    }

    if (!messages.length) return apiError(res, 400, 'messages 不能为空', 'invalid_request_error');
    this.logger.info('REQ', `模型 ${body.model || this.config.chatglm.upstream.defaultModel}`
      + ` · ${stream ? '流式' : '非流式'} · ${messages.length} 条消息 · 走 chatglm`);

    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });

    const before = { ...this.chatglm.stats };
    await provider.handleChat({ res, body, tag, signal: ac.signal });
    this.absorb(this.chatglm, before);
    return undefined;
  }

  /** 把某个 provider 本次的 成功/失败 计数并进总账 */
  absorb(provider, before) {
    const ok = (provider.stats.ok || 0) - (before.ok || 0);
    const failed = (provider.stats.failed || 0) - (before.failed || 0);
    this.stats.ok += Math.max(0, ok);
    this.stats.failed += Math.max(0, failed);
  }
}

module.exports = { Gateway, oaiError };
