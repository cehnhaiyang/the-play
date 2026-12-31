'use strict';

/** 独立插件产物自检：每个 manifest 引用的文件都真实存在，key 与 host 一致。 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const extDir = path.join(__dirname, '..');
const dist = path.join(extDir, 'dist');
const mf = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));

assert.equal(mf.manifest_version, 3);
assert.equal(typeof mf.key, 'string', '独立扩展必须有固定 key，否则 host 的 allowed_origins 随加载路径变化');
for (const file of [
    mf.background.service_worker,
    'panel.html',
    'content.js',
    'offscreen.html',
]) {
    assert.ok(fs.existsSync(path.join(dist, file)), `产物缺少 ${file}`);
}
for (const perm of ['storage', 'unlimitedStorage', 'tabs', 'webNavigation', 'cookies', 'scripting', 'debugger', 'offscreen', 'nativeMessaging']) {
    assert.ok(mf.permissions.includes(perm), `manifest 缺少权限 ${perm}`);
}
assert.ok(
    (mf.web_accessible_resources || []).some((entry) => entry.resources.includes('panel.html')),
    'manifest 缺少 web_accessible_resources：面板 iframe 无法从页面加载',
);

const hash = crypto.createHash('sha256').update(Buffer.from(mf.key, 'base64')).digest().subarray(0, 16);
let id = '';
for (const byte of hash) id += String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 0x0f));
const hostMf = JSON.parse(fs.readFileSync(path.join(extDir, 'host', 'com.bagent.host.json'), 'utf8'));
assert.ok(hostMf.allowed_origins.includes(`chrome-extension://${id}/`),
    `host allowed_origins 与扩展 id ${id} 不符`);

console.log(`产物自检通过：id=${id}，入口=${mf.background.service_worker}, panel.html, content.js, offscreen.html`);
