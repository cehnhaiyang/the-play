'use strict';

/**
 * Qwen 通道 —— 页面内转发
 *
 *   OpenAI 客户端 → 本网关 → 任务队列 → 浏览器 chat.qwen.ai 页面脚本 fetch 上游
 *                 ← SSE 帧回传 ←
 *
 * 页面脚本由浏览器扩展自动注入（extension/），也可以手动兜底：
 *   GET /page/client.js 拿到同一份 content.js。
 */

const path = require('node:path');
const fs = require('node:fs');

const { sendJson, oaiError } = require('../../http');
const { consume, RelayQueue } = require('./relay');

class QwenProvider {
  constructor({ config, logger }) {
    this.name = 'qwen';
    this.config = config;
    this.logger = logger;
    this.up = config.qwen.upstream;
    this.page = config.qwen.page;
    this.queue = new RelayQueue({
      logger,
      pollTimeoutMs: this.page.pollTimeoutMs,
      requestTtlMs: this.page.requestTtlMs,
      idleTimeoutMs: Number(this.up.idleTimeoutMs) || 180000,
    });
    /** 请求计数（/health 里给扩展看） */
    this.stats = { ok: 0, failed: 0 };
  }

  /* ─────────────────── 模型 ─────────────────── */

  models() { return (this.config.qwen.models || []).map(String); }

  matchModel(rawId) {
    const raw = String(rawId || '').trim().toLowerCase();
    return Boolean(raw) && raw.startsWith('qwen');
  }

  /* ─────────────────── 页面脚本用的小接口 ─────────────────── */

  /** 把扩展里的 content.js 原样吐出去，方便没装扩展时手动兜底 */
  serveClientScript(res) {
    const file = path.join(this.config.paths.extension, 'content.js');
    if (!fs.existsSync(file)) {
      return sendJson(res, 404, oaiError('缺少 extension/content.js', 'server_error'));
    }
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(fs.readFileSync(file, 'utf8'));
    return undefined;
  }

  /** 页面长轮询领取任务 */
  async handlePoll(res) {
    this.queue.touchPage();

    let job = this.queue.takeJob();
    if (!job) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        this.queue.waiter = finish;
        setTimeout(finish, this.page.pollTimeoutMs);
      });
      job = this.queue.takeJob();
    }

    if (!job) { res.writeHead(204); res.end(); return undefined; }
    this.logger.info('JOB', `页面领取 ${job.id} · 模型 ${job.payload.model}`
      + `${job.payload.thinking ? ' · 思考模式' : ''} · 提示词 ${job.payload.prompt.length} 字`);
    return sendJson(res, 200, { id: job.id, payload: job.payload });
  }

  /** 页面回传上游帧（可多次调用） */
  handleChunk(body, res) {
    this.queue.touchPage();

    const job = this.queue.jobs.get(body.id);
    if (!job) return sendJson(res, 404, { error: '任务不存在或已结束' });

    if (Array.isArray(body.frames) && body.frames.length) {
      for (const raw of body.frames) job.frames.push(String(raw));
      this.stats.frames = (this.stats.frames || 0) + body.frames.length;
    }
    if (body.error) {
      job.error = String(body.error);
      job.finished = true;
    }
    if (body.done) {
      job.finished = true;
      this.logger.info('JOB', `${job.id} 回传结束，共 ${job.frames.length} 帧`);
    }

    this.queue.wakeJob(job);
    return sendJson(res, 200, { ok: true, received: job.frames.length });
  }

  /* ─────────────────── 对话 ─────────────────── */

  /** 思考模式：显式参数 > reasoning_effort > 配置默认 */
  pickThinking(body) {
    if (typeof body.thinking === 'boolean') return body.thinking;
    if (typeof body.enable_thinking === 'boolean') return body.enable_thinking;
    if (typeof body.reasoning_effort === 'string') return body.reasoning_effort !== 'none';
    return Boolean(this.up.thinkingEnabled);
  }

  toOpenAiUsage(usage) {
    if (!usage) return undefined;
    return {
      prompt_tokens: usage.input_tokens ?? 0,
      completion_tokens: usage.output_tokens ?? 0,
      total_tokens: usage.total_tokens ?? 0,
    };
  }

  summaryOf(job, result, cost) {
    return `${job.id} 完成（${cost}ms）· 回答 ${result.answer.length} 字`
      + `${result.thinking ? ` · 思考 ${result.thinking.length} 字` : ''}`
      + ` · tokens ${result.usage?.total_tokens ?? 0}`;
  }

  /** 把上游错误翻成人能看懂的提示 */
  explainError(message, costMs) {
    const { logger } = this;
    if (/已达上限|quota|insufficient|credits/i.test(message)) {
      logger.error('ERR', `上游拒绝：模型额度已用尽（${costMs}ms）`);
      logger.warn('WRN', '处理办法：换模型（如 qwen3.7-plus / qwen3.8-omni-flash），或等额度恢复 / 升级会员');
    } else if (/Token has expired|unauthorized|401/i.test(message)) {
      logger.error('ERR', `上游拒绝：登录凭证已过期（${costMs}ms）`);
      logger.warn('WRN', '处理办法：到 chat.qwen.ai 按 F5 刷新页面，扩展会自动重新注入');
    } else {
      logger.error('ERR', `上游报错（${costMs}ms）：${message}`);
    }
    logger.error('ERR', `上游原话：${message}`);
  }

  /**
   * @param {{res: import('node:http').ServerResponse, body: object, prompt: string}} args
   */
  async handleChat({ res, body, prompt }) {
    const model = body.model || this.up.model;
    const stream = body.stream === true;
    const thinking = this.pickThinking(body);

    const job = this.queue.createJob({ prompt, model, thinking });
    const startedAt = Date.now();
    const id = `chatcmpl-${job.id}`;
    const created = Math.floor(startedAt / 1000);

    try {
      if (!stream) return await this.replyOnce(res, job, { id, created, model, startedAt });
      return await this.replyStream(res, job, { id, created, model, startedAt });
    } finally {
      this.queue.jobs.delete(job.id);
    }
  }

  /** 非流式 */
  async replyOnce(res, job, { id, created, model, startedAt }) {
    const result = await consume(job, () => {}, { idleTimeoutMs: Number(this.up.idleTimeoutMs) || 180000 });
    const cost = Date.now() - startedAt;

    if (result.error && !result.answer) {
      this.stats.failed += 1;
      this.explainError(result.error, cost);
      return sendJson(res, 502, oaiError(result.error));
    }

    this.stats.ok += 1;
    this.logger.info('OK', this.summaryOf(job, result, cost));

    const message = { role: 'assistant', content: result.answer };
    if (result.thinking) message.reasoning_content = result.thinking;

    return sendJson(res, 200, {
      id, object: 'chat.completion', created, model,
      choices: [{ index: 0, message, finish_reason: 'stop' }],
      usage: this.toOpenAiUsage(result.usage) || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
  }

  /** 流式 */
  async replyStream(res, job, { id, created, model, startedAt }) {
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
    }, { idleTimeoutMs: Number(this.up.idleTimeoutMs) || 180000 });
    const cost = Date.now() - startedAt;

    if (result.error) {
      if (!result.answer && !result.thinking) write({ error: oaiError(result.error) });
      else write(chunk({ content: `\n\n[上游中断] ${result.error}` }));
    }

    write(chunk({}, 'stop', { usage: this.toOpenAiUsage(result.usage) }));
    res.write('data: [DONE]\n\n');
    res.end();

    if (result.error) {
      this.stats.failed += 1;
      this.explainError(result.error, cost);
    } else {
      this.stats.ok += 1;
      this.logger.info('OK', this.summaryOf(job, result, cost));
    }
    return undefined;
  }
}

module.exports = { QwenProvider };
