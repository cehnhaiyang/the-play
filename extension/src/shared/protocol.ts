/**
 * 插件内部的消息协议。
 *
 * ## 两个执行环境，刻意分开
 *
 * 各有各的能力边界，消息**不能混着发**：
 *
 *   · **service worker**（`background/`）—— 有 `chrome.*` 全套，没有 DOM，
 *     空闲约 30 秒被回收。放短命、事件驱动的活：嗅探、下载、标签页管理。
 *   · **content script**（`content/`）—— 在页面里，有 DOM 但**受页面 CSP 约束**。
 *     只做展示与输入，不发任何网络请求。
 *
 * 曾经还有第四个：side panel。它被删掉了 —— 悬浮球已经在页面上，侧边栏
 * 只是同一批数据的第二个视图，而那个视图只有几百像素宽、还得用户主动点开。
 * 留着它的代价是每个能力都要维护两条界面路径，收益是零。
 *
 * ## 为什么每条消息都带 `target`
 *
 * content script 的 `chrome.runtime.sendMessage` 会同时送到多个监听者 ——
 * "谁来回这一条"取决于谁先调 `sendResponse`，而那是竞态。
 * 所以每条消息显式声明目标，各环境只处理属于自己的那些。
 * 写错目标的表现是"消息发出去没人接"，而不是偶发的错答案。
 *
 * ## 与 `shared/meta/bridge.ts` 的 `BridgeRequest` 不是一回事
 *
 * 这里全在扩展进程内，消息不会被序列化截断，也没有 native messaging 的
 * 1MB 上限；`BridgeRequest` 是跨进程的，要分片、要版本握手。混用一套类型
 * 会让"这个字段能不能放"变成看运气 —— 在这里随手塞一张 base64 图片没问题，
 * 同样的代码走桥就会静默失败。
 */
import type { MediaSourceChannel, MediaType } from '../../../shared/meta';

/* ========================================================================== */
/* 0. 公共                                                                     */
/* ========================================================================== */

/** 统一回包。失败也要有回包 —— 否则调用方会一直等 */
export interface ExtensionResponse<T = unknown> {
    ok: boolean;
    result?: T;
    error?: string;
}

/**
 * 一条嗅探结果。
 *
 * 字段与球推给播放器的 `PlayMediaItem` 对应（`type` 到那边叫 `mediaType`），
 * 另外多两个嗅探自己用的：`tabIds`（归属哪个标签页）与 `foundAt`（排序）。
 */
export interface SniffedMedia {
    url: string;
    title: string;
    type: MediaType;
    ext: string;
    /**
     * 这条是怎么来的。
     *
     * 两个值对用户有实质区别，不是同义标签：
     *   · `network` —— webRequest 观察到的真实请求（最可信，一定能下）；
     *   · `local` —— 页内扫描（DOM / Performance / 源码正则）找到的地址，
     *     可能从没被请求过。
     */
    source: MediaSourceChannel;
    /** 防盗链 Referer。Chrome 的 webRequest **不提供** referrer，靠请求头捕获 */
    referer?: string;
    /** 发起该请求的页面地址 */
    pageUrl?: string;
    /**
     * 这条资源被**哪些标签页**请求过。
     *
     * 是数组而不是单个 id，因为列表按 URL 合并（见 `pushItem`）：同一个地址
     * 被两个标签页请求过时，只记第一个会让"切到另一个标签页就看不到它"——
     * 而那个标签页确实请求过它。一个数字装不下这个事实。
     *
     * 与 `pageUrl` 不是同一件事，两个都要留：标签页导航之后 pageUrl 会变，
     * 而标签页身份不变。界面上的标签栏筛选走 tabIds（"这个标签页下嗅到的
     * 全部资源"本来就跨它的多次导航），防盗链要的是 pageUrl。
     *
     * 非标签页发起的请求（Service Worker、预取）没有标签页，Chrome 给的是 -1，
     * 那种一律记空数组 —— 记成 -1 会让它冒充一个不存在的标签页。
     */
    tabIds?: number[];
    /** 发现时间（毫秒时间戳），列表按它倒序 */
    foundAt: number;
}

/**
 * 浏览器里的一个标签页。
 *
 * 只有 `id` 是稳定的身份；`url` / `title` 随时会变（导航、SPA 改标题）。
 * 所以界面按 id 记住"选中了哪个"，显示用 url/title —— 拿 url 当键会在
 * 页面跳转的那一刻把选中项弄丢。
 */
export interface BrowserTab {
    id: number;
    url: string;
    title: string;
    /** 是不是用户当前正在看的那个 */
    active: boolean;
    windowId: number;
}

/** 嗅探列表上限。超过后丢最旧的：这是工作列表不是归档 */
export const MAX_SNIFFED_ITEMS = 500;

/** chrome.storage 键名 */
export const STORAGE_KEYS = {
    /** 嗅探总开关。放 local：用户希望它跨浏览器重启保持 */
    SNIFFER_ENABLED: 'snifferEnabled',
    /** 嗅探结果。放 session：SW 会被回收，但结果不该活过浏览器重启 */
    SNIFFED_ITEMS: 'sniffedItems',
    /** 悬浮球位置。放 local：用户摆好的位置是长期偏好 */
    ORB_POS: 'orbPos',
} as const;

/* ========================================================================== */
/* 1. 悬浮球 ↔ service worker                                                  */
/* ========================================================================== */

/**
 * 悬浮球发给 SW 的请求。
 *
 * `target` 固定为 `'sw'`。
 * 存在的理由见文件头"为什么每条消息都带 target"。
 */
export type BallRequest =
    | { target: 'sw'; kind: 'sniffer-get-state' }
    | { target: 'sw'; kind: 'sniffer-set-enabled'; enabled: boolean }
    | { target: 'sw'; kind: 'sniffer-clear' }
    /** 清掉某个标签页来的全部结果（「清空此标签页」） */
    | { target: 'sw'; kind: 'sniffer-clear-tab'; tabId: number }
    /**
     * 浏览器当前打开的全部标签页。
     *
     * 球要把它们画成一条标签栏（切换即筛选、点 × 即关闭），而"打开了哪些
     * 标签页"是**浏览器侧的事实**，球（Electron 窗口）无从得知。
     */
    | { target: 'sw'; kind: 'sniffer-tabs' }
    /**
     * 关闭一个浏览器标签页。
     *
     * 球上点标签栏的 × 走这条 —— 用户要的是"在这里关掉就等于在浏览器里关掉"，
     * 而不是只把这一条从球上藏起来。
     */
    | { target: 'sw'; kind: 'sniffer-close-tab'; tabId: number }
    /**
     * 手动嗅探一次：页内扫描（DOM / Performance / __playinfo__ / 源码正则）。
     *
     * 与"持续嗅探"开关无关 —— 开关关着时点它也只扫这一次，
     * 网络层不会因此开始推送。旧实现（useBrowse 的 `scan`）就是这个语义。
     *
     * **不传 tabId 表示扫全部标签页**：嗅探的作用域是"浏览器里打开的一切"，
     * 而不是"用户此刻正在看的那个"。
     */
    | { target: 'sw'; kind: 'sniffer-scan'; tabId?: number }
    | { target: 'sw'; kind: 'downloads-start'; url: string; filename?: string };
