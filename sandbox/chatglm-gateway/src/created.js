'use strict';

/**
 * 「通过本网关创建的会话」台账
 *
 * 用途：菜单里的「删除网页端通过该网关创建的所有会话」。
 *
 * 网关每新建一个上游 conversation_id 就记一条，包含：
 *   - conversationId  上游会话 id
 *   - createdAt       创建时间（毫秒）
 *   - label           当时那条 user prompt 的前 40 字，方便在菜单里认出来
 *   - model           用的哪个模型
 *
 * 为什么单独记一份而不只靠 sessions.json：
 *   sessions.json 是「历史指纹 → conversation_id」的映射，会因为 max 上限被淘汰；
 *   而这里是一份只增不减的台账，删会话时不会漏。
 */

const fs = require('node:fs');
const path = require('node:path');

class CreatedLog {
  constructor({ file, logger, max = 5000 } = {}) {
    this.file = path.resolve(file || 'data/created-conversations.json');
    this.logger = logger;
    this.max = max;
    this.items = [];
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const list = Array.isArray(raw) ? raw : (raw?.items || []);
      this.items = list.filter(x => x && typeof x.conversationId === 'string');
    } catch (err) {
      this.logger?.warn('created', `会话台账读取失败，忽略：${err.message}`);
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, `${JSON.stringify({ items: this.items }, null, 2)}\n`, 'utf8');
    } catch (err) {
      this.logger?.warn('created', `会话台账写盘失败：${err.message}`);
    }
  }

  /** 新建会话时登记一条 */
  add({ conversationId, label = '', model = '' } = {}) {
    if (!conversationId) return;
    const exists = this.items.find(x => x.conversationId === conversationId);
    if (exists) {
      if (!exists.label && label) exists.label = String(label).slice(0, 40);
      return;
    }
    this.items.push({
      conversationId: String(conversationId),
      createdAt: Date.now(),
      label: String(label || '').slice(0, 40),
      model: String(model || ''),
    });
    if (this.items.length > this.max) this.items = this.items.slice(-this.max);
    this.save();
  }

  list() { return this.items.map(x => ({ ...x })); }

  ids() { return [...new Set(this.items.map(x => x.conversationId))]; }

  remove(ids = []) {
    const set = new Set(ids);
    const before = this.items.length;
    this.items = this.items.filter(x => !set.has(x.conversationId));
    const removed = before - this.items.length;
    if (removed) this.save();
    return removed;
  }

  clear() {
    const n = this.items.length;
    this.items = [];
    this.save();
    return n;
  }

  count() { return this.items.length; }
}

module.exports = { CreatedLog };
