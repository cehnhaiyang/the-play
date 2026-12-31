/**
 * OpenAI 兼容流式客户端，只服务 Agent 主循环。
 *
 * 只实现 Agent 依赖的协议不变量——tool_calls 的封装与按 index 拼接、
 * finish_reason、usage 回落估算、以及中止语义。
 */
import type { AiChatMessage, AiConfig, AiReply, AiToolCall, AiToolSpec, AiUsage } from '../domain/types';
import { estimatePromptTokens, estimateTokens } from '../engine/support/tokens';

export interface ChatRequest {
    config: AiConfig;
    system?: string;
    messages: AiChatMessage[];
    temperature?: number;
    maxTokens?: number;
    reasoningEffort?: AiConfig['reasoningEffort'];
    tools?: AiToolSpec[];
    toolChoice?: 'auto' | 'none' | 'required';
    signal: AbortSignal;
    onDelta: (delta: { content?: string; reasoning?: string }) => void;
    onUsage: (usage: AiUsage) => void;
}

class StreamUnsupportedError extends Error { }
const STREAM_FALLBACK_STATUSES = new Set([400, 404, 405, 415, 422, 501]);
const STREAM_USAGE_REJECTED = new Set<string>();

const normalizeBaseUrl = (url: string): string => (url || '').trim().replace(/\/+$/, '').toLowerCase();

const pickText = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
        return value.map((part) => (typeof part === 'string' ? part : (part as { text?: unknown })?.text || '')).join('');
    }
    return '';
};

/** 历史回放时 assistant.tool_calls 必须是协议形态，否则部分网关静默回空流 */
const toWireMessage = (message: AiChatMessage): Record<string, unknown> => {
    if (!message.tool_calls) return { ...message };
    return {
        ...message,
        tool_calls: message.tool_calls.map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: call.arguments },
        })),
    };
};

const toWireTool = (tool: AiToolSpec): Record<string, unknown> => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
});

interface ToolCallDraft { id: string; name: string; arguments: string }

/**
 * 按 index 而非 id 拼分片：实测流式下首片带 id/name，后续片只带 index 与 arguments。
 */
const mergeToolCallDelta = (drafts: ToolCallDraft[], raw: unknown): void => {
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const piece = item as { index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } };
        const at = typeof piece.index === 'number' && piece.index >= 0 ? piece.index : 0;
        while (drafts.length <= at) drafts.push({ id: '', name: '', arguments: '' });
        const draft = drafts[at];
        if (typeof piece.id === 'string' && piece.id) draft.id = piece.id;
        if (piece.function) {
            if (typeof piece.function.name === 'string' && piece.function.name) draft.name = piece.function.name;
            if (typeof piece.function.arguments === 'string') draft.arguments += piece.function.arguments;
        }
    }
};

const finalizeToolCalls = (drafts: ToolCallDraft[]): AiToolCall[] => drafts.flatMap((draft, at) => (
    draft.name ? [{
        id: draft.id || `call_${at}_${Math.random().toString(36).slice(2, 10)}`,
        name: draft.name,
        arguments: draft.arguments,
    }] : []
));

interface MeasuredUsage { promptTokens: number; completionTokens: number; totalTokens: number }

const pickUsage = (raw: unknown): MeasuredUsage | null => {
    if (!raw || typeof raw !== 'object') return null;
    const u = raw as { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
    const prompt = Number(u.prompt_tokens);
    const completion = Number(u.completion_tokens);
    if (!Number.isFinite(prompt) || !Number.isFinite(completion)) return null;
    const total = Number(u.total_tokens);
    return { promptTokens: prompt, completionTokens: completion, totalTokens: Number.isFinite(total) ? total : prompt + completion };
};

const extractErrorMessage = (status: number, body: string): string => {
    try {
        const parsed = JSON.parse(body);
        const detail = parsed?.error?.message || parsed?.message;
        if (typeof detail === 'string' && detail.trim()) return detail.trim();
    } catch { /* 非 JSON 正文直接返回原文 */ }
    return body.trim().slice(0, 300) || `HTTP ${status}`;
};

const request = async (payload: Record<string, unknown>, config: AiConfig, signal: AbortSignal): Promise<Response> => {
    try {
        return await fetch(`${config.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
            },
            body: JSON.stringify(payload),
            signal,
        });
    } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw error;
        if (error instanceof Error && error.name === 'AbortError') throw error;
        throw new Error(`无法连接 AI 服务（${config.baseUrl}）：${error instanceof Error ? error.message : String(error)}`);
    }
};

const parseWhole = (text: string): { reply: AiReply; usage: MeasuredUsage | null } => {
    let data: {
        choices?: { message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string }[];
        usage?: unknown;
    };
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error('AI 服务返回了无法解析的内容，请确认接口地址指向 OpenAI 兼容服务。');
    }
    const choice = data?.choices?.[0];
    const drafts: ToolCallDraft[] = [];
    mergeToolCallDelta(drafts, choice?.message?.tool_calls);
    return {
        reply: {
            content: pickText(choice?.message?.content),
            toolCalls: finalizeToolCalls(drafts),
            finishReason: choice?.finish_reason || '',
        },
        usage: pickUsage(data?.usage),
    };
};

const sendStreaming = async (
    payload: Record<string, unknown>, config: AiConfig,
    onDelta: ChatRequest['onDelta'], signal: AbortSignal,
): Promise<{ reply: AiReply; usage: MeasuredUsage | null }> => {
    const response = await request(payload, config, signal);
    if (!response.ok) {
        const body = await response.text();
        if (STREAM_FALLBACK_STATUSES.has(response.status)) throw new StreamUnsupportedError();
        throw new Error(`AI 服务返回错误：${extractErrorMessage(response.status, body)}`);
    }
    // 服务商忽略 stream 参数时照常回整包 JSON，不当失败
    if (!response.headers.get('content-type')?.includes('event-stream') || !response.body) {
        return parseWhole(await response.text());
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let finishReason = '';
    let usage: MeasuredUsage | null = null;
    let finished = false;
    const drafts: ToolCallDraft[] = [];

    const handleLine = (line: string): void => {
        if (!line.startsWith('data:')) return;
        const data = line.slice(5).trim();
        if (!data) return;
        if (data === '[DONE]') { finished = true; return; }
        let parsed: {
            choices?: { delta?: Record<string, unknown>; finish_reason?: string | null }[];
            usage?: unknown;
        };
        try { parsed = JSON.parse(data); } catch { return; }

        // usage 块常与空 choices 同到，必须在取 delta 之前接住
        const chunkUsage = pickUsage(parsed?.usage);
        if (chunkUsage) usage = chunkUsage;

        const choice = parsed?.choices?.[0];
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        const delta = choice?.delta;
        if (!delta) return;

        mergeToolCallDelta(drafts, delta.tool_calls);
        const piece = pickText(delta.content);
        const think = pickText(delta.reasoning_content) || pickText(delta.reasoning);
        if (piece) { content += piece; onDelta({ content: piece }); }
        if (think) onDelta({ reasoning: think });
    };

    try {
        while (!finished) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let newline = buffer.indexOf('\n');
            while (newline >= 0) {
                const line = buffer.slice(0, newline).replace(/\r$/, '');
                buffer = buffer.slice(newline + 1);
                newline = buffer.indexOf('\n');
                handleLine(line);
                if (finished) break;
            }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
            for (const line of buffer.split('\n')) {
                handleLine(line.replace(/\r$/, ''));
                if (finished) break;
            }
        }
    } finally {
        try { await reader.cancel(); } catch { /* 连接已关闭 */ }
    }

    return { reply: { content, toolCalls: finalizeToolCalls(drafts), finishReason }, usage };
};

export const chat = async (options: ChatRequest): Promise<AiReply> => {
    const { config } = options;
    const messages: AiChatMessage[] = options.system
        ? [{ role: 'system', content: options.system }, ...options.messages]
        : options.messages;

    const payload: Record<string, unknown> = { model: config.model, messages: messages.map(toWireMessage) };
    if (config.reasoningEffort) payload.reasoning_effort = config.reasoningEffort;
    if (typeof options.temperature === 'number') payload.temperature = options.temperature;
    if (typeof options.maxTokens === 'number') payload.max_tokens = options.maxTokens;
    if (options.tools?.length) {
        payload.tools = options.tools.map(toWireTool);
        payload.tool_choice = options.toolChoice || 'auto';
    }

    let result: { reply: AiReply; usage: MeasuredUsage | null };
    const base = normalizeBaseUrl(config.baseUrl);

    /** 不带 stream 的普通流式；连 stream 都不认的服务商最终回落到一次性请求 */
    const tryPlainStream = async (): Promise<{ reply: AiReply; usage: MeasuredUsage | null }> => {
        try {
            return await sendStreaming({ ...payload, stream: true }, config, options.onDelta, options.signal);
        } catch (error) {
            if (!(error instanceof StreamUnsupportedError)) throw error;
            const response = await request(payload, config, options.signal);
            const text = await response.text();
            if (!response.ok) throw new Error(`AI 服务返回错误：${extractErrorMessage(response.status, text)}`);
            const whole = parseWhole(text);
            if (whole.reply.content) options.onDelta({ content: whole.reply.content });
            return whole;
        }
    };

    if (!STREAM_USAGE_REJECTED.has(base)) {
        try {
            result = await sendStreaming(
                { ...payload, stream: true, stream_options: { include_usage: true } },
                config, options.onDelta, options.signal,
            );
        } catch (error) {
            if (!(error instanceof StreamUnsupportedError)) throw error;
            STREAM_USAGE_REJECTED.add(base);
            result = await tryPlainStream();
        }
    } else {
        result = await tryPlainStream();
    }

    if (result.usage) {
        options.onUsage({ ...result.usage, estimated: false });
    } else {
        const promptTokens = estimatePromptTokens(messages);
        const completionTokens = estimateTokens(result.reply.content);
        options.onUsage({ promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true });
    }
    return result.reply;
};
