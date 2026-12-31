/**
 * 面板页的通信与外壳适配层。
 *
 * 保持与 AgentPanel 相同的接口，底层全部换成扩展内消息；面板的定位、尺寸与
 * 显隐由页面内的浮层宿主（content/panel-overlay.ts）负责，这里只画面板本体。
 */
import { useEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { AgentState } from '../domain/ports';
import type {
    AgentAction,
    PageStorageWritePayload,
    PanelEvent,
    PanelRequest,
    PanelResponse,
    TamperRulesPayload,
} from '../domain/messages';
import { OVERLAY_MESSAGE_TARGET } from '../domain/messages';
import type { OverlayHostMessage, ResizeDirection } from '../domain/messages';

export type { AgentAction };
export type EngineSnapshot = Omit<AgentState, 'actions'> & { revision: number };
export type BridgeEventName = 'agent-snapshot' | 'agent-delta';

export const request = async <T,>(message: PanelRequest): Promise<T> => {
    const res = await chrome.runtime.sendMessage(message) as PanelResponse<T> | undefined;
    if (!res) throw new Error('service worker 无响应');
    if (!res.ok) throw new Error(res.error);
    return res.result as T;
};

export const bridge = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'agent-snapshot') {
        return { snapshot: await request<EngineSnapshot>({ kind: 'get-state' }) } as T;
    }
    if (method === 'agent-action') {
        const action = (params as { action: AgentAction }).action;
        return { result: await request({ kind: 'action', action }) } as T;
    }
    if (method === 'tamper-get') return request({ kind: 'tamper-get' }) as Promise<T>;
    if (method === 'tamper-set') return request({ kind: 'tamper-set', rules: params as Partial<TamperRulesPayload> }) as Promise<T>;
    if (method === 'sniffer-active-page') return request({ kind: 'sniffer-active-page' }) as Promise<T>;
    if (method === 'page-storage-read') return request({ kind: 'page-storage-read' }) as Promise<T>;
    if (method === 'page-storage-write') {
        return request({ kind: 'page-storage-write', payload: params as PageStorageWritePayload }) as Promise<T>;
    }
    throw new Error(`未知的桥端点：${method}`);
};

export const bridgeConnected = async (): Promise<boolean> => Boolean(chrome.runtime?.id);

/** 向浮层宿主发消息；直接以页面方式打开时没有宿主，忽略 */
export const postToOverlayHost = (message: OverlayHostMessage): void => {
    if (window.parent === window) return;
    window.parent.postMessage({ target: OVERLAY_MESSAGE_TARGET, ...message }, '*');
};

export const onBridgeStatus = (listener: (connected: boolean) => void): (() => void) => {
    listener(true);
    return () => undefined;
};

export const onBridgeEvent = (
    listener: (event: BridgeEventName, payload: unknown) => void,
): (() => void) => {
    const handler = (event: PanelEvent): void => {
        if (event?.kind === 'snapshot') listener('agent-snapshot', event.snapshot);
        else if (event?.kind === 'delta') listener('agent-delta', event.delta);
    };
    chrome.runtime.onMessage.addListener(handler);
    return () => chrome.runtime.onMessage.removeListener(handler);
};

export const agentAction = (action: AgentAction): Promise<unknown> =>
    bridge<{ result: unknown }>('agent-action', { action }).then((r) => r.result);

export const rewindTo = async (id: string): Promise<string> => {
    const result = await agentAction({ type: 'rewind', id }) as { prompt?: string } | string | null;
    return typeof result === 'string' ? result : (result?.prompt || '');
};

/** Agent：终端提示符，与"在这里执行代码"同义 */
export const TerminalIcon = ({ className }: { className?: string }) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 17l6-5-6-5" />
        <path d="M12 19h8" />
    </svg>
);

export interface PanelShellProps {
    icon: ReactNode;
    accent: string;
    label: string;
    hint: string;
    toolbar?: ReactNode;
    /** 面板页在 iframe 里时的关闭入口；直接以页面方式打开时没有这一项 */
    onClose?: () => void;
    children: ReactNode;
}

/** 这些控件上的按下是操作控件，不能被拖动标题栏抢走 */
const INTERACTIVE_SELECTOR = 'button, input, textarea, select, a, label';

/** 标题栏按下后需要移动的最小像素，防止普通点击误触发拖动光标与全屏遮罩 */
const DRAG_THRESHOLD_PX = 4;

/** 四边与四角的缩放手柄：命中区贴着面板边缘，方向决定往哪边长 */
const RESIZE_HANDLES: { dir: ResizeDirection; box: string; cursor: string }[] = [
    { dir: 'n', box: 'inset-x-2 top-0 h-1', cursor: 'cursor-ns-resize' },
    { dir: 's', box: 'inset-x-2 bottom-0 h-1', cursor: 'cursor-ns-resize' },
    { dir: 'w', box: 'inset-y-2 left-0 w-1', cursor: 'cursor-ew-resize' },
    { dir: 'e', box: 'inset-y-2 right-0 w-1', cursor: 'cursor-ew-resize' },
    { dir: 'nw', box: 'left-0 top-0 h-2.5 w-2.5', cursor: 'cursor-nwse-resize' },
    { dir: 'ne', box: 'right-0 top-0 h-2.5 w-2.5', cursor: 'cursor-nesw-resize' },
    { dir: 'sw', box: 'left-0 bottom-0 h-2.5 w-2.5', cursor: 'cursor-nesw-resize' },
    { dir: 'se', box: 'right-0 bottom-0 h-2.5 w-2.5', cursor: 'cursor-nwse-resize' },
];

/** 面板本体外壳；圆角、阴影与位置由浮层宿主承担，拖动/缩放只报手势起始点 */
export const PanelShell = ({
    icon,
    accent,
    label,
    hint,
    toolbar,
    onClose,
    children,
}: PanelShellProps) => {
    const cleanupGestureRef = useRef<(() => void) | null>(null);

    useEffect(() => () => {
        cleanupGestureRef.current?.();
    }, []);

    const bindGestureEndFallback = (): void => {
        const end = (): void => {
            window.removeEventListener('pointerup', end, true);
            window.removeEventListener('pointercancel', end, true);
            window.removeEventListener('mouseup', end, true);
            window.removeEventListener('blur', end);
            postToOverlayHost({ kind: 'gesture-end' });
        };
        cleanupGestureRef.current?.();
        cleanupGestureRef.current = () => {
            window.removeEventListener('pointerup', end, true);
            window.removeEventListener('pointercancel', end, true);
            window.removeEventListener('mouseup', end, true);
            window.removeEventListener('blur', end);
        };
        window.addEventListener('pointerup', end, true);
        window.addEventListener('pointercancel', end, true);
        window.addEventListener('mouseup', end, true);
        window.addEventListener('blur', end);
    };

    const onHeaderPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
        if (event.button !== 0) return;
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_SELECTOR)) return;

        const startX = event.screenX;
        const startY = event.screenY;
        const pointerId = event.pointerId;
        let started = false;

        const cleanup = (): void => {
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onEnd, true);
            window.removeEventListener('pointercancel', onEnd, true);
            window.removeEventListener('blur', onEnd);
            if (cleanupGestureRef.current === cleanup) cleanupGestureRef.current = null;
        };

        const onMove = (moveEvent: PointerEvent): void => {
            if (moveEvent.pointerId !== pointerId) return;
            if (moveEvent.pointerType === 'mouse' && (moveEvent.buttons & 1) === 0) {
                onEnd();
                return;
            }
            if (started) return;
            const dx = moveEvent.screenX - startX;
            const dy = moveEvent.screenY - startY;
            if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
            started = true;
            postToOverlayHost({ kind: 'drag-start', x: startX, y: startY });
        };

        const onEnd = (): void => {
            cleanup();
            if (started) postToOverlayHost({ kind: 'gesture-end' });
        };

        cleanupGestureRef.current?.();
        cleanupGestureRef.current = cleanup;
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onEnd, true);
        window.addEventListener('pointercancel', onEnd, true);
        window.addEventListener('blur', onEnd);
    };

    const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>, dir: ResizeDirection): void => {
        if (event.button !== 0) return;
        event.preventDefault();
        bindGestureEndFallback();
        postToOverlayHost({ kind: 'resize-start', x: event.screenX, y: event.screenY, dir });
    };

    return (
        <div className="relative h-full w-full font-sans text-slate-800 select-none">
            <div className="flex h-full w-full flex-col overflow-hidden bg-white">
                <header
                    data-overlay-drag-handle=""
                    draggable={false}
                    onPointerDown={onHeaderPointerDown}
                    className="flex shrink-0 cursor-default items-center gap-2.5 border-b border-slate-200 bg-slate-50/90 px-3 py-2.5"
                >
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${accent} text-white shadow-sm`}>
                        {icon}
                    </span>
                    <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-semibold leading-tight text-slate-900">{label}</span>
                        <span className="mt-0.5 block truncate text-[11px] leading-tight text-slate-600">{hint}</span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">{toolbar}</div>
                    {onClose && (
                        <>
                            <span className="h-4 w-px shrink-0 bg-slate-200" aria-hidden="true" />
                            <button
                                type="button"
                                onClick={onClose}
                                title="关闭（Esc）"
                                aria-label="关闭"
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900"
                            >
                                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true">
                                    <path d="M6 6l12 12M18 6L6 18" />
                                </svg>
                            </button>
                        </>
                    )}
                </header>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden select-text">{children}</div>
            </div>
            {/*
             * 四边与四角的缩放手柄。画在圆角容器外面，否则命中区会被 rounded-2xl +
             * overflow-hidden 裁掉一半；边条避开四角，防止互相重叠。
             */}
            {RESIZE_HANDLES.map((handle) => (
                <div
                    key={handle.dir}
                    data-overlay-resize-handle={handle.dir}
                    onPointerDown={(event) => onResizePointerDown(event, handle.dir)}
                    className={`absolute ${handle.box} ${handle.cursor}`}
                />
            ))}
            {/* 右下角的视觉提示；命中由上面的 se 手柄负责 */}
            <svg
                className="pointer-events-none absolute right-0.5 bottom-0.5 h-3.5 w-3.5 text-slate-400"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinecap="round"
                aria-hidden="true"
            >
                <path d="M14 6L6 14M14 10.5L10.5 14" />
            </svg>
        </div>
    );
};
