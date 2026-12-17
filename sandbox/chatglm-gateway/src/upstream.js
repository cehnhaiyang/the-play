'use strict';

/**
 * 上游客户端：对话流 + 其它 JSON 接口
 */

const { signHeaders } = require('./sign');
const { SseSplitter, parseFrame, errorCode, isAuthCode } = require('./sse');
const { mask, oneLine } = require('./logger');

const CHAT_PATH = '/chatglm/backend-api/assistant/stream';

class UpstreamError extends Error {
  constructor(message, { httpStatus = 0, code = null, body = '' } = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.httpStatus = httpStatus;
    this.code = code;
    this.body = body;
  }
}

function maskHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (/^(authorization|x-sign|x-nonce|x-request-id|token)$/i.test(k)) out[k] = mask(v, 12, 4);
    else out[k] = v;
  }
  return out;
}

class UpstreamClient {
  constructor({ config, logger, auth, fetchImpl } = {}) {
    this.config = config;
    this.logger = logger;
    this.auth = auth;
    this.fetch = fetchImpl || globalThis.fetch;
  }

  _url(pathname) {
    return new URL(pathname, this.config.upstream.baseUrl).toString();
  }

  async _headers({ accessToken, accept = 'application/json', contentType = 'application/json' }) {
    return signHeaders({
      deviceId: this.auth.getDeviceId(),
      accessToken,
      platform: this.config.upstream.platform,
      appVersion: this.config.upstream.appVersion,
      contentType,
      accept,
    });
  }

  /**
   * 发起流式对话。
   *
   * @param {object} payload 上游请求体
   * @param {object} handlers
   *   - log(level, msg)        日志回调
   *   - onOpen({ status, attempts })
   *   - onFrame({ index, frame, raw })
   *   - signal                 AbortSignal（客户端断开时中止上游）
   * @returns {Promise<{attempts:number, frames:number}>}
   */
  async chatStream(payload, { log = () => {}, onOpen, onFrame, signal } = {}) {
    let attempts = 0;
    let refreshedOnce = false;

    for (;;) {
      attempts += 1;
      const token = await this.auth.getAccessToken();
      const headers = await this._headers({ accessToken: token, accept: 'text/event-stream' });
      const url = this._url(CHAT_PATH);

      log('debug', `→ upstream POST ${url}${attempts > 1 ? `（第 ${attempts} 次）` : ''}`);
      log('trace', `  请求头 ${JSON.stringify(maskHeaders(headers))}`);
      log('trace', `  请求体 ${JSON.stringify(payload)}`);

      const ac = new AbortController();
      const onAbort = () => ac.abort(new Error('client aborted'));
      if (signal) {
        if (signal.aborted) ac.abort(new Error('client aborted'));
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ac.abort(new Error('upstream timeout')); }, this.config.upstream.requestTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      let res;
      try {
        res = await this.fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: ac.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        if (signal?.aborted) throw Object.assign(new Error('client aborted'), { name: 'AbortError' });
        if (timedOut) throw new UpstreamError(`上游请求超时（${this.config.upstream.requestTimeoutMs}ms）`);
        throw new UpstreamError(`连接上游失败：${err.message}`);
      }

      const contentType = res.headers.get('content-type') || '';
      const isSse = contentType.includes('text/event-stream');

      if (!res.ok || !isSse) {
        const text = await res.text();
        clearTimeout(timer);
        const code = errorCode(text) || res.status;

        if (isAuthCode(code) && !refreshedOnce) {
          refreshedOnce = true;
          log('warn', `上游鉴权失败（${code}），刷新令牌后重试`);
          await this.auth.refresh({ reason: `上游返回 ${code}` });
          continue;
        }
        throw new UpstreamError(
          `上游返回 HTTP ${res.status}${code ? ` / status ${code}` : ''}：${oneLine(text, 200)}`,
          { httpStatus: res.status, code, body: text },
        );
      }

      onOpen?.({ status: res.status, attempts });
      log('debug', `← ${res.status} ${contentType}`);

      // ── 读流 ────────────────────────────────────────────────
      const splitter = new SseSplitter();
      const decoder = new TextDecoder('utf-8');
      let index = 0;

      try {
        for await (const chunk of res.body) {
          const text = decoder.decode(chunk, { stream: true });
          for (const ev of splitter.push(text)) {
            index += 1;
            const frame = parseFrame(ev.data);
            if (!frame) {
              log('warn', `  #${String(index).padStart(3, '0')} 无法解析的帧：${oneLine(ev.data, 160)}`);
              continue;
            }
            if (frame.status && Number(frame.status) >= 40000) {
              throw new UpstreamError(`上游业务错误 status=${frame.status}：${frame.message || ''}`);
            }
            onFrame?.({ index, frame, raw: ev.data });
          }
        }
        for (const ev of splitter.flush()) {
          index += 1;
          const frame = parseFrame(ev.data);
          if (frame) onFrame?.({ index, frame, raw: ev.data });
        }
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }

      return { attempts, frames: index };
    }
  }

  /** 通用 JSON GET（用来拉模型列表等） */
  async getJson(pathname, { accessToken } = {}) {
    const token = accessToken || await this.auth.getAccessToken();
    const headers = await this._headers({ accessToken: token });
    const url = this._url(pathname);
    const res = await this.fetch(url, { method: 'GET', headers });
    const text = await res.text();
    try { return JSON.parse(text); } catch { throw new UpstreamError(`上游返回非 JSON：${oneLine(text, 200)}`, { httpStatus: res.status, body: text }); }
  }

  /**
   * 删除上游会话（批量）。
   *
   * 逆向自 bundle：t1 = e => ke.delete('/chatglm/agent-api/conversation/delete', {conversation_ids: e})
   * 实测：DELETE + JSON body {conversation_ids:[...]}，返回 {status:0,message:'success',result:null}
   *      id 不存在、空数组都返回 status:0（宽容，不报错）。
   */
  async deleteConversations(ids = []) {
    if (!Array.isArray(ids) || !ids.length) return { status: 0, message: 'nothing to delete' };
    const token = await this.auth.getAccessToken();
    const headers = await this._headers({ accessToken: token });
    const url = this._url('/chatglm/agent-api/conversation/delete');
    const res = await this.fetch(url, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ conversation_ids: ids }),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 保留原文 */ }
    if (!res.ok || !json || (json.status !== 0 && json.status !== 200)) {
      throw new UpstreamError(`删除会话失败：HTTP ${res.status} ${oneLine(text, 200)}`, { httpStatus: res.status, body: text });
    }
    return json;
  }

  /**
   * 用会话列表接口把 id 映射到标题（拿不到就返回空表，不影响主流程）。
   * GET /chatglm/agent-api/v2/conversation/list?page=1&page_size=30&query_mode=
   */
  async lookupTitles(ids = [], { maxPages = 6, pageSize = 30 } = {}) {
    const wanted = new Set(ids);
    const out = new Map();
    if (!wanted.size) return out;

    for (let page = 1; page <= maxPages; page += 1) {
      const pathname = `/chatglm/agent-api/v2/conversation/list?page=${page}&page_size=${pageSize}&query_mode=`;
      const json = await this.getJson(pathname);
      const list = json?.result?.conversation_list || [];
      for (const item of list) {
        const id = item?.conversation_id;
        if (id && wanted.has(id)) out.set(id, String(item.title || ''));
      }
      if (out.size === wanted.size) break;
      if (!json?.result?.has_more || !list.length) break;
    }
    return out;
  }

  /**
   * 单个会话详情。会话已不存在时上游返回 {status:0, result:null}。
   * GET /chatglm/agent-api/conversation/detail?conversation_id=<id>
   *
   * 比翻列表更准：不受分页 / 排序影响。
   * @returns {{exists: boolean, title: string, chatMode: string}}
   */
  async conversationDetail(id) {
    const json = await this.getJson(`/chatglm/agent-api/conversation/detail?conversation_id=${encodeURIComponent(id)}`);
    const r = json?.result;
    if (!r) return { exists: false, title: '', chatMode: '' };
    return {
      exists: true,
      title: String(r.title || ''),
      chatMode: String(r.meta_data?.chat_mode || ''),
    };
  }

  /**
   * 给一批 id 补标题：先用列表批量查（快），剩下的再逐个 detail（准）。
   * 顺便标出哪些已经不存在了。
   * @returns {Promise<Map<string, {title: string, exists: boolean}>>}
   */
  async resolveTitles(ids = []) {
    const wanted = [...new Set(ids)];
    const out = new Map();
    if (!wanted.length) return out;

    // 1) 列表批量（一次 30 条，最多 6 页）
    try {
      const listed = await this.lookupTitles(wanted);
      for (const [id, title] of listed) out.set(id, { title, exists: true });
    } catch { /* 列表挂了就走逐个查 */ }

    // 2) 剩下的逐个 detail
    for (const id of wanted) {
      if (out.has(id)) continue;
      try {
        const d = await this.conversationDetail(id);
        out.set(id, { title: d.title, exists: d.exists });
      } catch {
        out.set(id, { title: '', exists: true });     // 查不到不代表不存在，按存在处理
      }
    }
    return out;
  }
}

module.exports = { UpstreamClient, UpstreamError, CHAT_PATH, maskHeaders };
