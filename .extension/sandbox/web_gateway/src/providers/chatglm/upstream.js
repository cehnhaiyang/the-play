'use strict';

/**
 * 上游客户端：对话流 + 其它 JSON 接口
 */

const { signHeaders } = require('./sign');
const { SseSplitter, parseFrame, errorCode, isAuthCode } = require('./sse');
const { mask, oneLine } = require('../../logger');

const DEFAULT_CHAT_PATH = '/chatglm/agent-api/chat/stream';

/**
 * 对话端点说明（实测，2026-12）：
 *
 *   网页端普通对话：generalStreamMode === 'chat' → chat_mode = main_chat
 *                   端点 /chatglm/agent-api/chat/stream   ← 网关用这条
 *   网页端深度思考：generalStreamMode === 'deep_thinking'
 *                   端点 /chatglm/backend-api/assistant/stream
 *
 * 两条线的消息落在不同的库里：
 *   · chat/stream  建的会话 → page_messages_v2 有内容、detail.latest_message 有内容、
 *                             列表里 latest_message 也有内容  → 网页端点进去看得到
 *   · assistant/stream 建的会话 → 上面三个接口全部是空的（标题有、正文读不到）
 *     实测：网页端自己 deep_thinking 建的会话（6b2114981bb3ace1f2c4a36a）
 *           在 page_messages_v2 / detail.latest_message 里同样是空的
 *     → 旧版网关走 assistant/stream，所以「会话在列表里能看到，点进去没内容」
 */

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

/**
 * Node 内置 fetch（undici）自己带 headersTimeout / bodyTimeout，默认各 300s，
 * 也是「空闲」语义。我们的空闲超时默认 180s 比它小 → 通常是我们先触发；
 * 但如果把 upstream.requestTimeoutMs 调到 300s 以上，undici 会先抛 UND_ERR_BODY_TIMEOUT。
 * 这里尽力把它的超时关掉（拿得到全局 dispatcher 就换一个无超时的 Agent），
 * 同时下面还会把 undici 的超时错误也翻译成「空闲超时」，两条路都兜住。
 */
let noTimeoutDispatcher;
function getNoTimeoutDispatcher() {
  if (noTimeoutDispatcher !== undefined) return noTimeoutDispatcher || undefined;
  try {
    const d = globalThis[Symbol.for('undici.globalDispatcher.1')];
    if (!d || typeof d.constructor !== 'function') { noTimeoutDispatcher = null; return undefined; }
    const Agent = d.constructor;
    noTimeoutDispatcher = new Agent({
      headersTimeout: 0,
      bodyTimeout: 0,
      keepAliveTimeout: 30000,
      keepAliveMaxTimeout: 600000,
    });
    return noTimeoutDispatcher;
  } catch {
    noTimeoutDispatcher = null;
    return undefined;
  }
}

/** undici 自己抛的超时错误（和我们的空闲超时语义相同，统一翻译） */
function isUndiciTimeout(err) {
  if (!err) return false;
  const code = err.code || (err.cause && err.cause.code) || '';
  if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') return true;
  return /Body Timeout|Headers Timeout/i.test(String(err.message || ''));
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
      const url = this._url(this.config.upstream.chatPath || DEFAULT_CHAT_PATH);

      log('debug', `→ upstream POST ${url}${attempts > 1 ? `（第 ${attempts} 次）` : ''}`);
      log('trace', `  请求头 ${JSON.stringify(maskHeaders(headers))}`);
      log('trace', `  请求体 ${JSON.stringify(payload)}`);

      const ac = new AbortController();
      const onAbort = () => ac.abort(new Error('client aborted'));
      if (signal) {
        if (signal.aborted) ac.abort(new Error('client aborted'));
        else signal.addEventListener('abort', onAbort, { once: true });
      }

      // ── 空闲超时（不是总时长上限）─────────────────────────────
      // 只要上游还在吐内容（think / text 增量，甚至只是一块字节），计时就重置；
      // 只有在「连续 idleTimeoutMs 一个字节都没来」时才判超时。
      // 所以模型想很久、一直在出 think 的时候永远不会被误判超时。
      let timedOut = false;
      let timer = null;
      let idleReject = null;
      let idlePromise = new Promise(() => {});
      // 语义：空闲超时（不是总时长上限）。可用 upstream.idleTimeoutMs 显式指定，
      // 没写就沿用老的 upstream.requestTimeoutMs（180000 = 3 分钟）。
      const idleTimeoutMs = Number(this.config.upstream.idleTimeoutMs ?? this.config.upstream.requestTimeoutMs) || 180000;
      const clearIdle = () => { if (timer) { clearTimeout(timer); timer = null; } };
      const touch = () => {
        clearIdle();
        idlePromise = new Promise((_resolve, reject) => { idleReject = reject; });
        idlePromise.catch(() => {});       // 没人 await 时也不报 unhandledRejection
        timer = setTimeout(() => {
          timedOut = true;
          idleReject(new Error('upstream idle timeout'));
          ac.abort(new Error('upstream idle timeout'));
        }, idleTimeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      };
      touch();   // 等响应头这段时间也算「还没来内容」

      let res;
      try {
        res = await this.fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: ac.signal,
          ...(getNoTimeoutDispatcher() ? { dispatcher: getNoTimeoutDispatcher() } : {}),
        });
      } catch (err) {
        clearIdle();
        if (signal?.aborted) throw Object.assign(new Error('client aborted'), { name: 'AbortError' });
        if (timedOut) throw new UpstreamError(`上游空闲超时：等了 ${idleTimeoutMs}ms 还没收到响应头（不是总时长限制）`);
        if (isUndiciTimeout(err)) throw new UpstreamError(`上游空闲超时：等响应头期间底层连接超时（${err.message}）`);
        throw new UpstreamError(`连接上游失败：${err.message}`);
      }

      const contentType = res.headers.get('content-type') || '';
      const isSse = contentType.includes('text/event-stream');

      if (!res.ok || !isSse) {
        const text = await res.text();
        clearIdle();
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
      // 用 Promise.race 把「等下一块数据」和「空闲计时器」赛跑：
      // 上游长时间不出字（思考中不发任何帧）时，计时器先到 → 立刻中止并报空闲超时；
      // 期间只要来一块数据，touch() 就把计时器重置，所以想多久都不会被误判。
      const splitter = new SseSplitter();
      const decoder = new TextDecoder('utf-8');
      let index = 0;
      let lastFrameAt = Date.now();
      touch();                     // 响应头到了，重新开始计「空闲」

      try {
        const it = res.body[Symbol.asyncIterator]();
        for (;;) {
          // it.next() 的拒绝（含中止后的 AbortError）在这里已经输给了 idlePromise，
          // 所以挂一个 catch 免得变成 unhandledRejection。
          const stepPromise = it.next();
          stepPromise.catch(() => {});
          const step = await Promise.race([stepPromise, idlePromise]);   // ← 空闲超时在这里生效
          if (step.done) break;
          touch();                  // 收到字节 → 空闲计时归零
          const text = decoder.decode(step.value, { stream: true });
          for (const ev of splitter.push(text)) {
            index += 1;
            lastFrameAt = Date.now();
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
          lastFrameAt = Date.now();
          const frame = parseFrame(ev.data);
          if (frame) onFrame?.({ index, frame, raw: ev.data });
        }
      } catch (err) {
        if (timedOut || isUndiciTimeout(err)) {
          throw new UpstreamError(
            `上游空闲超时：连续 ${idleTimeoutMs}ms 没有收到任何新数据（不是总时长限制，`
            + `只要还在出内容就不会超时）。已收到 ${index} 帧，最后一帧在 ${Date.now() - lastFrameAt}ms 前`,
          );
        }
        throw err;
      } finally {
        clearIdle();
        if (signal) signal.removeEventListener('abort', onAbort);
        if (timedOut) {
          // 空闲超时：把上游连接收掉，别泄漏 socket / 挂着的读流
          try { ac.abort(new Error('upstream idle timeout')); } catch { /* ignore */ }
          try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch { /* ignore */ }
        }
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

module.exports = { UpstreamClient, UpstreamError, CHAT_PATH: DEFAULT_CHAT_PATH, maskHeaders };
