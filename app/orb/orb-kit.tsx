/// <reference types="vite/client" />

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type {
    AgentState,
    DownloadCapabilities,
    DownloadMediaParams,
    DownloadMediaResult,
    ElectronAPI,
    MediaDownloadProgress,
    MediaSourceChannel,
    MediaType,
    PlayMediaItem,
} from '../../shared/meta';
import { requiresFfmpeg } from '../../shared/core';
import './orb.css';

/**
 * 两个球共用的东西：窗口接口、桥客户端、图标、外壳。
 *
 * ## 为什么挤在一个文件里
 *
 * `app/orb` 只保留两个球各自的入口（`agent.html` / `agent.tsx` 与
 * `sniff.html` / `sniff.tsx`）加上这一个共用文件。下面四块**两个球都要用**，
 * 拆成四个文件等于把目录又摊回去，而复制进两个入口是两个球各存一份 ——
 * 桥的错误处理、外壳的拖动逻辑改一处漏一处，正是最不该有的重复。
 *
 * 四块的职责互不重叠，按出现顺序读即可：接口声明 → 桥 → 图标 → 外壳。
 *
 * ## 这里不放的东西
 *
 * 只有单个球用的东西不进这里：纯展示的格式化（`formatTokens`、来源角标文案）
 * 跟着各自的消费方留在入口里。判据是"是不是与插件/主进程的 IO"，
 * 是 IO 才留下 —— 那部分两个球的用法完全一样。
 */

/* ========================================================================== */
/* 窗口接口                                                                    */
/* ========================================================================== */

/**
 * 球窗口暴露的接口。定义在 `app/main/orb-preload.js`。
 *
 * 声明在渲染层而不是共享类型里：这是**窗口自己的**契约，
 * 主窗口的渲染层没有它（`electronAPI` 也没有球那几个方法），
 * 混进 shared/meta 会让"谁能调什么"变得看不出来。
 *
 * 必须是 `declare global`：模块里的 `interface Window` 只是本模块的局部类型 ——
 * 加不上全局的 `window.orbApi`，于是每个调用点都报"属性不存在"。
 */
declare global {
    interface OrbApi {
        /** 是哪个球 */
        id: string;

        dragStart: (point: { x: number; y: number }) => void;
        dragMove: (point: { x: number; y: number }) => void;
        dragEnd: () => void;

        /*
         * 面板缩放。与拖动同一套：渲染层只报**屏幕坐标**，窗口尺寸怎么算是
         * 主进程的事（最小尺寸、工作区上限都在那边，见 app/main/orbs.js）。
         * 渲染层自己算尺寸的话，那两条约束就得分叉成两份。
         */
        resizeStart: (point: { x: number; y: number }) => void;
        resizeMove: (point: { x: number; y: number }) => void;
        resizeEnd: () => void;

        setOpen: (open: boolean) => void;
        onLayout: (callback: (payload: { open: boolean; ballSize: number }) => void) => () => void;

        /** 窗口的真实状态。自检用，界面上不用 */
        windowInfo: () => Promise<{
            id: string;
            bounds: { x: number; y: number; width: number; height: number };
            open: boolean;
            /** 展开态的目标尺寸（用户拖出来的那个），与 bounds 不一定相等 */
            panel: { w: number; h: number };
            isAlwaysOnTop: boolean;
            isResizable: boolean;
            isMovable: boolean;
            isVisible: boolean;
            isDestroyed: boolean;
        } | null>;

        /** 调一个桥端点，返回插件给的结果 */
        bridge: <T = unknown>(method: string, params?: unknown) => Promise<{ ok: boolean; result?: T; error?: string }>;
        bridgeStatus: () => Promise<{ connected: boolean }>;
        /** 桥的连接状态变化。返回取消订阅的函数 */
        onBridgeStatus: (callback: (payload: { connected: boolean }) => void) => () => void;
        onEvent: (callback: (payload: { event: string; payload: unknown }) => void) => () => void;

        /*
         * 应用侧下载。**不过桥** —— ffmpeg 与文件系统在应用这一侧。
         * 球同时握着插件与主进程两条路，所以"直链走浏览器、流媒体走应用"
         * 这个分岔在球里判（见下面的 downloadMedia）。
         */
        downloadMedia: (payload: DownloadMediaParams) => Promise<DownloadMediaResult>;
        cancelMediaDownload: (url: string) => Promise<boolean>;
        getDownloadCapabilities: () => Promise<DownloadCapabilities>;
        /** 流媒体下载进度。返回取消订阅的函数 */
        onMediaDownloadProgress: (callback: (progress: MediaDownloadProgress) => void) => () => void;

        /*
         * 推给应用播放器。**单向** —— 球窗口里没有播放器，播放列表长在主窗口。
         * 返回实际送达的条数：主窗口没开时是 0，球据此提示用户而不是假装成功。
         */
        pushToPlayer: (items: PlayMediaItem[]) => Promise<{ sent: number; error?: string }>;
    }

    interface Window {
        orbApi?: OrbApi;
        /** preload 注入的 Electron 桥。球的下载与进度走它，见上面那段 */
        electronAPI?: ElectronAPI;
    }
}

/* ========================================================================== */
/* 桥客户端                                                                    */
/* ========================================================================== */

/**
 * ## 球与插件之间隔着三层
 *
 *     球（渲染层） → preload → 主进程 → host.js → 插件 SW
 *
 * 这一段只关心最上面那一跳：把 `window.orbApi.bridge()` 包成一个会抛错的
 * async 调用，并处理"插件没连上"这个必须显示给用户的失败。
 *
 * ## 为什么失败要抛而不是返回 null
 *
 * 球上每一处失败都得让用户看见 —— "插件未连接"与"这条请求失败了"是两件事，
 * 而返回 null 会把两者都变成"界面上什么都没有"，用户无从判断该去开浏览器
 * 还是该重试。抛出去，由界面决定怎么显示。
 */

/** 一条嗅探结果。与插件的 SniffedMedia 同形 */
export interface SniffedMedia {
    url: string;
    title: string;
    type: string;
    ext: string;
    source: MediaSourceChannel;
    referer?: string;
    pageUrl?: string;
    /**
     * 这条资源被哪些浏览器标签页请求过。
     *
     * 是数组而不是单个 id：同一个地址可能被两个标签页请求（同一个视频站开
     * 两个页、或共用的 CDN 资源），只记第一个会让"切到另一个标签页就看不到它"。
     *
     * 空数组表示"不属于任何标签页"（Service Worker 发起的请求、或旧版本
     * 落盘的条目）—— 那种只在「全部」下出现，不冒充某一个标签页。
     */
    tabIds?: number[];
    foundAt: number;
}

/** 浏览器里的一个标签页。与插件的 BrowserTab 同形 */
export interface BrowserTab {
    id: number;
    url: string;
    title: string;
    active: boolean;
    windowId: number;
}

/** 插件推来的事件名。与 extension/src/background 里 emitBridgeEvent 的取值一一对应 */
export type BridgeEventName = 'sniffed-media' | 'tabs-changed' | 'agent-snapshot' | 'agent-delta';

/** 引擎快照过桥后的形状。`actions` 是函数，JSON 序列化时被丢掉 —— 见下 */
export type EngineSnapshot = Omit<AgentState, 'actions'> & { revision: number };

/**
 * 球对引擎发起的一次动作。形状与插件的 `AgentAction` 逐条对齐。
 *
 * 这里**再声明一份**而不是从插件 import：球与插件是两个独立的构建产物
 * （插件由 `extension/vite.config.mts` 构建，球由根 `vite.config` 构建），
 * 一个 import 另一个会把对方的整个依赖图拖进来。而 `test/manifest.test.js`
 * 会比对两边的事件名，`agent-action` 的分支由插件的穷尽检查兜住 ——
 * 漏一条在那里是类型错误，不是运行时的静默 undefined。
 */
export type AgentAction =
    | { type: 'send'; prompt: string }
    | { type: 'stop' }
    | { type: 'clear' }
    | { type: 'compact' }
    | { type: 'set-compact-ratio'; ratio: number }
    | { type: 'remove-message'; id: string }
    | { type: 'revert-compaction'; id: string }
    | { type: 'rewind'; id: string }
    | { type: 'new-session' }
    | { type: 'import-session'; markdown: string }
    | { type: 'switch-session'; id: string }
    | { type: 'rename-session'; id: string; title: string }
    | { type: 'delete-session'; id: string };

const api = () => {
    const orb = window.orbApi;
    if (!orb) {
        // preload 没加载。这不是"用户没开插件"，是打包/路径出了问题，
        // 所以错误信息要指出来，而不是笼统说一句失败
        throw new Error('orbApi 不存在：preload 没有加载，球无法与主进程通信。');
    }
    return orb;
};

/**
 * 调一个桥端点。
 *
 * `method` 是 `BridgeEndpointName`。**不做方法名白名单** ——
 * 那份表在 shared/meta/bridge.ts，插件收到不认识的方法会明确报错，
 * 在这里再维护一份就是同一个事实存两处。
 */
export const bridge = async <T,>(method: string, params?: unknown): Promise<T> => {
    const res = await api().bridge<T>(method, params);
    if (!res) throw new Error('主进程没有回应（应用可能正在退出）');
    if (!res.ok) throw new Error(res.error || '请求失败');
    return res.result as T;
};

/** 桥连上没有。球用它区分"插件未连接"与"请求失败" */
export const bridgeConnected = async (): Promise<boolean> => {
    try {
        const res = await api().bridgeStatus();
        return !!res?.connected;
    } catch {
        return false;
    }
};

/**
 * 订阅桥的连接状态变化。
 *
 * **不能只查一次。** 应用通常比浏览器先启动，所以球打开那一刻桥几乎总是
 * 未连接的。只在挂载时查一次的话，那句"插件未连接"会永久留在界面上 ——
 * 而它下面的列表其实已经在实时更新，界面自相矛盾。
 */
export const onBridgeStatus = (listener: (connected: boolean) => void): (() => void) => {
    try {
        return api().onBridgeStatus(({ connected }) => listener(connected));
    } catch {
        return () => undefined;
    }
};

/** 订阅插件推来的事件。返回取消订阅的函数 */
export const onBridgeEvent = (
    listener: (event: BridgeEventName, payload: unknown) => void,
): (() => void) => {
    try {
        return api().onEvent(({ event, payload }) => {
            listener(event as BridgeEventName, payload);
        });
    } catch {
        // preload 缺失时界面已经在 bridge() 里报过错，这里不再重复
        return () => undefined;
    }
};

/* -------------------------------------------------------------------------- */
/* Agent 的动作                                                                */
/* -------------------------------------------------------------------------- */

export const agentAction = (action: AgentAction): Promise<unknown> =>
    bridge<{ result: unknown }>('agent-action', { action }).then((r) => r.result);

/**
 * 回退到某条消息之前，返回该条的提问原文。
 *
 * 单独一个函数而不是让调用方 `agentAction({type:'rewind'})` 再拆结果：
 * 返回值形状是这条动作独有的（其它动作回 `{done:true}`），而"回退之后要把
 * 提问填回输入框"是它唯一的用途 —— 让每个调用点自己拆一层 `result.prompt`
 * 等于把同一个形状写两遍。
 */
export const rewindTo = async (id: string): Promise<string> => {
    const result = await agentAction({ type: 'rewind', id }) as { prompt?: string } | null;
    return result?.prompt || '';
};

/* -------------------------------------------------------------------------- */
/* 下载路由                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 下载一条嗅探结果。
 *
 * ## 为什么分岔判据放在球里
 *
 * 直链交给插件的 `chrome.downloads`，流媒体交给应用侧的 ffmpeg —— 这是
 * `shared/meta/bridge.ts` 里 `download-media` 那条 `split` 路由的说明。
 * 判据是 `requiresFfmpeg`（`shared/core/media.ts`，唯一真值）。
 *
 * 球**同时**能调这两边（它经桥调插件、经 preload 调主进程），所以分岔放在
 * 这里最省：插件不需要知道应用有没有 ffmpeg，应用也不需要知道浏览器下到哪了。
 *
 * ## 直链为什么不能也走应用
 *
 * `chrome.downloads` 交给浏览器之后，用户在 Ctrl+J 里能看到进度、能暂停、
 * 能断点续传、能重命名 —— 那些浏览器已经做好了。应用侧再实现一遍只会和
 * Ctrl+J 显示得不一样，然后用户不知道该信哪个。
 */
export const downloadMedia = async (item: SniffedMedia): Promise<void> => {
    if (requiresFfmpeg(item.type, item.ext)) {
        const api = window.electronAPI;
        if (!api?.downloadMedia) throw new Error('应用侧下载接口不可用（preload 未加载）。');
        const result = await api.downloadMedia({
            url: item.url,
            title: item.title,
            type: item.type as MediaType,
            ext: item.ext,
            // 防盗链：多数站点校验的是"从哪个页面来的"，所以取 pageUrl 而不是媒体自身地址
            referer: item.referer || item.pageUrl,
        });
        if (!result.success && !result.cancelled) throw new Error(result.message || '下载失败');
        return;
    }

    await bridge('downloads-start', { url: item.url, filename: item.title || undefined });
};

/* -------------------------------------------------------------------------- */
/* 推送到应用播放器                                                            */
/* -------------------------------------------------------------------------- */

/**
 * 把嗅探结果推进应用播放器。
 *
 * ## 为什么这条不过桥
 *
 * 播放器在**应用**里，插件的 `chrome.downloads` 与它无关；而播放列表的唯一权威
 * 是主窗口的渲染层。球与主窗口同属一个 Electron 进程，走 preload 直达即可 ——
 * 绕插件一圈再回来只会多两跳，且插件根本没有"播放列表"这个概念。
 *
 * ## 为什么不在这里过滤不可播的
 *
 * 判据（`isPlayableMedia`）在 `shared/core` 里，主窗口入列时还会再判一次。
 * 在这里先筛一道等于同一个事实存两处，而两边一旦漂移，症状是"球上点了推送、
 * 播放列表里没有" —— 比让主窗口自己筛更难查。
 */
export const pushToPlayer = async (items: PlayMediaItem[]): Promise<number> => {
    const api = window.orbApi;
    if (!api?.pushToPlayer) throw new Error('推送接口不可用（preload 未加载）。');
    const result = await api.pushToPlayer(items);
    if (result?.error) throw new Error(result.error);
    return result?.sent ?? 0;
};

/* ========================================================================== */
/* 图标                                                                        */
/* ========================================================================== */

/**
 * 内联 path 而不用 `lucide-react`：球窗口是一个常驻的小窗口，图标库会把
 * 它那几百 KB 的模块全带进来，而这里只用得到两个。
 */

interface IconProps {
    className?: string;
}

/** 嗅探：同心弧，与"正在接收信号"同义 */
export const RadarIcon = ({ className }: IconProps) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4.9 19.1a10 10 0 0 1 0-14.2" />
        <path d="M7.8 16.2a6 6 0 0 1 0-8.4" />
        <path d="M10.6 13.4a2 2 0 0 1 0-2.8" />
        <path d="M16.2 7.8a6 6 0 0 1 0 8.4" />
        <path d="M19.1 4.9a10 10 0 0 1 0 14.2" />
    </svg>
);

/** Agent：终端提示符，与"在这里执行代码"同义 */
export const TerminalIcon = ({ className }: IconProps) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 17l6-5-6-5" />
        <path d="M12 19h8" />
    </svg>
);

/* ========================================================================== */
/* 外壳                                                                        */
/* ========================================================================== */

/**
 * 悬浮球的外壳：收起是一颗球，展开是一个面板。
 *
 * ## 尺寸由主进程决定，这里只负责画
 *
 * 窗口的 width/height 是主进程 `setBounds` 改的，渲染层改不了也**不该改** ——
 * 渲染层算出的尺寸和窗口实际尺寸一旦不一致，就会在球形态下露出面板的一角，
 * 或者面板被裁掉一截。所以这里只切"画成球"还是"画成面板"，
 * 尺寸一律 `w-full h-full` 跟着窗口走。
 *
 * 拖动与缩放同理：这里只报**屏幕坐标**，窗口怎么挪、能缩到多小都在主进程里
 * （见 app/main/orbs.js 的第 6、7 节）。
 *
 * ## 拖动与点击必须分开
 *
 * 球的交互有三个：拖、点开、以及拖完松手的那一次 click。第三个别处理的话，
 * 每次拖完都会把面板弹开。所以位移超过阈值就标记为拖动，松手后 50ms 内
 * 忽略 click —— 那个 click 是浏览器补发的，不是用户想展开。
 */

export interface OrbShellProps {
    /** 球心的图标 */
    icon: ReactNode;
    /** 球的渐变（Tailwind 的 from/via/to 组合） */
    accent: string;
    label: string;
    hint: string;
    /** 标题栏右侧的额外控件 */
    toolbar?: ReactNode;
    /** 展开面板的背景不透明度（0–1）。默认 0.97 */
    panelAlpha?: number;
    /** 主进程布局通知里的展开/收起状态。窗口本身不卸载面板时，调用方靠它保存/恢复滚动位置 */
    onOpenChange?: (open: boolean) => void;
    children: ReactNode;
}

/** 位移小于这个值算点击，不算拖动 */
const DRAG_THRESHOLD_PX = 4;

/**
 * 拖动/缩放共用的指针会话。
 *
 * 指针事件统一挂在 `window` 上，捕获也挂在 `<html>` 上，而不是球或标题栏上。
 *
 * 这是"球还在、光标还是手形，但点击和拖动都没反应"的根因：以前捕获挂在
 * 发起手势的元素上，而形态切换只改 CSS（球与面板都常驻 DOM），那个元素会被
 * `display:none` 隐藏。一旦 pointerup 因窗口缩到 64x64 / 系统收回鼠标捕获而
 * 没送到 —— 例如拖到一半按 Esc 收起 —— 捕获就留在隐藏节点上。命中测试仍指向
 * 球（所以光标还是手形），但之后的事件全派给隐藏节点（所以点击和拖动都没反应）。
 *
 * 捕获改挂在永远不会隐藏的 `<html>` 上；会话也只存一个 ref。这样每次
 * pointerdown 都能先结清上一轮，`pointermove` 里看到鼠标键已松开（buttons=0）
 * 也会主动结清。隐藏节点再也接不到事件。
 */
interface PointerSession {
    mode: 'drag' | 'resize';
    pointerId: number;
    origin: { x: number; y: number };
    moved: boolean;
    /** 是否已经通知主进程开始手势（拖动要过阈值，缩放按下即开始） */
    started: boolean;
    /** 按下的是球而不是面板标题栏：没移动就算一次点击 */
    tapBall: boolean;
}

/** 这些控件上的按下是操作控件，不能被窗口拖动/缩放抢走 */
const INTERACTIVE_SELECTOR = 'button, input, textarea, select, a, label';

export const OrbShell = ({
    icon,
    accent,
    label,
    hint,
    toolbar,
    panelAlpha = 0.97,
    onOpenChange,
    children,
}: OrbShellProps) => {
    const [isOpen, setIsOpen] = useState(false);
    const openRef = useRef(false);
    const sessionRef = useRef<PointerSession | null>(null);
    const raf = useRef<number | null>(null);
    /** rAF 合并时只保留最后一个屏幕坐标；拖动与缩放共用一条会话，不会串 */
    const pendingPoint = useRef<{ x: number; y: number } | null>(null);

    /**
     * 结束当前指针会话。
     *
     * `commit=false` 用于形态切换、pointercancel、捕获丢失与鼠标键已松开的
     * 自愈路径：这些情况下只清理，不把一次被取消的按下算成点击。
     */
    const finishSession = useCallback((commit: boolean) => {
        const session = sessionRef.current;
        if (!session) return;
        sessionRef.current = null;
        pendingPoint.current = null;
        if (raf.current !== null) {
            window.cancelAnimationFrame(raf.current);
            raf.current = null;
        }
        const root = document.documentElement;
        if (root.hasPointerCapture(session.pointerId)) {
            root.releasePointerCapture(session.pointerId);
        }

        if (session.mode === 'resize') {
            if (session.started) window.orbApi?.resizeEnd();
            return;
        }
        if (session.started) window.orbApi?.dragEnd();
        /*
         * 点击展开在这里收口，而不是等浏览器补发的 click。
         *
         * click 的 target 会受 pointer capture 影响，且拖动刚结束那次 click
         * 还要靠额外的时间窗屏蔽。直接看"按下到松开之间有没有超过阈值"既准确
         * 又只有一份判断。
         */
        if (commit && session.tapBall && !session.moved && !openRef.current) {
            window.orbApi?.setOpen(true);
        }
    }, []);

    /** 一帧最多发一次位移 IPC。拖动与缩放共用 rAF，因为同一时刻只有一条会话 */
    const scheduleMove = useCallback((point: { x: number; y: number }) => {
        pendingPoint.current = point;
        if (raf.current !== null) return;
        raf.current = window.requestAnimationFrame(() => {
            raf.current = null;
            const session = sessionRef.current;
            const latest = pendingPoint.current;
            if (!session || !latest) return;
            if (session.mode === 'resize') window.orbApi?.resizeMove(latest);
            else window.orbApi?.dragMove(latest);
        });
    }, []);

    /*
     * 主进程改了窗口尺寸 → 切换形态。尺寸本身不在这里设，见文件头。
     *
     * 收起时必须先把正在进行的指针会话结清：主进程缩小窗口后，之前垫在指针
     * 下面的元素可能已经隐藏，pointerup 未必还能按原路径送达。捕获、rAF、
     * 主进程里的拖动/缩放基准都在这里一起收口。
     */
    useEffect(() => {
        const off = window.orbApi?.onLayout(({ open }) => {
            finishSession(false);
            openRef.current = open;
            setIsOpen(open);
            onOpenChange?.(open);
        });
        return off;
    }, [finishSession, onOpenChange]);

    /*
     * 所有指针生命周期都在 window 上监听，并用捕获阶段抢在节点之前处理。
     *
     * pointerdown 用 `elementFromPoint` 反查真正的可交互元素，而不是信任
     * `event.target`：即使上一轮的捕获还没解除（事件被系统派给别的节点），
     * 看到的仍然是用户当前指向的球/标题栏/把手，下一轮能立刻恢复交互。
     */
    useEffect(() => {
        const onPointerDown = (event: PointerEvent) => {
            if (!event.isPrimary) return;
            if (event.pointerType === 'mouse' && event.button !== 0) return;

            // 新的一次按下先结清可能残留的上一轮会话
            finishSession(false);

            const target = document.elementFromPoint(event.clientX, event.clientY);
            if (!target) return;
            const point = { x: event.screenX, y: event.screenY };

            if (!openRef.current) {
                if (!target.closest('[data-orb-ball]')) return;
                event.preventDefault();
                event.stopPropagation();
                sessionRef.current = {
                    mode: 'drag',
                    pointerId: event.pointerId,
                    origin: point,
                    moved: false,
                    started: false,
                    tapBall: true,
                };
                document.documentElement.setPointerCapture(event.pointerId);
                return;
            }

            if (target.closest(INTERACTIVE_SELECTOR)) return;
            const resizeHandle = target.closest('[data-orb-resize-handle]');
            const dragHandle = target.closest('[data-orb-drag-handle]');
            if (!resizeHandle && !dragHandle) return;

            event.preventDefault();
            event.stopPropagation();
            const mode: PointerSession['mode'] = resizeHandle ? 'resize' : 'drag';
            sessionRef.current = {
                mode,
                pointerId: event.pointerId,
                origin: point,
                moved: false,
                /*
                 * 缩放的基准必须从按下那一刻开始记（主进程靠它算增量，按下位移
                 * 为 0）；拖动则要过阈值才通知主进程，否则点击时的 1px 抖动会
                 * 被当成一次拖动。
                 */
                started: mode === 'resize',
                tapBall: false,
            };
            document.documentElement.setPointerCapture(event.pointerId);
            if (mode === 'resize') window.orbApi?.resizeStart(point);
        };

        const onPointerMove = (event: PointerEvent) => {
            const session = sessionRef.current;
            if (!session || event.pointerId !== session.pointerId) return;
            /*
             * 鼠标键已经松开却没收到 pointerup（焦点切换、系统收回捕获等）。
             * 下一次移动就是自愈点：不结清的话会话会一直挂在原地。
             */
            if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
                finishSession(false);
                return;
            }

            const point = { x: event.screenX, y: event.screenY };
            if (session.mode === 'drag' && !session.moved) {
                const dx = point.x - session.origin.x;
                const dy = point.y - session.origin.y;
                if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
                session.moved = true;
                session.started = true;
                window.orbApi?.dragStart(point);
                return;
            }
            scheduleMove(point);
        };

        const onPointerUp = (event: PointerEvent) => {
            if (sessionRef.current?.pointerId !== event.pointerId) return;
            finishSession(true);
        };
        const onPointerCancel = (event: PointerEvent) => {
            if (sessionRef.current?.pointerId !== event.pointerId) return;
            finishSession(false);
        };
        const onLostPointerCapture = (event: PointerEvent) => {
            if (sessionRef.current?.pointerId !== event.pointerId) return;
            finishSession(false);
        };

        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('pointermove', onPointerMove, true);
        window.addEventListener('pointerup', onPointerUp, true);
        window.addEventListener('pointercancel', onPointerCancel, true);
        window.addEventListener('lostpointercapture', onLostPointerCapture, true);
        return () => {
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('pointermove', onPointerMove, true);
            window.removeEventListener('pointerup', onPointerUp, true);
            window.removeEventListener('pointercancel', onPointerCancel, true);
            window.removeEventListener('lostpointercapture', onLostPointerCapture, true);
            finishSession(false);
        };
    }, [finishSession, scheduleMove]);

    /* ESC 收起。主进程据此把窗口缩回球 */
    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') window.orbApi?.setOpen(false);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen]);

    /*
     * 球的容器是**正方形**，且必须与窗口等大。
     *
     * 窗口本身是透明的，所以"球"其实是这个容器里的一个圆。容器用
     * `rounded-full` + `overflow-hidden`，圆角外的部分才不会画出来。
     */
    /*
     * 球与面板**同时挂载**，只切换显示：收起时不能卸载面板，否则输入草稿、
     * 滚动位置、展开的摘要和消息行内部状态都会丢。主进程收起时会把窗口缩到
     * 64×64，所以滚动位置不能只靠浏览器保留 —— 由 AgentOrb 通过 onOpenChange
     * 自己保存并在展开后恢复。
     */
    return (
        <div className="relative h-full w-full">
            <div
                className={`${isOpen ? 'hidden' : 'block'} animate-orb-unfold h-full w-full cursor-grab select-none active:cursor-grabbing`}
                data-orb-ball=""
                title={`${label} · ${hint}`}
            >
                <div className="relative h-full w-full rounded-full">
                    {/*
                     * 呼吸光晕。
                     *
                     * 用 `.orb-halo`（mask 径向淡出）而不是 `blur-*`：
                     * blur 会向外扩散到窗口之外并被裁成直角，球外面就会
                     * 出现一个方块。见 orb.css 里那段说明。
                     *
                     * 它铺满整个窗口而不是 `inset-*` —— 淡出位置由 mask 控制，
                     * 不需要靠 inset 躲开边界。
                     */}
                    <span
                        className={`orb-halo animate-orb-breath pointer-events-none absolute inset-0 rounded-full bg-gradient-to-br ${accent} opacity-70`}
                    />
                    <span className={`absolute inset-2 rounded-full bg-gradient-to-br ${accent} opacity-95`} />
                    <span className="orb-specular pointer-events-none absolute inset-2 rounded-full" />
                    <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)]">
                        {icon}
                    </span>
                </div>
            </div>
            {/*
             * 两层：外层只做定位，内层是面板本体。
             *
             * 必须分开，因为内层带 `rounded-2xl` + `overflow-hidden` —— 那是给
             * 内容用的圆角。缩放把手正好落在右下角那个 16px 圆角上，被它一裁就
             * 只剩一半命中区（圆角切掉的是弓形，占三角形面积的 57%）。
             * 把手是**边框级**的东西，不该被表面裁。
             */}
            <div className={`${isOpen ? 'animate-orb-unfold' : 'hidden'} relative h-full w-full font-sans text-slate-800 select-none`}>
            {/*
              面板底色：**不用 `backdrop-blur`**。

              底色默认写到 97% 不透明（用户可在 Agent 面板里调节），模糊层剩给
              用户看的很少 —— 代价却是真的：透明窗口的 backdrop-filter 要求
              合成器每帧重新抓取并模糊窗口**背后的桌面内容**，而面板展开时
              一直在动（流式输出、滚动、拖拽）。换成实色之后画面几乎一样，
              每帧省下一次全窗模糊。
            */}
            <div
                className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-slate-900/12 shadow-[0_24px_80px_rgba(15,23,42,0.18)]"
                style={{ backgroundColor: `rgba(255, 255, 255, ${Math.min(1, Math.max(0, panelAlpha))})` }}
            >
                {/*
                 * 只有 header 是拖动区。面板本体挂着滚动列表和输入框，
                 * 整块都可拖的话选不中文字、点不到按钮。
                 */}
                <header
                    className="flex shrink-0 cursor-grab items-center gap-2.5 border-b border-slate-900/10 px-3 py-2.5 active:cursor-grabbing"
                    data-orb-drag-handle=""
                >
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${accent} text-white`}>
                        {icon}
                    </span>
                    <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-semibold text-slate-900">{label}</span>
                        <span className="block truncate text-[11px] text-slate-600">{hint}</span>
                    </span>
                    {toolbar}
                    <button
                        type="button"
                        onClick={() => window.orbApi?.setOpen(false)}
                        title="收起（Esc）"
                        aria-label="收起"
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-900/10 bg-slate-900/[0.06] text-slate-600 transition hover:border-slate-900/20 hover:bg-slate-900/[0.12] hover:text-slate-900"
                    >
                        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true">
                            <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                    </button>
                </header>
                {/*
                 * `select-text` 是**必要的覆盖**，不是冗余。
                 *
                 * 面板根节点带 `select-none`（拖动与点按钮时不该选中文字），
                 * 而那个属性会被子元素继承 —— 于是内容区里的工具返回值、
                 * 脚本、对话正文全都选不中，用户想复制一段报错去查都做不到。
                 * 内容区自己声明可选，选择范围不会越出这里。
                 */}
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden select-text">{children}</div>
            </div>
            {/*
              右下角的缩放把手。

              形状是**角上的三角形**而不是一个方块：方块会压住面板右下角的内容
              （Agent 的「发送」按钮离右下角只有 8px，方块热区正好盖住它的一角，
              点在那里会变成缩放而不是发送）。三角形只覆盖
              `离右边距离 + 离下边距离 ≤ 16` 的区域，与那个 8×8 的角只有一个点相切。

              `clip-path` 同时裁掉命中区（不只是绘制），所以三角形既是外观也是热区，
              不需要额外写一层判据。

              只画右下角、不画整条边：透明窗口没有窗口边框，整条边的热区会盖住
              列表行尾的按钮（"播放"/"下载"就在那一列）。
            */}
            <div
                data-orb-resize-handle=""
                title="拖动调整面板大小"
                aria-label="调整面板大小"
                className="absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize text-slate-400 transition hover:text-slate-700 [clip-path:polygon(100%_0,100%_100%,0_100%)]"
            >
                {/* 两条斜线离角 5px 与 10px，都落在三角形内，不会被裁掉半截 */}
                <svg
                    className="pointer-events-none absolute right-0 bottom-0 h-4 w-4"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.4}
                    strokeLinecap="round"
                    aria-hidden="true"
                >
                    <path d="M15 6L6 15M15 11L11 15" />
                </svg>
            </div>
            </div>
        </div>
    );
};
