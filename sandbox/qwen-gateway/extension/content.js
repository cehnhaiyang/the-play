/**
 * Qwen Gateway · 页面端脚本
 *
 * 由浏览器扩展自动注入到 chat.qwen.ai 页面（MAIN world）。
 * 职责：长轮询向本机网关领任务 → 用页面自己的 fetch 请求上游 → 把 SSE 帧回传网关。
 *
 * 为什么必须跑在页面里：
 *   阿里云 WAF 的 bx-ua / bx-umidtoken / isg 等指纹由页面 JS SDK 在内存中生成，
 *   并挂在页面自己的 window.fetch 上；Node 端或隔离环境都复现不了，
 *   只有页面主上下文发起的请求才带得动这些指纹。
 *
 * 手动停止：在页面控制台执行 window.__qwenPage.stop()
 */
(function () {
  if (window.__qwenPage) {
    console.log('[页面脚本] 已在运行，无需重复注入');
    return;
  }

  const GATEWAY = 'http://127.0.0.1:8790';
  const API_VERSION = '0.3.67';
  const CHAT_MODE = 'normal';
  const CHAT_TYPE = 't2t';
  const FLUSH_INTERVAL_MS = 250;   // 帧批量回传间隔
  const RETRY_DELAY_MS = 2000;     // 网关不可达时的重试间隔

  const log = (...args) => console.log('%c[页面脚本]', 'color:#615CED;font-weight:bold', ...args);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nowSec = () => Math.floor(Date.now() / 1000);

  let running = true;
  const stats = { polls: 0, jobs: 0, frames: 0, errors: 0 };

  /* ─────────────────────── 上游请求 ─────────────────────── */

  function readToken() {
    try {
      const state = JSON.parse(localStorage.getItem('qwen_access_token_state') || '{}');
      if (state.token) return state.token;
    } catch { /* 存储内容异常，退到下一个来源 */ }
    return localStorage.getItem('token') || '';
  }

  function upstreamHeaders() {
    return {
      Authorization: `Bearer ${readToken()}`,
      Version: API_VERSION,
      source: 'web',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Request-Id': crypto.randomUUID(),
      'X-Accel-Buffering': 'no',
      // 例：Sun Dec 20 2026 08:19:15 GMT+0800
      Timezone: new Date().toString().replace(/\s*\(.+\)$/, ''),
    };
  }

  async function createChat(model) {
    const res = await fetch('/api/v2/chats/new', {
      method: 'POST',
      headers: upstreamHeaders(),
      body: JSON.stringify({
        title: 'gateway',
        models: [model],
        chat_mode: CHAT_MODE,
        chat_type: CHAT_TYPE,
        timestamp: nowSec(),
        project_id: '',
      }),
    });
    const json = await res.json();
    if (!json || !json.success || !json.data || !json.data.id) {
      throw new Error(`创建会话失败：${JSON.stringify(json).slice(0, 200)}`);
    }
    return json.data.id;
  }

  /** 上游只接受单条 message，多轮已由网关折叠进 prompt */
  function chatRequestBody(chatId, prompt, model, thinking) {
    const now = nowSec();
    return {
      stream: true,
      version: '2.1',
      incremental_output: true,
      chatId,
      parentId: '',
      chat_id: chatId,
      chat_mode: CHAT_MODE,
      model,
      parent_id: null,
      messages: [{
        id: null,
        fid: crypto.randomUUID(),
        parentId: null,
        childrenIds: [],
        role: 'user',
        content: prompt,
        user_action: 'chat',
        files: [],
        timestamp: now,
        models: [model],
        model: '',
        chat_type: CHAT_TYPE,
        feature_config: {
          thinking_enabled: Boolean(thinking),
          output_schema: 'phase',
          research_mode: 'normal',
          auto_thinking: false,
          thinking_mode: thinking ? 'Thinking' : 'Fast',
          // 少了这一项上游不会返回 thinking_summary 帧
          ...(thinking ? { thinking_format: 'summary' } : {}),
          auto_search: false,
        },
        extra: { meta: { subChatType: CHAT_TYPE } },
        sub_chat_type: CHAT_TYPE,
        parent_id: null,
      }],
      timestamp: now,
    };
  }

  /* ─────────────────────── 网关通信 ─────────────────────── */

  async function postChunk(id, frames, done, error) {
    try {
      await fetch(`${GATEWAY}/page/chunk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, frames: frames || [], done: Boolean(done), error: error || null }),
      });
      stats.frames += (frames || []).length;
    } catch {
      stats.errors++;
    }
  }

  /* ─────────────────────── 任务执行 ─────────────────────── */

  async function runJob(job) {
    stats.jobs++;
    const { prompt, model, thinking } = job.payload;
    let buffer = '';
    let controller = null;

    try {
      const chatId = await createChat(model);
      controller = new AbortController();

      const res = await fetch(`/api/v2/chat/completions?chat_id=${chatId}`, {
        method: 'POST',
        headers: upstreamHeaders(),
        body: JSON.stringify(chatRequestBody(chatId, prompt, model, thinking)),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text();
        await postChunk(job.id, [], true, `HTTP ${res.status}：${text.slice(0, 200)}`);
        return;
      }
      if (!res.body) {
        await postChunk(job.id, [], true, '响应没有正文');
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let pending = [];
      let lastFlush = Date.now();

      while (running) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // SSE 以空行分帧
        let split;
        while ((split = buffer.indexOf('\n\n')) >= 0) {
          const raw = buffer.slice(0, split).trim();
          buffer = buffer.slice(split + 2);
          if (raw) pending.push(raw);
        }

        if (pending.length && Date.now() - lastFlush >= FLUSH_INTERVAL_MS) {
          await postChunk(job.id, pending, false);
          pending = [];
          lastFlush = Date.now();
        }
      }

      if (buffer.trim()) pending.push(buffer.trim());
      await postChunk(job.id, pending, true, null);
    } catch (err) {
      await postChunk(job.id, [], true, String((err && err.message) || err));
      log('任务失败', job.id, err);
    } finally {
      if (controller) try { controller.abort(); } catch { /* 已结束 */ }
    }
  }

  /* ─────────────────────── 主循环 ─────────────────────── */

  async function loop() {
    while (running) {
      try {
        stats.polls++;
        const res = await fetch(`${GATEWAY}/page/poll`, { method: 'GET' });

        if (res.status === 204) continue;              // 没有任务，网关长轮询超时
        if (!res.ok) { await sleep(RETRY_DELAY_MS); continue; }

        const job = await res.json();
        if (job && job.id) runJob(job);                // 不 await，允许多任务并发
      } catch {
        stats.errors++;                                // 网关没启动或已关闭
        await sleep(RETRY_DELAY_MS);
      }
    }
    log('已停止');
  }

  window.__qwenPage = {
    stop() { running = false; },
    stats: () => ({ ...stats, hasToken: Boolean(readToken()) }),
  };

  log('已接入网关', GATEWAY, readToken() ? '' : '（警告：未读到登录凭证）');
  loop();
})();
