'use strict';

/**
 * SW 产物加载自检：按 dist/manifest.json 实际声明的权限构造 chrome mock，
 * 再求值 dist/service-worker.js 并触发面板消息路由。
 *
 * 权限表驱动 mock 的原因：Chrome 对未声明权限的命名空间直接给 undefined，
 * 若 mock 无条件补齐所有命名空间，清单漏声明权限的报错就会被自检掩盖。
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const dist = path.join(__dirname, '..', 'dist');
const perms = new Set(JSON.parse(require('node:fs').readFileSync(path.join(dist, 'manifest.json'), 'utf8')).permissions || []);
const has = (perm) => perms.has(perm);

const listeners = [];
const actionClicks = [];
const createdWindows = [];
global.chrome = {
    runtime: {
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: async () => ({ ok: true }),
        getURL: (file) => `chrome-extension://ifmfiodhjnokoofnillmcienlgpdmgkd/${file}`,
        connectNative: has('nativeMessaging')
            ? () => { throw new Error('Specified native messaging host not found'); }
            : undefined,
        lastError: null,
    },
    action: { onClicked: { addListener: (fn) => actionClicks.push(fn) } },
    windows: {
        create: async (details) => { createdWindows.push(details); return { id: 1 }; },
        update: async (id, details) => { focusedWindows.push({ id, details }); },
        update: async () => undefined,
    },
    storage: has('storage') ? {
        local: {
            get: async (k) => {
                if (k === 'agent-sessions') {
                    return { 'agent-sessions': { activeId: 's1', sessions: [{ id: 's1', title: '', autoTitle: '旧会话', createdAt: 1, messageCount: 1 }] } };
                }
                if (k === 'agent-messages:s1') {
                    return { [k]: [{ id: 'm1', role: 'notice', content: '中文提示', at: 1 }] };
                }
                return typeof k === 'string' ? { [k]: undefined } : {};
            },
            set: async () => undefined,
            remove: async () => undefined,
        },
        session: { get: async () => ({}) },
    } : undefined,
    tabs: has('tabs') ? {
        get: async () => { throw new Error('no tab'); },
        query: async () => [],
        create: async () => ({ id: 1 }),
        reload: async () => undefined,
        update: async () => undefined,
        onRemoved: { addListener: () => undefined },
    } : undefined,
    webNavigation: has('webNavigation') ? { onCompleted: { addListener: () => undefined } } : undefined,
    debugger: has('debugger') ? { attach: async () => undefined, sendCommand: async () => ({}) } : undefined,
    scripting: has('scripting') ? { executeScript: async () => [] } : undefined,
    cookies: has('cookies') ? { getAll: async () => [], set: async () => ({}), remove: async () => undefined } : undefined,
    offscreen: has('offscreen') ? { hasDocument: async () => false, createDocument: async () => undefined } : undefined,
};

require(path.join(dist, 'service-worker.js'));
assert.equal(listeners.length, 2);
assert.equal(actionClicks.length, 1, '应注册图标点击监听器');
const entry = listeners.find((fn) => fn.length >= 3);
assert.ok(entry, '应注册带 sendResponse 的消息监听器');

const ask = (message) => new Promise((resolve) => entry(message, {}, resolve));

const main = async () => {
    createdWindows.length = 0;
    actionClicks[0]({ id: 7, windowId: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(createdWindows.length, 1, '图标点击应创建一个面板窗口');
    assert.equal(createdWindows[0].type, 'popup');
    assert.equal(createdWindows[0].url, 'chrome-extension://ifmfiodhjnokoofnillmcienlgpdmgkd/panel.html');

    const state = await ask({ kind: 'get-state' });
    assert.ok(state.ok, `get-state 失败：${state.error}`);
    assert.ok(state.result.messages.some((m) => m.role === 'notice'), 'hydrate 应保留 role=notice 记录');

    const rules = await ask({ kind: 'tamper-get' });
    assert.ok(rules.ok, `tamper-get 失败：${rules.error}`);
    assert.ok(rules.result.rules, 'tamper-get 应返回 rules');

    const page = await ask({ kind: 'sniffer-active-page' });
    assert.ok(page.ok, `sniffer-active-page 失败：${page.error}`);
    assert.equal(typeof page.result.pageUrl, 'string');

    console.log('SW 加载与面板路由自检通过');
};

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
