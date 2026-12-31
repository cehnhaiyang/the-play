/**
 * 独立插件的领域契约。
 *
 * 模型协议消息（AiChatMessage）与界面记录（AgentMessage）刻意分开：
 * 前者只含模型能看到的四种角色与 tool_calls 配对，后者带脚本、观察结果、
 * 用量与中文提示，由 buildTranscript 单向投影成前者。
 */

export type ReasoningEffort = 'low' | 'high' | 'max';

/** 服务商与模型配置，由面板设置页写入 chrome.storage.local */
export interface AiConfig {
    baseUrl: string;
    apiKey: string;
    model: string;
    reasoningEffort?: ReasoningEffort;
}

export interface AiToolCall {
    id: string;
    name: string;
    arguments: string;
}

export interface AiToolSpec {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

export interface AiReply {
    content: string;
    toolCalls: AiToolCall[];
    finishReason: string;
}

export interface AiChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    tool_calls?: AiToolCall[];
    tool_call_id?: string;
}

export interface AiUsage {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimated: boolean;
}

export type AgentToolName = 'js' | 'focus' | 'tamper' | 'storage' | 'tokens' | 'sandbox';

export const SANDBOX_ACTIONS = ['list', 'read', 'write', 'delete', 'edit', 'lines', 'checkjs', 'node'] as const;
export type SandboxAction = typeof SANDBOX_ACTIONS[number];
export const SANDBOX_NODE_TIMEOUT_DEFAULT_MS = 60000;
export const SANDBOX_NODE_TIMEOUT_MAX_MS = 300000;

/** 作用范围恒为沙箱根；..、绝对路径、盘符由 host 侧拒绝 */
export interface SandboxRequest {
    action: SandboxAction;
    path?: string;
    content?: string;
    old?: string;
    new?: string;
    start?: number;
    end?: number;
    timeout?: number;
}

/** error 非空即失败；node 的非零退出码不是 error，结果在 output 里 */
export interface SandboxResult {
    error?: string;
    entries?: { name: string; dir: boolean; size: number }[];
    content?: string;
    bytes?: number;
    deleted?: string;
    replaced?: number;
    valid?: boolean;
    output?: string;
    exitCode?: number;
    timedOut?: boolean;
}

export interface CookieItem {
    name: string;
    value: string;
    domain?: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    session?: boolean;
    expirationDate?: number;
    sameSite?: string;
}

export interface TamperRule {
    id?: string;
    enabled: boolean;
    urlPattern: string;
    jsonPath: string;
    newValue: string;
}

export interface HeaderRule {
    id?: string;
    enabled: boolean;
    urlPattern: string;
    headerName: string;
    headerValue: string;
}

export interface DecodedJwt {
    header: unknown;
    payload: unknown;
}

export interface DroppedRule {
    group: 'intercept' | 'request' | 'headers';
    index: number;
    reason: string;
}

export interface AgentCompaction {
    summary: string;
    upTo: string;
    at: number;
    coveredMessages: number;
    beforeTokens: number;
    afterTokens: number;
    overBudget: boolean;
}

/**
 * 界面记录。role: 'notice' 是用户-only 的中文提示，buildTranscript 直接跳过，
 * 不转换成任何模型角色，也不拼接前缀。
 */
export interface AgentMessage {
    id: string;
    role: 'user' | 'assistant' | 'tool' | 'notice';
    content: string;
    reasoning?: string;
    tool?: AgentToolName;
    label?: string;
    callId?: string;
    callArgs?: string;
    script?: string;
    ok?: boolean;
    result?: string;
    usage?: AiUsage;
    compaction?: AgentCompaction;
    at: number;
}

export interface AgentSessionMeta {
    id: string;
    title: string;
    autoTitle: string;
    createdAt: number;
    messageCount: number;
}

export type AgentRunStatus = 'idle' | 'thinking' | 'acting';

export interface AgentUsage {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    calls: number;
    estimatedCalls: number;
    contextTokens: number;
}

export interface AgentExportOptions {
    includeReasoning?: boolean;
    at?: number;
}
