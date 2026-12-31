/**
 * 面板页 ↔ service worker 的扩展内消息契约。
 *
 * 快照与流式增量走单向广播（SW → panel）；请求/响应只用于动作与配置读写。
 * 目标标签页由引擎的 focus 指定，不读取活动标签页。
 */
import type { AiConfig, CookieItem, HeaderRule, TamperRule } from './types';
import type { AgentTab, EngineSnapshot } from './ports';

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

export interface TamperRulesPayload {
    interceptRules: TamperRule[];
    requestRules: TamperRule[];
    headerRules: HeaderRule[];
}

export interface PageStorageWritePayload {
    area: 'local' | 'session' | 'cookie';
    key: string;
    value: string | null;
    cookie?: CookieItem;
}

export type PanelRequest =
    | { kind: 'get-state' }
    | { kind: 'action'; action: AgentAction }
    | { kind: 'config-get' }
    | { kind: 'config-set'; config: AiConfig }
    | { kind: 'focus-target' }
    | { kind: 'tamper-get' }
    | { kind: 'tamper-set'; rules: Partial<TamperRulesPayload> }
    | { kind: 'sniffer-active-page' }
    | { kind: 'page-storage-read' }
    | { kind: 'page-storage-write'; payload: PageStorageWritePayload };

export type PanelEvent =
    | { kind: 'snapshot'; snapshot: EngineSnapshot }
    | { kind: 'delta'; delta: { content?: string; reasoning?: string } }
    | { kind: 'config-changed'; config: AiConfig }
    | { kind: 'focus-changed'; tab: AgentTab | null };

export type PanelResponse<T = unknown> = { ok: true; result?: T } | { ok: false; error: string };

/**
 * 面板浮层宿主（内容脚本）与面板页之间的 postMessage 约定。
 *
 * 面板页跑在 iframe 里，与宿主页面不同源，收起按钮与展开状态只能靠 postMessage
 * 回传；两侧必须用同一个 target 值，所以放在契约文件里只写一份。
 */
export const OVERLAY_MESSAGE_TARGET = 'bagent-overlay';

/** 缩放方向：四边与四角 */
export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** 面板页发给浮层宿主的控制消息（收起、开始拖动、开始缩放、结束手势） */
export type OverlayHostMessage =
    | { kind: 'close' }
    | { kind: 'drag-start'; x: number; y: number }
    | { kind: 'resize-start'; x: number; y: number; dir: ResizeDirection }
    | { kind: 'gesture-end' };

/** 浮层宿主发给面板页的控制消息 */
export type OverlayPanelMessage = { kind: 'open'; open: boolean };
