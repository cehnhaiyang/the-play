'use strict';

/** 本机沙箱 host 自检：按 Chrome native messaging 的真实帧协议驱动 host.js。 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const hostSrc = path.join(__dirname, '..', 'host');
/**
 * 按真实布局复制一份：host.js 把沙盒根解析成「本文件上一级 / sandbox」，
 * 放进临时目录跑才不会写进插件自己的 sandbox/。
 */
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-host-check-'));
const hostDir = path.join(tmpBase, 'extension', 'host');
fs.mkdirSync(hostDir, { recursive: true });
for (const file of ['host.js', 'sandbox.js']) {
    fs.copyFileSync(path.join(hostSrc, file), path.join(hostDir, file));
}
const tmpRoot = path.join(tmpBase, 'extension', 'sandbox');

const child = spawn(process.execPath, [path.join(hostDir, 'host.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
});

let buffer = Buffer.alloc(0);
const pending = [];

child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
        if (buffer.length < 4) return;
        const length = buffer.readUInt32LE(0);
        if (buffer.length < 4 + length) return;
        const message = JSON.parse(buffer.subarray(4, 4 + length).toString('utf8'));
        buffer = buffer.subarray(4 + length);
        const next = pending.shift();
        if (next) next(message);
    }
});

const send = (message) => new Promise((resolve) => {
    pending.push(resolve);
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    const frame = Buffer.allocUnsafe(4 + body.length);
    frame.writeUInt32LE(body.length, 0);
    body.copy(frame, 4);
    child.stdin.write(frame);
});

const main = async () => {
    let id = 0;
    const sandbox = (request) => send({ id: ++id, kind: 'sandbox', request });

    const list = await sandbox({ action: 'list', path: '.' });
    assert.equal(list.ok, true, 'list 应成功');
    assert.deepEqual(list.result.entries, []);

    const write = await sandbox({ action: 'write', path: 'a.txt', content: 'hello' });
    assert.equal(write.ok, true, 'write 应成功');
    assert.equal(write.result.bytes, 5);
    assert.equal(fs.existsSync(path.join(tmpRoot, 'a.txt')), true, '沙盒根应是插件根下的 sandbox/');

    const read = await sandbox({ action: 'read', path: 'a.txt' });
    assert.equal(read.result.content, 'hello');

    const edit = await sandbox({ action: 'edit', path: 'a.txt', old: 'hello', new: 'world' });
    assert.equal(edit.result.replaced, 1);

    const escape = await sandbox({ action: 'write', path: '../escape.txt', content: 'x' });
    assert.equal(escape.ok, true, 'host 传输层应正常回执');
    assert.ok(escape.result.error, '越界路径必须被沙箱拒绝');
    assert.equal(fs.existsSync(path.join(tmpRoot, '..', 'escape.txt')), false);

    const unknown = await send({ id: ++id, kind: 'other' });
    assert.equal(unknown.ok, false, '未知 kind 应报错');

    console.log('host 帧协议与沙箱边界自检通过');
};

main()
    .then(() => { child.kill(); fs.rmSync(tmpBase, { recursive: true, force: true }); })
    .catch((error) => {
        child.kill();
        fs.rmSync(tmpBase, { recursive: true, force: true });
        console.error(error);
        process.exitCode = 1;
    });
