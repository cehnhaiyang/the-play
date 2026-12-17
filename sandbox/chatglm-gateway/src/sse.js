'use strict';

/**
 * 上游 SSE 解析 + 增量累积器
 *
 * ── 实测的 /chatglm/backend-api/assistant/stream 行为（逐帧核对过） ──────
 *
 * 1) 帧格式：`data:  {...}\n\n`，冒号后有两个空格；流末尾没有 [DONE]，也没有 event: 行。
 *
 * 2) 每帧结构：
 *      { id, conversation_id, assistant_id, parts:[...], created_at, status, last_error, meta_data }
 *    parts[].content[] 的 type 可能是 text / think / tool_calls。
 *
 * 3) 增量与快照混在一起 —— 这是最容易写错的地方：
 *      part.status === 'init'（且帧 status 也是 init） → content 是「增量」，要累积
 *      part.status === 'finish' 或帧 status === 'finish' → content 是「全文快照」，且会重复出现两次
 *
 *    实测校验：某轮 24 帧，中间增量拼接 = 432 字符；
 *              两个 finish 帧各 432 字符 →
 *              432(增量) + 432(快照) + 432(快照) = 1296，
 *              正好等于「把每一帧无脑拼接」得到的长度，说明快照是重复而非追加。
 *    另一轮 deep_thinking 同样验证：think 与 text 的增量累积结果与最终快照逐字相等。
 *
 * 4) 因此正确的做法：delta 逐帧下发；finish 快照只用来校对全文。
 */

/** 把字节流切成 {event, data} 块 */
class SseSplitter {
  constructor() {
    this.buf = '';
  }

  /** @returns {Array<{event: string, data: string}>} */
  push(chunk) {
    this.buf += String(chunk).replace(/\r\n/g, '\n');
    const out = [];
    let idx;
    while ((idx = this.buf.indexOf('\n\n')) !== -1) {
      const block = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 2);
      const ev = SseSplitter._parseBlock(block);
      if (ev) out.push(ev);
    }
    return out;
  }

  flush() {
    const rest = this.buf;
    this.buf = '';
    const ev = rest.trim() ? SseSplitter._parseBlock(rest) : null;
    return ev ? [ev] : [];
  }

  static _parseBlock(block) {
    let event = '';
    const dataLines = [];
    for (const rawLine of block.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith(':')) continue;               // 空行 / SSE 注释
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
        continue;
      }
      if (line.startsWith('data:')) dataLines.push(line.replace(/^data:\s?/, ''));
    }
    if (!dataLines.length) return null;
    return { event, data: dataLines.join('\n') };
  }
}

/**
 * 增量累积器：把上游帧序列还原成「思考」与「正文」两段文本，
 * 同时产出可直接转发给客户端的 delta 事件。
 */
class UpstreamAccumulator {
  constructor() {
    this.think = '';
    this.text = '';
    this.conversationId = '';
    this.messageId = '';
    this.logicId = '';
    this.model = '';
    this.answerType = '';
    this.status = 'init';
    this.lastError = null;
    this.frames = 0;
    this.rewrites = 0;      // 快照与增量累积不一致的次数（正常应为 0）
    this.toolCallFrames = 0;
  }

  /**
   * 喂入一帧。
   * @param {object} frame 已解析的 JSON
   * @returns {Array<{kind: 'think'|'text', text: string}>} 本轮应下发的增量
   */
  feed(frame) {
    const deltas = [];
    if (!frame || typeof frame !== 'object') return deltas;

    this.frames += 1;
    if (frame.conversation_id) this.conversationId = String(frame.conversation_id);
    if (frame.id) this.messageId = String(frame.id);
    if (frame.status) this.status = String(frame.status);
    if (frame.last_error && Object.keys(frame.last_error).length) this.lastError = frame.last_error;
    if (frame.meta_data && frame.meta_data.answer_type) this.answerType = String(frame.meta_data.answer_type);

    const parts = Array.isArray(frame.parts) ? frame.parts : [];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      if (part.model) this.model = String(part.model);
      if (part.logic_id) this.logicId = String(part.logic_id);

      // 快照判定：part 自己 finish，或整帧 finish
      const isSnapshot = part.status === 'finish' || frame.status === 'finish';

      for (const c of Array.isArray(part.content) ? part.content : []) {
        if (!c || typeof c !== 'object') continue;
        if (c.type === 'text' && typeof c.text === 'string') {
          this._absorb('text', c.text, isSnapshot, deltas);
        } else if (c.type === 'think' && typeof c.think === 'string') {
          this._absorb('think', c.think, isSnapshot, deltas);
        } else if (c.type === 'tool_calls') {
          this.toolCallFrames += 1;    // 普通对话里恒为 {}；联网/agent 模式才有实内容
        }
      }
    }
    return deltas;
  }

  _absorb(kind, value, isSnapshot, deltas) {
    const acc = this[kind];

    if (!isSnapshot) {
      if (!value) return;
      this[kind] = acc + value;
      deltas.push({ kind, text: value });
      return;
    }

    // 快照：以快照为准，只补发「还没推过的尾巴」，避免重复输出
    if (value.length > acc.length && value.startsWith(acc)) {
      const tail = value.slice(acc.length);
      this[kind] = value;
      if (tail) deltas.push({ kind, text: tail });
      return;
    }
    if (value !== acc) {
      // 快照与增量累积不一致（模型中途改写 / 内容被审核截断），以快照为准，不补发
      this.rewrites += 1;
      this[kind] = value;
    }
  }
}

/** 解析帧负载；失败返回 null（调用方自行记录原样内容） */
function parseFrame(data) {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/** 上游业务错误判定：{"status":40102,"message":"unauthorized user(40102)"} */
function errorCode(payloadText) {
  try {
    const o = JSON.parse(payloadText);
    if (o && typeof o.status === 'number' && o.status >= 40000) return o.status;
  } catch { /* not json */ }
  return null;
}

function isAuthCode(code) {
  return code === 40003 || code === 40101 || code === 40102 || code === 401;
}

module.exports = { SseSplitter, UpstreamAccumulator, parseFrame, errorCode, isAuthCode };
