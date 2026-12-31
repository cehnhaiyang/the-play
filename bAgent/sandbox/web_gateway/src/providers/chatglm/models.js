'use strict';

/**
 * 智谱清言模型名解析：`glm-5.4` / `glm-5.4-fast` / `glm-5.4-deep` / 任意别名
 *
 * 模型名后缀 → reasoning_effort（前端 bundle 里的规则）
 *   fast  → low
 *   think → high
 *   deep  → max
 */

const EFFORT_SUFFIX = {
  fast: 'low',
  think: 'high',
  thinking: 'high',
  deep: 'max',
  max: 'max',
};

/** OpenAI 风格的 reasoning_effort → 上游取值 */
const EFFORT_REQUEST = {
  minimal: 'low',
  low: 'low',
  medium: 'high',
  high: 'high',
  max: 'max',
};

/**
 * @param {string} rawId 客户端传来的模型名
 * @param {object} config 完整配置（用 config.chatglm）
 * @param {string} [requestEffort] 请求里的 reasoning_effort
 */
function resolveModel(rawId, config, requestEffort) {
  const glm = config.chatglm;
  const list = (glm.models || []).map(String);
  const raw = String(rawId || '').trim().toLowerCase();

  let known = null;
  for (const id of [...list].sort((a, b) => b.length - a.length)) {
    const low = id.toLowerCase();
    if (raw === low || raw.startsWith(`${low}-`) || raw.startsWith(`${low}:`)) { known = id; break; }
  }

  let effort = null;
  if (known) {
    const rest = raw.slice(known.length).replace(/^[-:]/, '');
    if (rest && EFFORT_SUFFIX[rest]) effort = EFFORT_SUFFIX[rest];
  }

  const fromRequest = requestEffort ? EFFORT_REQUEST[String(requestEffort).toLowerCase()] : null;
  const model = known || glm.upstream.defaultModel;

  return {
    requested: rawId || null,
    model,
    upstreamModel: model,
    reasoningEffort: fromRequest || effort || glm.upstream.defaultReasoningEffort,
    known: !!known,
  };
}

function hasModel(rawId, config) {
  const list = (config.chatglm.models || []).map((m) => String(m).toLowerCase());
  const raw = String(rawId || '').trim().toLowerCase();
  if (!raw) return false;
  return list.some((id) => raw === id || raw.startsWith(`${id}-`) || raw.startsWith(`${id}:`));
}

module.exports = { EFFORT_SUFFIX, EFFORT_REQUEST, resolveModel, hasModel };
