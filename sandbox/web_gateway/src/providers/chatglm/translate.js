'use strict';

/**
 * OpenAI 协议 ⇄ 智谱清言上游协议 的转换
 *
 * 请求方向：
 *   OpenAI 的 messages[] 不能直接透传（上游只认最后一条 user 消息），
 *   所以这里拆成两件事：
 *     · 会话复用 —— 交给 SessionStore（用历史指纹找 conversation_id）
 *     · 首次进入 —— 把 system + 历史拼成一段「上下文记录」贴到 prompt 前面
 *
 * 响应方向：
 *   上游的增量帧 → OpenAI 的 chat.completion.chunk
 *   上游的 think 内容 → delta.reasoning_content（默认开启，见 config.upstream.includeReasoning）
 *
 * 上游端点：/chatglm/agent-api/chat/stream（见 upstream.js 顶部说明）
 */

const CHAT_MODE = 'main_chat';

/** 把 OpenAI 的 content（可能是字符串或分段数组）拍平成纯文本 */
function flattenContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object') {
        if (typeof part.text === 'string') return part.text;
        if (typeof part.content === 'string') return part.content;
        if (part.type === 'image_url') return '';        // 上游这条链路不支持多模态输入
      }
      return '';
    }).join('');
  }
  if (content === null || content === undefined) return '';
  return String(content);
}

/** 规整客户端传来的 messages */
function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(m => m && typeof m === 'object')
    .map(m => ({ role: String(m.role || 'user'), content: flattenContent(m.content) }))
    .filter(m => m.content.length > 0 || m.role === 'assistant');
}

/** 把 system 消息拼成前缀 */
function systemPrefix(messages) {
  const systems = messages.filter(m => m.role === 'system').map(m => m.content.trim()).filter(Boolean);
  if (!systems.length) return '';
  return `${systems.join('\n\n')}\n\n`;
}

/** 把历史消息渲染成一段可读的上下文记录 */
function renderHistory(messages) {
  const lines = messages.map(m => {
    const who = m.role === 'user' ? '用户' : (m.role === 'assistant' ? '助手' : m.role);
    return `${who}：${m.content}`;
  });
  return [
    '以下是本次会话之前的历史记录（供参考）：',
    ...lines,
    '',
    '请基于以上历史，回答用户最新的问题：',
    '',
  ].join('\n');
}

/**
 * 组装发往上游的请求体。
 *
 * @param {object} args
 *   - messages      规整后的 OpenAI messages
 *   - conversation  复用的 conversation_id（空字符串表示新会话）
 *   - model         上游模型 id
 *   - reasoningEffort  'low' | 'high' | 'max'
 *   - assistantId   上游 assistant_id
 *   - networkSearch 是否开启联网
 *   - injectSystem / injectHistory  开关
 * @returns {{payload: object, prompt: string, injected: boolean, latestUser: string}}
 */
function buildUpstreamPayload(args) {
  const {
    messages,
    conversation = '',
    model,
    reasoningEffort = 'high',
    assistantId,
    networkSearch = false,
    injectSystem = true,
    injectHistory = true,
  } = args;

  const withoutSystem = messages.filter(m => m.role !== 'system');
  const lastIndex = withoutSystem.length - 1;
  const latest = withoutSystem[lastIndex] || { role: 'user', content: '' };
  const history = withoutSystem.slice(0, lastIndex);

  let prompt = latest.content;
  let injected = false;

  if (history.length) {
    if (conversation && injectHistory === false) {
      // 显式关闭历史注入：完全依赖上游 conversation_id 的上下文
    } else if (!conversation && injectHistory) {
      // 新会话：上游没有上下文，只能把历史贴进 prompt（实测有效）
      prompt = renderHistory(history) + prompt;
      injected = true;
    }
    // conversation 命中时什么都不做：上游自己维护上下文
  }

  if (injectSystem) {
    const sys = systemPrefix(messages);
    if (sys) prompt = sys + prompt;
  }

  const payload = {
    assistant_id: String(assistantId || ''),
    conversation_id: conversation || '',
    chat_type: 'user_chat',
    meta_data: {
      cogview: { rm_label_watermark: false },
      is_test: false,
      input_question_type: 'xxxx',
      channel: '',
      chat_mode: CHAT_MODE,
      reasoning_effort: reasoningEffort,
      selected_model: model,
      is_networking: !!networkSearch,
      platform: 'pc',
    },
    messages: [
      { role: 'user', content: [{ type: 'text', text: prompt }] },
    ],
  };

  return { payload, prompt, injected, latestUser: latest.content };
}

/** OpenAI 风格 id */
function completionId(prefix = 'chatcmpl') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 构造一个 SSE chunk。
 */
function makeChunk({
  id,
  model,
  created,
  delta = {},
  finishReason = null,
}) {
  return {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: finishReason,
      },
    ],
  };
}

/** 把一段文本渲染成标准 SSE 行 */
function sseLine(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

/** 构造非流式响应 */
function makeCompletion({ id, model, created, content, reasoning = '', usage, finishReason = 'stop' }) {
  const message = { role: 'assistant', content };
  if (reasoning) message.reasoning_content = reasoning;
  return {
    id,
    object: 'chat.completion',
    created,
    model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage,
  };
}

/** OpenAI /v1/models 的响应骨架 */
function makeModelsResponse(models) {
  return {
    object: 'list',
    data: models.map(m => ({
      id: m.id,
      object: 'model',
      created: 0,
      owned_by: 'zhipu-chatglm',
      permission: [],
      root: m.id,
      parent: null,
    })),
  };
}

module.exports = {
  CHAT_MODE,
  flattenContent,
  normalizeMessages,
  systemPrefix,
  renderHistory,
  buildUpstreamPayload,
  completionId,
  makeChunk,
  makeCompletion,
  makeModelsResponse,
  sseLine,
};
