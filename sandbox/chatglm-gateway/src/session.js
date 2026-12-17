'use strict';

/**
 * 会话映射表
 *
 * 上游的一个硬限制（实测过）：
 *   /chatglm/backend-api/assistant/stream 只认两样东西 ——
 *     · messages 里的最后一条 user 消息
 *     · conversation_id 指向的服务端历史
 *   把完整历史塞进 messages 是不生效的：
 *     · 传 user/assistant/user 三条问「我叫什么」→ 模型答「你没告诉我名字」
 *     · 传 system「你是一只猫，只会说喵」→ 完全被无视
 *
 * 所以网关自己管会话：
 *   1) 拿「本轮请求 messages 去掉最后一条」算指纹，命中了就复用那个 conversation_id，
 *      上游自己会维护上下文（已验证：同一 conversation_id 续问「刚才我问了什么」答对）。
 *   2) 一轮结束后，把「下一轮客户端会发来的历史」→ conversation_id 记下来，
 *      于是下一轮历史更长的请求正好命中。
 *   3) 没命中且历史非空 → 新建会话，并把历史以「上下文记录」注入 prompt（也验证过有效）。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function sha1(value) {
  return crypto.createHash('sha1').update(value, 'utf8').digest('hex');
}

/** 单条消息的指纹：role + 长度 + 内容哈希 */
function fingerprint(msg) {
  const content = String(msg.content ?? '');
  return { role: String(msg.role || ''), len: content.length, sha: sha1(content) };
}

function digestKey(fps) {
  return fps.map(f => `${f.role}:${f.len}:${f.sha}`).join('|');
}

class SessionStore {
  constructor({ file, logger, max = 2000 } = {}) {
    this.file = path.resolve(file || 'data/sessions.json');
    this.logger = logger;
    this.max = max;
    this.entries = new Map();     // digestKey -> entry
    this.byAnchor = new Map();    // anchor(sha1 首条 user 消息) -> Set<digestKey>
    this._dirty = false;
    this._timer = null;
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const list = Array.isArray(raw) ? raw : (raw?.entries || []);
      for (const e of list) {
        if (!e || !e.conversationId || !Array.isArray(e.digest)) continue;
        const key = digestKey(e.digest);
        this.entries.set(key, e);
        if (e.anchor) {
          if (!this.byAnchor.has(e.anchor)) this.byAnchor.set(e.anchor, new Set());
          this.byAnchor.get(e.anchor).add(key);
        }
      }
      this.logger?.info('session', `已载入 ${this.entries.size} 条会话映射 ← ${path.basename(this.file)}`);
    } catch (err) {
      this.logger?.warn('session', `会话映射载入失败，忽略：${err.message}`);
    }
  }

  /**
   * 解析本轮应该复用的 conversation_id。
   * @param {Array<{role:string, content:string}>} messages 客户端传来的完整历史
   * @returns {{conversationId: string, exact: boolean, turns: number}|null}
   */
  resolve(messages) {
    if (!Array.isArray(messages) || messages.length < 2) return null;
    const incoming = messages.slice(0, -1).map(fingerprint);
    const key = digestKey(incoming);

    const exact = this.entries.get(key);
    if (exact) return { conversationId: exact.conversationId, exact: true, turns: exact.turns || 1 };

    // 模糊匹配：客户端可能把助手回复重新格式化过（改空白 / 截断），长度会变。
    // 做法：以「首条 user 消息的内容哈希」做锚点缩小候选，然后
    //   · 除最后一条外，role 与长度都必须一致
    //   · 最后一条只要求 role 一致（助手回复可能被客户端改写）
    // 候选按历史长度倒序，优先取最贴近的那条。
    const firstUser = messages.find(m => m.role === 'user');
    const anchor = firstUser ? sha1(String(firstUser.content ?? '')) : null;
    const candidates = anchor ? this.byAnchor.get(anchor) : null;
    if (!candidates) return null;

    const ordered = [...candidates]
      .map(k => this.entries.get(k))
      .filter(e => e && e.digest.length >= 2)
      .sort((a, b) => b.digest.length - a.digest.length);

    for (const e of ordered) {
      if (incoming.length < e.digest.length) continue;      // 客户端历史比记录的短，不可能匹配
      let ok = true;
      for (let i = 0; i < e.digest.length; i += 1) {
        const rec = e.digest[i];
        const inc = incoming[i];
        if (rec.role !== inc.role) { ok = false; break; }
        const isLast = i === e.digest.length - 1;
        if (!isLast && rec.len !== inc.len) { ok = false; break; }
      }
      if (ok) return { conversationId: e.conversationId, exact: false, turns: e.turns || 1 };
    }
    return null;
  }

  /**
   * 一轮结束后登记「下一轮会发送的历史」→ conversation_id。
   * @param {Array<{role:string, content:string}>} messages 本轮客户端发来的消息（含最后一条 user）
   * @param {string} replyText 本轮助手回复的正文
   * @param {string} conversationId 上游返回的会话 id
   */
  remember(messages, replyText, conversationId) {
    if (!conversationId) return;
    const history = [...messages.map(m => ({ role: m.role, content: m.content })),
      { role: 'assistant', content: String(replyText ?? '') }];
    const digest = history.map(fingerprint);
    const key = digestKey(digest);
    const firstUser = history.find(m => m.role === 'user');
    const anchor = firstUser ? sha1(String(firstUser.content ?? '')) : '';
    const now = Date.now();
    const prev = this.entries.get(key);

    const entry = {
      conversationId,
      anchor,
      digest,
      turns: (prev?.turns || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
    };
    this.entries.set(key, entry);
    if (anchor) {
      if (!this.byAnchor.has(anchor)) this.byAnchor.set(anchor, new Set());
      this.byAnchor.get(anchor).add(key);
    }

    if (this.entries.size > this.max) {
      const oldest = [...this.entries.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0];
      if (oldest) {
        this.entries.delete(oldest[0]);
        const a = oldest[1].anchor;
        if (a && this.byAnchor.has(a)) this.byAnchor.get(a).delete(oldest[0]);
      }
    }
    this._scheduleSave();
  }

  /** 按显式 sessionId / conversation_id 存一条直接映射 */
  setSticky(key, conversationId) {
    if (!key || !conversationId) return;
    const digest = [{ role: 'sticky', len: key.length, sha: sha1(key) }];
    this.entries.set(`sticky:${key}`, {
      conversationId, anchor: '', digest, turns: 1, sticky: true,
      createdAt: Date.now(), updatedAt: Date.now(),
    });
    this._scheduleSave();
  }

  getSticky(key) {
    const e = this.entries.get(`sticky:${key}`);
    return e ? e.conversationId : null;
  }

  _scheduleSave() {
    this._dirty = true;
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flush();
    }, 400);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  flush() {
    if (!this._dirty) return;
    this._dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const entries = [...this.entries.values()];
      fs.writeFileSync(this.file, `${JSON.stringify({ entries }, null, 2)}\n`, 'utf8');
    } catch (err) {
      this.logger?.warn('session', `会话映射写盘失败：${err.message}`);
    }
  }

  stats() {
    return { entries: this.entries.size, file: this.file };
  }

  /** 所有映射指向的 conversation_id */
  conversationIds() {
    const set = new Set();
    for (const e of this.entries.values()) if (e && e.conversationId) set.add(e.conversationId);
    return [...set];
  }

  /** 会话被上游删掉后，把对应映射一起清掉，免得后续复用已失效的 id */
  pruneByConversationIds(ids = []) {
    const set = new Set(ids);
    let removed = 0;
    for (const [key, e] of [...this.entries.entries()]) {
      if (!e || !set.has(e.conversationId)) continue;
      this.entries.delete(key);
      if (e.anchor && this.byAnchor.has(e.anchor)) this.byAnchor.get(e.anchor).delete(key);
      removed += 1;
    }
    if (removed) this._scheduleSave();
    return removed;
  }
}

module.exports = { SessionStore, sha1, fingerprint, digestKey };
