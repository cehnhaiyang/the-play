/**
 * offscreen 文档：长跑模型调用。
 *
 * 一次流式补全可能持续几分钟，而 MV3 service worker 空闲约 30 秒就被回收；
 * offscreen 文档的生命周期跟扩展走，也不受目标页面 CSP 约束。
 * 增量与终局以广播形式发给 SW（sendMessage 的响应通道只能回一个终值）。
 */
import { chat } from '../model/client';
import type { AiChatMessage, AiConfig, AiReply, AiToolSpec, AiUsage, ReasoningEffort } from '../domain/types';

const CHAT_TIMEOUT_MS = 10 * 60 * 1000;

interface Pending { controller: AbortController; timer: number }
const pending = new Map<string, Pending>();

const notify = (event: Record<string, unknown>): void => {
    void chrome.runtime.sendMessage(event).catch(() => undefined);
};

interface OffscreenChatRequest {
    target?: string;
    kind?: string;
    requestId?: string;
    error?: string;
    /** 配置由 SW 读好随请求带进来：offscreen 文档没有 chrome.storage */
    config?: AiConfig;
    system?: string;
    messages?: AiChatMessage[];
    temperature?: number;
    maxTokens?: number;
    reasoningEffort?: ReasoningEffort;
    tools?: AiToolSpec[];
    toolChoice?: 'auto' | 'none' | 'required';
}

chrome.runtime.onMessage.addListener((message: OffscreenChatRequest, _sender, sendResponse) => {
    if (message?.target !== 'offscreen-chat') return false;

    if (message.kind === 'ai-cancel') {
        const entry = pending.get(String(message.requestId));
        if (entry) {
            self.clearTimeout(entry.timer);
            entry.controller.abort();
            pending.delete(String(message.requestId));
        }
        sendResponse({ ok: true });
        return false;
    }

    if (message.kind !== 'ai-chat') return false;
    const requestId = String(message.requestId);
    const controller = new AbortController();
    const timer = self.setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS);
    pending.set(requestId, { controller, timer });

    const run = async (): Promise<void> => {
        try {
            const config = message.config;
            if (!config) throw new Error('缺少模型配置：请确认已保存服务商配置');
            let usage: AiUsage | undefined;
            const reply: AiReply = await chat({
                config,
                system: message.system,
                messages: message.messages || [],
                temperature: message.temperature,
                maxTokens: message.maxTokens,
                reasoningEffort: message.reasoningEffort,
                tools: message.tools,
                toolChoice: message.toolChoice,
                signal: controller.signal,
                onDelta: (delta) => notify({ target: 'panel-chat', kind: 'ai-delta', requestId, ...delta }),
                onUsage: (u) => { usage = u; },
            });
            notify({ target: 'panel-chat', kind: 'ai-done', requestId, reply, ...(usage ? { usage } : {}) });
        } catch (error) {
            // 失败也要推终局，否则界面永远停在"正在思考"
            notify({
                target: 'panel-chat', kind: 'ai-done', requestId,
                error: error instanceof Error ? error.message : String(error),
            });
        } finally {
            self.clearTimeout(timer);
            pending.delete(requestId);
        }
    };

    void run();
    sendResponse({ ok: true });
    return false;
});
