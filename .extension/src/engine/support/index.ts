/** 引擎与 UI 辅助纯函数的统一入口，避免外部深引 support 内部文件。 */
export { AGENT_SESSION_TITLE_MAX, agentSessionTitle, buildAgentSessionMarkdown, parseAgentSessionMarkdown, exportAgentSession } from './agent-export';
export { generateId } from './ids';
export { buildCookieKeys, buildCookieData, findCookieByKey } from './cookies';
export { decodeJwt, pickJwtCandidates, rewriteJwtPayload } from './jwt';
export { collectDroppedRules, isFieldRuleDropped, isHeaderRuleDropped, ruleTargetKey } from './tamper-rules';
export { estimateTokens, estimatePromptTokens } from './tokens';
export { loadStr, saveStr } from './storage';
