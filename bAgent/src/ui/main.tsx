import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OVERLAY_MESSAGE_TARGET } from '../domain/messages';
import type { OverlayPanelMessage } from '../domain/messages';
import { AgentPanel } from './AgentPanel';
import { postToOverlayHost } from './panel-kit';
import { Settings } from './Settings';

const Root = () => {
    const [settingsOpen, setSettingsOpen] = useState(false);
    /** 浮层是否展开。默认展开：首次注入后 SW 就把它展开 */
    const [open, setOpen] = useState(true);
    /** 作为独立页面打开时没有宿主浮层，关闭按钮与 Esc 都不出现 */
    const inFrame = window.parent !== window;

    useEffect(() => {
        if (!inFrame) return;
        const onMessage = (event: MessageEvent) => {
            const data = event.data as (OverlayPanelMessage & { target?: string }) | null;
            if (data?.target !== OVERLAY_MESSAGE_TARGET || data.kind !== 'open') return;
            setOpen(Boolean(data.open));
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [inFrame]);

    const close = useCallback(() => {
        postToOverlayHost({ kind: 'close' });
    }, []);

    useEffect(() => {
        if (!inFrame) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') close();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [inFrame, close]);

    return (
        <div className="relative flex h-full w-full flex-col">
            <div className="min-h-0 flex-1">
                <AgentPanel
                    open={open}
                    onOpenSettings={() => setSettingsOpen(true)}
                    onClose={inFrame ? close : undefined}
                />
            </div>
            {settingsOpen && (
                <div className="absolute inset-0 z-40">
                    <Settings onBack={() => setSettingsOpen(false)} />
                </div>
            )}
        </div>
    );
};

const root = document.getElementById('root');
if (root) createRoot(root).render(<Root />);
