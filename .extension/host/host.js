'use strict';

/**
 * 最小 native messaging host：只提供 sandbox 能力。
 *
 * Chrome 以 stdio 拉起本进程，帧格式是 4 字节小端长度 + UTF-8 JSON；
 * 不能用 readline 按行读。与 Electron 应用无关，也不转发 TCP。
 */
const path = require('node:path');
const { handle } = require('./sandbox');

const HOST_NAME = 'com.bagent.host';

/**
 * 沙盒根目录：插件根目录（`.extension`）下的 `sandbox/`，固定，不提供配置。
 *
 * 按本文件位置解析：本文件在 <插件根>/host/ 下，上一级就是插件根，不写死盘符。
 */
const SANDBOX_ROOT = path.join(__dirname, '..', 'sandbox');

const send = (message) => {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    const frame = Buffer.allocUnsafe(4 + body.length);
    frame.writeUInt32LE(body.length, 0);
    body.copy(frame, 4);
    process.stdout.write(frame);
};

let inbound = Buffer.alloc(0);

const onMessage = async (message) => {
    try {
        if (!message || message.kind !== 'sandbox') {
            throw new Error(`Unknown host request: ${message && message.kind}`);
        }
        const result = await handle(message.request, SANDBOX_ROOT);
        send({ id: message.id ?? null, ok: true, result });
    } catch (error) {
        send({ id: message && message.id != null ? message.id : null, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
};

process.stdin.on('data', (chunk) => {
    inbound = Buffer.concat([inbound, chunk]);
    for (;;) {
        if (inbound.length < 4) return;
        const length = inbound.readUInt32LE(0);
        if (length > 64 * 1024 * 1024) {
            process.stderr.write(`[${HOST_NAME}] frame too large: ${length}\n`);
            process.exit(1);
        }
        if (inbound.length < 4 + length) return;
        const body = inbound.subarray(4, 4 + length).toString('utf8');
        inbound = inbound.subarray(4 + length);
        let parsed;
        try {
            parsed = JSON.parse(body);
        } catch (error) {
            send({ id: null, ok: false, error: `Invalid JSON: ${error.message}` });
            continue;
        }
        void onMessage(parsed);
    }
});
