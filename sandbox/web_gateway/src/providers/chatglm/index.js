'use strict';

/**
 * 智谱清言通道 —— Node 直连
 *
 *   OpenAI 客户端 → 本网关 → 上游 /chatglm/agent-api/chat/stream
 *
 * 与 Qwen 通道不同，这条链路不需要浏览器：chatglm.cn 的签名头是
 * 纯算法（X-Timestamp / X-Nonce / X-Sign），Node 端能自己算出来。
 *
 * 鉴权：access_token（约 6 天）+ refresh_token 自动续期（variables 在 data/credentials.json）。
 */

const { AuthManager } = require('./auth');
const { UpstreamClient, UpstreamError } = require('./upstream');
const { UpstreamAccumulator } = require('./sse');
const { SessionStore } = require('./session');
const { CreatedLog } = require('./created');
const { mask, oneLine } = require('../../logger');
const { sendJson, apiError, oaiError } = require('../../http');
const T = require('./translate');
const { resolveModel, hasModel } = require('./models');

class ChatglmProvider {
  constructor({ config, logger }) {
    this.name = 'chatglm';
    this.config = config;
    this.logger = logger;

    // 迁移过来的模块读的是老结构（config.upstream / config.auth / config.session）
    this.cfg = {
      upstream: config.chatglm.upstream,
      auth: config.chatglm.auth,
      session: config.chatglm.session,
      paths: config.paths,
    };

    this.auth = new AuthManager({ config: this.cfg, logger });
    this.upstream = new UpstreamClient({ config: this.cfg, logger, auth: this.auth });
    this.sessions = new SessionStore({
      file: config.paths.sessions,
      logger,
      max: config.chatglm.session.max,
    });
    this.created = new CreatedLog({ file: config.paths.created, logger });
    this.stats = { ok: 0, failed: 0 };
  }

  /* ─────────────────── 模型 ─────────────────── */

  models() { return (this.config.chatglm.models || []).map(String); }

  matchModel(rawId) { return hasModel(rawId, this.config); }

  /* ─────────────────── 凭证管理（/admin/*） ─────────────────── */

  credentialsInfo() {
    const info = this.auth.accessInfo();
    return {
      deviceId: this.auth.getDeviceId(),
      hasAccessToken: info.hasAccess,
      hasRefreshToken: info.hasRefresh,
      userId: info.userId,
      expiresAt: info.expiresAt ? new Date(info.expiresAt).toISOString() : null,
      expiresInSec: info.expiresInMs ? Math.round(info.expiresInMs / 1000) : null,
    };
  }

  updateCredentials(body) {
    const info = this.auth.update(body);
    return { ok: true, ...info };
  }

  async refresh() {
    await this.auth.refresh({ reason: '手动触发' });
    return { ok: true, ...this.auth.accessInfo() };
  }

  /** 启动时 access_token 快过期就先刷一次；失败只提示，运行期还会再试 */
  async ensureFreshToken() {
    try {
      const info = this.auth.accessInfo();
      const margin = this.config.chatglm.auth.refreshMarginMs;
      if (info.hasRefresh && (!info.hasAccess || (typeof info.expiresInMs === 'number' && info.expiresInMs < margin))) {
        await this.auth.refresh({ reason: '启动检查' });
      }
    } catch (err) {
      this.logger.warn('WRN', `chatglm 启动预刷新失败（运行期会自动重试）：${err.message}`);
    }
  }

  /** /health 里的这一块 */
  healthInfo() {
    const info = this.auth.accessInfo();
    return {
      auth: {
        hasAccessToken: info.hasAccess,
        hasRefreshToken: info.hasRefresh,
        userId: info.userId,
        expiresInSec: info.expiresInMs ? Math.round(info.expiresInMs / 1000) : null,
      },
      sessions: this.sessions.stats().entries,
      created: this.created.count(),
      reuseSession: this.config.chatglm.upstream.reuseSession === true,
    };
  }

  /* ─────────────────── 对话 ─────────────────── */

  /**
   * @param {{res: import('node:http').ServerResponse, body: object, tag: string, signal?: AbortSignal}} args
   */
  async handleChat({ res, body, tag, signal }) {
    const messages = T.normalizeMessages(body.messages);
    if (!messages.length) {
      apiError(res, 400, 'messages 不能为空');
      return;
    }

    const cfg = this.cfg;
    const stream = body.stream === true;
    const resolved = resolveModel(body.model, this.config, body.reasoning_effort);
    // 思考内容默认返回（reasoning_content）；显式 include_reasoning:false 才关掉
    const includeReasoning = body.include_reasoning === false
      ? false
      : (body.include_reasoning === true || cfg.upstream.includeReasoning !== false);

    this.logger.info(tag, `模型解析: 请求="${resolved.requested || '(空)'}" → 上游 ${resolved.upstreamModel}`
      + ` / reasoning_effort=${resolved.reasoningEffort} / stream=${stream}`
      + (resolved.known ? '' : '（未在已知模型表中，按默认模型转发）'));
    this.logger.debug(tag, `收到 ${messages.length} 条消息: `
      + messages.map(m => `${m.role}(${m.content.length}字)`).join(' → '));

    // ── 会话复用 ────────────────────────────────────────────
    // 默认不复用：每次请求都新建上游会话，上下文靠把历史贴进 prompt。
    const reuse = body.reuse_session === undefined
      ? cfg.upstream.reuseSession === true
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
      assistantId: cfg.upstream.assistantId,
      networkSearch: cfg.upstream.networkSearch,
      injectSystem: cfg.upstream.injectSystem,
      injectHistory: cfg.upstream.injectHistory,
      chatMode: cfg.upstream.chatMode,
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

        // 通过本网关新建的会话记进台账，供「删除网关创建的所有会话」使用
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
        this.stats.ok += 1;
        this.logger.info(tag, `✔ 流式响应已结束，总用时 ${Date.now() - t0}ms`);
      } else {
        const completion = T.makeCompletion({
          id, model: modelOut, created,
          content: acc.text,
          reasoning: includeReasoning ? acc.think : '',
          finishReason: 'stop',
        });
        sendJson(res, 200, completion);
        this.stats.ok += 1;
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
      this.stats.failed += 1;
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

module.exports = { ChatglmProvider, oaiError, mask };
