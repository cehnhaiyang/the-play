/**
 * MV3 service worker：独立插件的运行中枢。
 *
 * 监听器全部在模块顶层同步注册 —— SW 空闲约 30 秒被回收后重新求值本文件，
 * 注册写在 await 之后会让重启后的事件没人听。
 *
 * 引擎与页面宿主放 SW（需要 chrome.tabs / cookies / debugger），长跑的模型
 * 请求放 offscreen 文档；引擎在跑时每 20 秒碰一次 chrome.storage 保活。
 * 面板以独立 popup 窗口打开 panel.html，脱离网页视口限制。
 */
import { AgentEngine } from '../engine/engine';
import type { EngineSnapshot, EngineStorage, ChatPort, SandboxPort } from '../domain/ports';
import type { PageStorageWritePayload, PanelEvent, PanelRequest, PanelResponse, TamperRulesPayload } from '../domain/messages';
import type { AiReply, AiUsage } from '../domain/types';
import { pageHost } from './page-host';
import { loadRules, saveRules } from './tamper';
import { loadConfig, saveConfig } from '../model/config';

const NATIVE_HOST = 'com.bagent.host';
const OFFSCREEN_PATH = 'offscreen.html';

const chromeStorage: EngineStorage = {
    load: async <T,>(key: string, fallback: T): Promise<T> => {
        const got = await chrome.storage.local.get(key);
        return key in got ? (got[key] as T) : fallback;
    },
    save: async (key, value) => { await chrome.storage.local.set({ [key]: value }); },
    remove: async (key) => { await chrome.storage.local.remove(key); },
};

/** 数据页签（规则/请求头/存储/JWT）的操作对象：最近聚焦的普通浏览器窗口的活动标签页 */
const resolveTabId = async (): Promise<number | null> => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: 'normal' });
    return typeof tab?.id === 'number' ? tab.id : null;
};

const requireTabId = async (): Promise<number> => {
    const id = await resolveTabId();
    if (id === null) throw new Error('没有可用的标签页（当前窗口没有活动页面）');
    return id;
};

const sandboxPort: SandboxPort = (request) => new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(NATIVE_HOST);
    const id = `sb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let settled = false;
    const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        port.disconnect();
        fn();
    };
    port.onMessage.addListener((message: { id?: string; ok?: boolean; result?: unknown; error?: string }) => {
        if (message?.id !== id) return;
        if (message.ok) finish(() => resolve(message.result as Awaited<ReturnType<SandboxPort>>));
        else finish(() => reject(new Error(message.error || '本机沙箱调用失败')));
    });
    port.onDisconnect.addListener(() => {
        const error = chrome.runtime.lastError?.message || '本机沙箱未连接，请先运行 bAgent/host/install.js';
        finish(() => reject(new Error(error)));
    });
    try {
        port.postMessage({ id, kind: 'sandbox', request });
    } catch (error) {
        finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
});

/* -------------------------------------------------------------------------- */
/* offscreen 模型调用端口                                                        */
/* -------------------------------------------------------------------------- */

const waiting = new Map<string, {
    onDelta: (delta: { content?: string; reasoning?: string }) => void;
    onUsage: (usage: AiUsage) => void;
    resolve: (reply: AiReply) => void;
    reject: (error: Error) => void;
}>();

const newRequestId = (): string =>
    `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

interface ChatResultMessage {
    target?: string;
    kind?: string;
    requestId?: string;
    error?: string;
    content?: string;
    reasoning?: string;
    reply?: AiReply;
    usage?: AiUsage;
}

chrome.runtime.onMessage.addListener((message: ChatResultMessage) => {
    if (message?.target !== 'panel-chat') return false;
    if (message.kind === 'ai-delta') {
        const entry = waiting.get(String(message.requestId));
        if (entry) entry.onDelta({ ...(message.content ? { content: message.content } : {}), ...(message.reasoning ? { reasoning: message.reasoning } : {}) });
        return false;
    }
    if (message.kind === 'ai-done') {
        const entry = waiting.get(String(message.requestId));
        if (!entry) return false;
        waiting.delete(String(message.requestId));
        if (message.error) {
            const error = new Error(message.error);
            if (/abort/i.test(message.error)) error.name = 'AbortError';
            entry.reject(error);
        } else {
            if (message.usage) entry.onUsage(message.usage);
            entry.resolve(message.reply || { content: '', toolCalls: [], finishReason: '' });
        }
        return false;
    }
    return false;
});

let offscreenCreating: Promise<void> | null = null;
const ensureOffscreen = async (): Promise<void> => {
    if (await chrome.offscreen.hasDocument()) return;
    if (offscreenCreating) return offscreenCreating;
    offscreenCreating = chrome.offscreen
        .createDocument({
            url: OFFSCREEN_PATH,
            reasons: ['WORKERS' as chrome.offscreen.Reason],
            justification: '在扩展页面里执行长时间的模型调用，避免 service worker 回收中断对话。',
        })
        .finally(() => { offscreenCreating = null; });
    return offscreenCreating;
};

const chatPort: ChatPort = {
    chat: async (options) => {
        await ensureOffscreen();
        const requestId = newRequestId();
        const reply = new Promise<AiReply>((resolve, reject) => {
            waiting.set(requestId, { onDelta: options.onDelta, onUsage: options.onUsage, resolve, reject });
        });
        const abortListener = (): void => {
            const entry = waiting.get(requestId);
            if (!entry) return;
            waiting.delete(requestId);
            void chrome.runtime.sendMessage({ target: 'offscreen-chat', kind: 'ai-cancel', requestId }).catch(() => undefined);
            const error = new Error('已停止');
            error.name = 'AbortError';
            entry.reject(error);
        };
        options.signal.addEventListener('abort', abortListener, { once: true });

        try {
            const config = await loadConfig();
            const res = await chrome.runtime.sendMessage({
                target: 'offscreen-chat',
                kind: 'ai-chat',
                requestId,
                config,
                system: options.system,
                messages: options.messages,
                temperature: options.temperature,
                maxTokens: options.maxTokens,
                reasoningEffort: options.reasoningEffort,
                tools: options.tools,
                toolChoice: options.toolChoice,
            });
            if (!res?.ok) {
                waiting.delete(requestId);
                throw new Error(res?.error || '模型调用未能开始');
            }
            return await reply;
        } finally {
            options.signal.removeEventListener('abort', abortListener);
            waiting.delete(requestId);
        }
    },
};

/* -------------------------------------------------------------------------- */
/* 引擎单例与广播                                                                */
/* -------------------------------------------------------------------------- */

let engineReady: Promise<AgentEngine> | null = null;
let running = false;
let keepAliveTimer: number | null = null;

const broadcast = (event: PanelEvent): void => {
    void chrome.runtime.sendMessage(event).catch(() => undefined);
};

const startKeepAlive = (): void => {
    if (keepAliveTimer !== null) return;
    keepAliveTimer = self.setInterval(() => {
        void chrome.storage.local.get('agent-keepalive').catch(() => undefined);
    }, 20000);
};

const stopKeepAlive = (): void => {
    if (keepAliveTimer === null) return;
    self.clearInterval(keepAliveTimer);
    keepAliveTimer = null;
};

const publish = (snapshot: EngineSnapshot): void => {
    const nowRunning = snapshot.status !== 'idle' || snapshot.compacting;
    if (nowRunning && !running) startKeepAlive();
    if (!nowRunning && running) stopKeepAlive();
    running = nowRunning;
    broadcast({ kind: 'snapshot', snapshot });
    void pageHost.target().then((tab) => broadcast({ kind: 'focus-changed', tab }));
};

const getEngine = async (): Promise<AgentEngine> => {
    if (engineReady) return engineReady;
    /*
     * 缓存的是「构造 + hydrate」的整个 Promise：并发调用方拿到同一个实例，
     * 不会出现第二个调用看到未 hydrate 的空快照。失败时清空，允许下次重试。
     */
    engineReady = (async () => {
        const created = new AgentEngine({
            host: pageHost,
            storage: chromeStorage,
            chat: chatPort,
            sandbox: sandboxPort,
            onDelta: (delta) => broadcast({ kind: 'delta', delta }),
            onSnapshot: publish,
        });
        await created.hydrate();
        return created;
    })().catch((error) => {
        engineReady = null;
        throw error;
    });
    return engineReady;
};

/* -------------------------------------------------------------------------- */
/* 面板消息路由                                                                   */
/* -------------------------------------------------------------------------- */

chrome.runtime.onMessage.addListener((message: PanelRequest, _sender, sendResponse) => {
    if (!message || typeof message.kind !== 'string') return false;
    if (![
        'get-state', 'action', 'config-get', 'config-set', 'focus-target',
        'tamper-get', 'tamper-set', 'sniffer-active-page', 'page-storage-read', 'page-storage-write',
    ].includes(message.kind)) return false;

    const handle = async (): Promise<PanelResponse> => {
        switch (message.kind) {
            case 'get-state': {
                const instance = await getEngine();
                return { ok: true, result: instance.snapshot() };
            }
            case 'action': {
                const instance = await getEngine();
                const actions = instance.snapshot().actions;
                const a = message.action;
                switch (a.type) {
                    case 'send': await actions.send(a.prompt); break;
                    case 'stop': actions.stop(); break;
                    case 'clear': actions.clear(); break;
                    case 'compact': await actions.compact(); break;
                    case 'set-compact-ratio': actions.setCompactRatio(a.ratio); break;
                    case 'remove-message': actions.removeMessage(a.id); break;
                    case 'revert-compaction': actions.revertCompaction(a.id); break;
                    case 'rewind': { const prompt = actions.rewindTo(a.id); return { ok: true, result: prompt }; }
                    case 'new-session': return { ok: true, result: await actions.newSession() };
                    case 'import-session': return { ok: true, result: await actions.importSession(a.markdown) };
                    case 'switch-session': return { ok: true, result: await actions.switchSession(a.id) };
                    case 'rename-session': actions.renameSession(a.id, a.title); break;
                    case 'delete-session': return { ok: true, result: await actions.deleteSession(a.id) };
                }
                return { ok: true };
            }
            case 'config-get':
                return { ok: true, result: await loadConfig() };
            case 'config-set': {
                const saved = await saveConfig(message.config);
                broadcast({ kind: 'config-changed', config: saved });
                return { ok: true, result: saved };
            }
            case 'focus-target': {
                const tab = await pageHost.target();
                if (tab) await chrome.tabs.update(tab.id, { active: true });
                return { ok: true, result: tab ?? null };
            }
            case 'tamper-get':
                return { ok: true, result: { rules: await loadRules() } };
            case 'tamper-set': {
                const current = await loadRules();
                const p: Partial<TamperRulesPayload> = message.rules;
                // 部分更新：只合并传了的类别，全量覆盖会把未传类别的规则清空
                const next: TamperRulesPayload = {
                    interceptRules: Array.isArray(p.interceptRules) ? p.interceptRules : current.interceptRules,
                    requestRules: Array.isArray(p.requestRules) ? p.requestRules : current.requestRules,
                    headerRules: Array.isArray(p.headerRules) ? p.headerRules : current.headerRules,
                };
                const { saved } = await saveRules(next, await requireTabId());
                return { ok: true, result: { rules: await loadRules(), saved } };
            }
            case 'sniffer-active-page': {
                const tabId = await resolveTabId();
                if (tabId === null) return { ok: true, result: { pageUrl: '', title: '' } };
                try {
                    const tab = await chrome.tabs.get(tabId);
                    return { ok: true, result: { pageUrl: tab.url || '', title: tab.title || '' } };
                } catch {
                    return { ok: true, result: { pageUrl: '', title: '' } };
                }
            }
            case 'page-storage-read': {
                const tabId = await requireTabId();
                // 三样各自 try：debugger 失败不应带走 cookie
                const [local, session, cookies] = await Promise.all([
                    pageHost.readWebStorage(tabId, 'local').catch(() => '{}'),
                    pageHost.readWebStorage(tabId, 'session').catch(() => '{}'),
                    pageHost.getCookies(tabId).catch(() => []),
                ]);
                let pageUrl = '';
                try {
                    pageUrl = (await chrome.tabs.get(tabId)).url || '';
                } catch { /* 标签页刚被关掉：存储已读到，地址留空 */ }
                return { ok: true, result: { local, session, cookies, pageUrl } };
            }
            case 'page-storage-write': {
                const tabId = await requireTabId();
                const p: PageStorageWritePayload = message.payload;
                if (p.area === 'cookie') {
                    if (!p.cookie) return { ok: true, result: { ok: false } };
                    if (p.value === null) {
                        return { ok: true, result: { ok: await pageHost.removeCookie(tabId, p.cookie.name) } };
                    }
                    return { ok: true, result: { ok: await pageHost.setCookie(tabId, { ...p.cookie, value: p.value }) } };
                }
                const ok = p.value === null
                    ? await pageHost.removeWebStorage(tabId, p.area, p.key)
                    : await pageHost.writeWebStorage(tabId, p.area, p.key, p.value);
                return { ok: true, result: { ok } };
            }
        }
    };

    void handle().then(sendResponse, (error: unknown) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
    });
    return true;
});

const PANEL_URL = chrome.runtime.getURL('panel.html');

const openPanelWindow = async (): Promise<void> => {
    const existingTabs = await chrome.tabs.query({ url: PANEL_URL });
    const existing = existingTabs.find((t) => typeof t.windowId === 'number');
    if (existing && typeof existing.windowId === 'number') {
        await chrome.windows.update(existing.windowId, { focused: true });
        return;
    }
    await chrome.windows.create({
        url: PANEL_URL,
        type: 'popup',
        width: 520,
        height: 760,
    });
};

chrome.action.onClicked.addListener(() => {
    void openPanelWindow().catch(() => undefined);
});
