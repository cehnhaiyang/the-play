/**
 * 页面内浮层：点击扩展图标后在当前页面上方盖出 Agent 面板。
 *
 * 面板本体仍是扩展页面（panel.html），用 iframe 承载：宿主页面的样式与脚本
 * 碰不到它，它也保留扩展页的 localStorage 与 chrome.* 接口。iframe 之外的容器
 * 挂在 shadow root 里，页面 CSS 同样改不到浮层本身。
 *
 * 注入是幂等的 —— SW 每次点击都重新执行本文件，全局标记保证只装一次监听器。
 *
 * ## 手势为什么要宿主接管
 *
 * 标题栏与四边/四角把手在 iframe 里，按下时面板页把起始屏幕坐标报过来。这里立刻
 * 盖一层透明遮罩接管后续指针事件 —— 指针一旦移出 iframe 边界，iframe 就收不到
 * 事件了，靠它自己拖会拖到一半就断。几何由这里统一算并落盘，下次打开沿用。
 */
import { OVERLAY_MESSAGE_TARGET } from '../domain/messages';
import type { OverlayHostMessage, ResizeDirection } from '../domain/messages';

const HOST_ID = 'bagent-overlay';
const BOUNDS_KEY = 'agent-overlay-bounds';
/** 面板离视口边缘的最小留白 */
const MARGIN_PX = 12;
/** 能缩到的最小尺寸，与 Electron 版面板一致 */
const MIN_WIDTH_PX = 420;
const MIN_HEIGHT_PX = 480;
/** 首次打开时的尺寸，与 Electron 版面板一致 */
const DEFAULT_WIDTH_PX = 520;
const DEFAULT_HEIGHT_PX = 760;

interface Bounds {
    left: number;
    top: number;
    width: number;
    height: number;
}

interface OverlayHandle {
    toggle: () => void;
    /** 扩展重载后旧脚本的 chrome 上下文已失效，新注入的脚本据此判断要不要复用 */
    alive: () => boolean;
}

declare global {
    interface Window {
        __thePlayAgentOverlay?: OverlayHandle;
    }
}

/**
 * 扩展重载或更新后，页面上那份旧内容脚本还活着，但它的 chrome.* 已全部失效：
 * 访问 chrome.storage 会抛 "Cannot read properties of undefined (reading 'local')"，
 * chrome.runtime 的调用会抛 "Extension context invalidated"。每次用 chrome.* 之前
 * 都先问一次这里，失效就什么都不做。
 */
const contextAlive = (): boolean => {
    try {
        return Boolean(chrome.runtime?.id);
    } catch {
        return false;
    }
};

const mountOverlay = (): OverlayHandle => {
    // 全局标记万一丢了（扩展重载后旧内容脚本还在），清掉上一份浮层，
    // 不让同一页出现两个面板
    document.getElementById(HOST_ID)?.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'open' });

    // 圆角、细边框与阴影在外层：iframe 会把它自己文档里的绘制裁在框内，阴影画在
    // iframe 里面等于看不见；细边框保证浮在浅色网页上时边界依然清晰。
    const surface = document.createElement('div');
    surface.style.cssText = [
        'position:absolute',
        'border-radius:16px',
        'overflow:hidden',
        'border:1px solid rgba(15,23,42,0.12)',
        'box-shadow:0 24px 64px rgba(15,23,42,0.18), 0 4px 16px rgba(15,23,42,0.08)',
        'background:#ffffff',
        'pointer-events:auto',
    ].join(';');

    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('panel.html');
    frame.title = 'Agent';
    frame.style.cssText = 'display:block;width:100%;height:100%;border:0;background:#ffffff;';
    surface.append(frame);
    shadow.append(surface);
    document.documentElement.append(host);

    const clamp = (value: number, min: number, max: number): number =>
        Math.min(Math.max(value, min), Math.max(min, max));
    const clampBounds = (next: Bounds): Bounds => {
        const width = clamp(next.width, MIN_WIDTH_PX, window.innerWidth - MARGIN_PX * 2);
        const height = clamp(next.height, MIN_HEIGHT_PX, window.innerHeight - MARGIN_PX * 2);
        return {
            width,
            height,
            left: clamp(next.left, MARGIN_PX, window.innerWidth - width - MARGIN_PX),
            top: clamp(next.top, MARGIN_PX, window.innerHeight - height - MARGIN_PX),
        };
    };
    const defaultBounds = (): Bounds => clampBounds({
        left: window.innerWidth - DEFAULT_WIDTH_PX - MARGIN_PX,
        top: Math.round((window.innerHeight - DEFAULT_HEIGHT_PX) / 2),
        width: DEFAULT_WIDTH_PX,
        height: DEFAULT_HEIGHT_PX,
    });

    let bounds = defaultBounds();
    /** 用户动过之后，迟到的落盘值不能再把面板拽回去 */
    let touched = false;
    /** 当前进行中的拖动/缩放清理函数，确保任何路径都能移除遮罩 */
    let activeFinish: (() => void) | null = null;

    const applyBounds = (next: Bounds): void => {
        bounds = clampBounds(next);
        surface.style.left = `${bounds.left}px`;
        surface.style.top = `${bounds.top}px`;
        surface.style.width = `${bounds.width}px`;
        surface.style.height = `${bounds.height}px`;
    };
    applyBounds(bounds);
    window.addEventListener('resize', () => applyBounds(bounds));

    let open = false;
    const postOpen = (): void => {
        frame.contentWindow?.postMessage({ target: OVERLAY_MESSAGE_TARGET, kind: 'open', open }, '*');
    };
    const setOpen = (next: boolean): void => {
        if (!next) activeFinish?.();
        open = next;
        // display:none 而不是 visibility：隐藏时焦点必须离开 iframe，否则按键还会
        // 送进看不见的面板
        host.style.display = next ? 'block' : 'none';
        postOpen();
    };

    /**
     * 从某条边/某个角拖动后的几何。对面那条边保持不动，动的那条边夹在
     * 「视口留白」与「最小尺寸」之间。
     */
    const resizeFrom = (start: Bounds, dir: ResizeDirection, dx: number, dy: number): Bounds => {
        const right = start.left + start.width;
        const bottom = start.top + start.height;
        let { left, top, width, height } = start;
        if (dir.includes('w')) {
            left = clamp(start.left + dx, MARGIN_PX, right - MIN_WIDTH_PX);
            width = right - left;
        } else if (dir.includes('e')) {
            width = clamp(right + dx, start.left + MIN_WIDTH_PX, window.innerWidth - MARGIN_PX) - start.left;
        }
        if (dir.includes('n')) {
            top = clamp(start.top + dy, MARGIN_PX, bottom - MIN_HEIGHT_PX);
            height = bottom - top;
        } else if (dir.includes('s')) {
            height = clamp(bottom + dy, start.top + MIN_HEIGHT_PX, window.innerHeight - MARGIN_PX) - start.top;
        }
        return clampBounds({ left, top, width, height });
    };

    const cursorFor = (dir: ResizeDirection): string => {
        if (dir === 'n' || dir === 's') return 'ns-resize';
        if (dir === 'e' || dir === 'w') return 'ew-resize';
        if (dir === 'ne' || dir === 'sw') return 'nesw-resize';
        return 'nwse-resize';
    };

    /*
     * 手势：面板页在标题栏拖动超过阈值或任一条边按下时把起始屏幕坐标报过来，
     * 这里盖一层透明遮罩接管后续指针事件。屏幕坐标在两份文档里是同一套，
     * 位移直接用差值。
     */
    const beginGesture = (
        gesture: { mode: 'drag' } | { mode: 'resize'; dir: ResizeDirection },
        origin: { x: number; y: number },
    ): void => {
        activeFinish?.();
        touched = true;
        const start = bounds;
        const shield = document.createElement('div');
        shield.style.cssText = [
            'position:fixed',
            'inset:0',
            'pointer-events:auto',
            `cursor:${gesture.mode === 'drag' ? 'grabbing' : cursorFor(gesture.dir)}`,
        ].join(';');
        shadow.append(shield);

        let finished = false;
        const onMove = (event: PointerEvent): void => {
            // 在窗口外松开鼠标时收不到 pointerup，回来一移动就自愈，否则遮罩一直挡着
            if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
                finish();
                return;
            }
            const dx = event.screenX - origin.x;
            const dy = event.screenY - origin.y;
            applyBounds(gesture.mode === 'drag'
                ? { ...start, left: start.left + dx, top: start.top + dy }
                : resizeFrom(start, gesture.dir, dx, dy));
        };
        const finish = (): void => {
            if (finished) return;
            finished = true;
            if (activeFinish === finish) activeFinish = null;
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', finish, true);
            window.removeEventListener('pointercancel', finish, true);
            window.removeEventListener('blur', finish);
            window.removeEventListener('mouseup', finish, true);
            shield.remove();
            if (!contextAlive()) return;
            try {
                void chrome.storage.local.set({ [BOUNDS_KEY]: bounds }).catch(() => undefined);
            } catch { /* 上下文在读完这句之前失效：位置不落盘而已 */ }
        };
        activeFinish = finish;
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', finish, true);
        window.addEventListener('pointercancel', finish, true);
        window.addEventListener('mouseup', finish, true);
        window.addEventListener('blur', finish);
    };

    frame.addEventListener('load', postOpen);
    window.addEventListener('message', (event: MessageEvent) => {
        const data = event.data as (OverlayHostMessage & { target?: string }) | null;
        if (data?.target !== OVERLAY_MESSAGE_TARGET) return;
        if (!contextAlive()) return;
        if (data.kind === 'close') setOpen(false);
        else if (data.kind === 'gesture-end') activeFinish?.();
        else if (data.kind === 'drag-start') beginGesture({ mode: 'drag' }, { x: data.x, y: data.y });
        else if (data.kind === 'resize-start') beginGesture({ mode: 'resize', dir: data.dir }, { x: data.x, y: data.y });
    });

    // 上次的几何落盘：没读到就保持默认位置
    if (contextAlive()) {
        try {
            void chrome.storage.local.get(BOUNDS_KEY)
                .then((got) => {
                    const raw = got[BOUNDS_KEY] as Partial<Bounds> | undefined;
                    if (touched || !raw) return;
                    const values = [raw.left, raw.top, raw.width, raw.height];
                    if (values.every((n) => typeof n === 'number' && Number.isFinite(n))) {
                        applyBounds(raw as Bounds);
                    }
                })
                .catch(() => undefined);
        } catch { /* 上下文已失效：用默认位置 */ }
    }

    return { toggle: () => setOpen(!open), alive: contextAlive };
};

const existing = window.__thePlayAgentOverlay;
if (existing?.alive()) {
    existing.toggle();
} else {
    const handle = mountOverlay();
    window.__thePlayAgentOverlay = handle;
    // 首次注入即展开：SW 只负责把脚本送进来，展开/收起由这里决定
    handle.toggle();
}
