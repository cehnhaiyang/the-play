'use strict';

/**
 * Qwen 通道的任务队列 + 上游 SSE 帧解析
 *
 * 链路：客户端请求 → 任务入队 → 浏览器 chat.qwen.ai 标签页里的页面脚本
 *       长轮询领取任务 → 页面内 fetch 上游 → 把 SSE 帧回传 → 这里逐帧解析
 *
 * 为什么必须由浏览器发请求：阿里云 WAF 的 bx-ua / bx-umidtoken / isg 等指纹
 * 由页面 SDK 在内存中生成，Node 端无法复现，纯服务端请求只会拿到 aliyun_waf_aa 挑战页。
 */

/* ────────────────── OpenAI messages → 上游单条消息 ────────────────── */

/**
 * 上游只接受单条 message（多条会返回 "Invalid input too many messages."），
 * 所以多轮上下文折叠成一段文本。
 *
 * content 可能是字符串，也可能是 OpenAI 多模态的分段数组
 * （[{"type":"text","text":"..."}]）。直接 String(content) 会得到 "[object Object]"。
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
 * 上游帧形如：data: {"choices":[{"delta":{...}}],"usage":{...}}
 *
 *   phase=thinking_summary 时，extra.summary_thought.content 是「全文快照」会重复，
 *                          必须取最长者再 diff 出增量；
 *   phase=answer           时，delta.content 是真正的增量，直接拼接。
 *
 * 注意：额度用尽 / 报错也是 phase=answer + status=finished，但 content 非空；
 *       正常结束帧的 content 一定是空的。必须单独识别，否则错误会被静默丢掉。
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
 * @returns {Promise<{answer:string, thinking:string, usage:object|null, error:string|null}>}
 */
async function consume(job, onDelta, { idleTimeoutMs = 180000 } = {}) {
  const result = { answer: '', thinking: '', usage: null, error: null };
  let cursor = 0;
  let lastDataAt = Date.now();

  for (;;) {
    if (Date.now() - lastDataAt > idleTimeoutMs) {
      result.error = `上游 ${Math.round(idleTimeoutMs / 1000)} 秒未返回任何数据（已收到 ${job.frames.length} 帧）`;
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

/* ───────────────────────── 任务队列 ───────────────────────── */

class RelayQueue {
  constructor({ logger, pollTimeoutMs = 25000, requestTtlMs = 120000, idleTimeoutMs = 180000, onEvent }) {
    this.logger = logger;
    this.pollTimeoutMs = pollTimeoutMs;
    this.requestTtlMs = requestTtlMs;
    this.idleTimeoutMs = idleTimeoutMs;
    this.onEvent = onEvent || (() => {});
    this.queue = [];          // 等待页面领取的任务
    this.jobs = new Map();    // id → 任务
    this.seq = 0;
    this.waiter = null;       // 长轮询挂起的唤醒函数
    this.pageLastSeen = 0;    // 页面最后一次轮询时间，仅用于给 [PAGE] 日志去抖
    this.PAGE_RECONNECT_GAP_MS = 60000;
  }

  /** 页面每次轮询都会调用，只记录事实，不做在线判定 */
  touchPage() {
    const now = Date.now();
    if (now - this.pageLastSeen > this.PAGE_RECONNECT_GAP_MS) {
      this.logger.info('PAGE', '页面脚本已连上，可以开始接收任务');
    }
    this.pageLastSeen = now;
  }

  createJob(payload) {
    const job = {
      id: `job_${++this.seq}_${Math.random().toString(36).slice(2, 8)}`,
      payload,
      createdAt: Date.now(),
      frames: [],
      finished: false,
      error: null,
      wake: null,
    };
    this.jobs.set(job.id, job);
    this.queue.push(job);
    this.wakePage();
    return job;
  }

  wakePage() {
    const fn = this.waiter;
    if (fn) { this.waiter = null; fn(); }
  }

  wakeJob(job) {
    const fn = job.wake;
    if (fn) { job.wake = null; fn(); }
  }

  /** 从队列取一个任务，顺手清掉过期的 */
  takeJob() {
    const now = Date.now();
    for (let i = this.queue.length - 1; i >= 0; i -= 1) {
      const job = this.queue[i];
      if (now - job.createdAt > this.requestTtlMs) {
        this.queue.splice(i, 1);
        job.error = '页面脚本未及时领取，任务已过期';
        job.finished = true;
        this.wakeJob(job);
        this.logger.warn('WRN', `任务 ${job.id} 过期未领取，已丢弃`);
      }
    }
    return this.queue.shift() || null;
  }

  stats() {
    return { waiting: this.queue.length, active: this.jobs.size };
  }
}

module.exports = { buildPrompt, parseFrame, withRecoveryTime, thinkingText, consume, RelayQueue };
