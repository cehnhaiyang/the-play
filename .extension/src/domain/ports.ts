/**
 * 引擎与外部世界的端口契约。
 *
 * 所有 chrome.*、native messaging 与 React 都留在这些端口的实现侧，
 * 引擎主循环只认识下面的接口；替换宿主或做无浏览器测试都不必改引擎。
 */
import type {
    AgentCompaction,
    AgentMessage,
    AgentRunStatus,
    AgentSessionMeta,
    AgentUsage,
    AiChatMessage,
    AiReply,
    AiToolSpec,
    AiUsage,
    CookieItem,
    HeaderRule,
    ReasoningEffort,
    SandboxRequest,
    SandboxResult,
    TamperRule,
} from './types';

/** 模型指定的页面目标：tabId 是唯一键，URL 是给模型看的 */
export interface AgentTab {
    id: number;
    url: string;
}

export interface AgentHost {
    /** 当前目标页面；未 focus 过或标签页已关返回 null，不回落到活动标签页 */
    target: () => Promise<AgentTab | null>;
    /** 打开或强制刷新目标标签页，不激活标签页；返回最终地址与就绪状态 */
    focus: (url: string) => Promise<{ id: number; url: string; loaded: boolean }>;
    /** 在页面主世界执行代码，失败也以 {"__agentError": ...} 作为观察值返回 */
    evaluate: (tabId: number, code: string) => Promise<string>;
    readWebStorage: (tabId: number, area: 'local' | 'session') => Promise<string>;
    writeWebStorage: (tabId: number, area: 'local' | 'session', key: string, value: string) => Promise<boolean>;
    removeWebStorage: (tabId: number, area: 'local' | 'session', key: string) => Promise<boolean>;
    getCookies: (tabId: number) => Promise<CookieItem[]>;
    setCookie: (tabId: number, cookie: CookieItem) => Promise<boolean>;
    removeCookie: (tabId: number, name: string) => Promise<boolean>;
    tamper: {
        rules: () => Promise<{
            interceptRules: TamperRule[];
            requestRules: TamperRule[];
            headerRules: HeaderRule[];
        }>;
        /** 改内存并注入当前页面，不落盘；返回是否真正装上钩子 */
        applyRules: (intercept: TamperRule[], request: TamperRule[], headers: HeaderRule[]) => Promise<boolean>;
    };
}

export interface EngineStorage {
    load: <T>(key: string, fallback: T) => Promise<T>;
    save: (key: string, value: unknown) => Promise<void>;
    remove: (key: string) => Promise<void>;
}

export interface ChatPort {
    chat: (options: {
        system?: string;
        messages: AiChatMessage[];
        temperature?: number;
        maxTokens?: number;
        reasoningEffort?: ReasoningEffort;
        tools?: AiToolSpec[];
        toolChoice?: 'auto' | 'none' | 'required';
        signal: AbortSignal;
        onDelta: (delta: { content?: string; reasoning?: string }) => void;
        onUsage: (usage: AiUsage) => void;
    }) => Promise<AiReply>;
}

export type SandboxPort = (request: SandboxRequest) => Promise<SandboxResult>;

export interface AgentState {
    messages: AgentMessage[];
    sessions: AgentSessionMeta[];
    activeSessionId: string;
    status: AgentRunStatus;
    error: string;
    canEdit: boolean;
    usage: AgentUsage;
    contextFull: boolean;
    canCompact: boolean;
    compacting: boolean;
    compactRatio: number;
    actions: {
        send: (prompt: string) => Promise<void>;
        stop: () => void;
        clear: () => void;
        newSession: () => Promise<boolean>;
        importSession: (markdown: string) => Promise<boolean>;
        switchSession: (id: string) => Promise<boolean>;
        renameSession: (id: string, title: string) => void;
        deleteSession: (id: string) => Promise<boolean>;
        removeMessage: (id: string) => void;
        revertCompaction: (id: string) => void;
        rewindTo: (id: string) => string;
        compact: () => Promise<AgentCompaction | null>;
        setCompactRatio: (ratio: number) => void;
    };
}

export interface EngineSnapshot extends AgentState {
    revision: number;
}

export interface EngineOptions {
    host: AgentHost;
    storage: EngineStorage;
    chat: ChatPort;
    sandbox: SandboxPort;
    onDelta: (delta: { content?: string; reasoning?: string }) => void;
    onSnapshot: (snapshot: EngineSnapshot) => void;
}
