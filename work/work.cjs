#!/usr/bin/env node
'use strict';

/* 墨 · 工作台的独立本地接驳器。
   浏览器从 file:// 无法跨域访问没有 CORS 头的模型接口，所以由本进程监听
   127.0.0.1，把 /api/proxy?url=... 的请求转发到真正的模型接口。
   只服务工作台本机页面，不改动回廊项目，也不依赖任何第三方包。 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { spawn } = require('node:child_process');

const HOST = '127.0.0.1';
const PORT = Number(process.env.WORK_RELAY_PORT) || 47821;
const APP = 'ink-workbench-relay';
const OPEN = process.argv.includes('--open');
const WORKBENCH_FILE = path.join(__dirname, 'work.html');
const CONTEXT_DIR = process.env.WORK_CONTEXT_DIR
    ? path.resolve(process.env.WORK_CONTEXT_DIR)
    : path.join(__dirname, 'context');
const UPSTREAM_TIMEOUT_MS = 300000;

const HOP_BY_HOP = new Set([
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
    'te', 'trailer', 'transfer-encoding', 'upgrade'
]);
const FORWARD_HEADERS = ['authorization', 'content-type', 'accept', 'content-length', 'user-agent'];

function isAllowedOrigin(origin) {
    if (origin === 'null') return true;
    if (!origin) return false;
    try {
        const u = new URL(origin);
        return (u.protocol === 'http:' || u.protocol === 'https:') &&
            (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
    } catch (_) {
        return false;
    }
}

function corsHeaders(origin) {
    if (!origin || !isAllowedOrigin(origin)) return {};
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Expose-Headers': '*',
        'Vary': 'Origin'
    };
}

function sendJson(res, status, payload, origin) {
    if (res.headersSent) return;
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        ...corsHeaders(origin)
    });
    res.end(body);
}

/* ── 模型调用留痕：每次模型收到的完整上下文与完整响应写入 context/<时间戳>.md ── */
const pad2 = num => String(num).padStart(2, '0');
const pad3 = num => String(num).padStart(3, '0');
function stampOf(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}_${pad2(date.getHours())}-${pad2(date.getMinutes())}-${pad2(date.getSeconds())}-${pad3(date.getMilliseconds())}`;
}
function humanTime(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
}
function fenceFor(text) {
    let longest = 0, run = 0;
    for (const ch of String(text)) {
        if (ch === '`') { run += 1; if (run > longest) longest = run; }
        else run = 0;
    }
    return '`'.repeat(Math.max(3, longest + 1));
}
function prettyJson(text) {
    try { return JSON.stringify(JSON.parse(text), null, 2); }
    catch (_) { return text; }
}
function collectChatNode(node, out) {
    if (!node || typeof node !== 'object') return;
    if (typeof node.content === 'string') out.content += node.content;
    else if (Array.isArray(node.content)) {
        for (const part of node.content) {
            if (typeof part === 'string') out.content += part;
            else if (part && typeof part.text === 'string') out.content += part.text;
        }
    }
    if (typeof node.reasoning_content === 'string') out.thinking += node.reasoning_content;
    if (typeof node.reasoning === 'string') out.thinking += node.reasoning;
}
function collectResponsePayload(node, out) {
    if (!node || typeof node !== 'object') return;
    if (typeof node.output_text === 'string') out.content += node.output_text;
    if (!Array.isArray(node.output)) return;
    for (const item of node.output) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'reasoning' || item.type === 'reasoning_summary') {
            if (typeof item.text === 'string') out.thinking += item.text;
            if (Array.isArray(item.summary)) {
                for (const s of item.summary) {
                    if (typeof s === 'string') out.thinking += s;
                    else if (s && typeof s.text === 'string') out.thinking += s.text;
                }
            }
            if (Array.isArray(item.content)) {
                for (const part of item.content) {
                    if (part && typeof part.text === 'string') out.thinking += part.text;
                }
            }
            continue;
        }
        if (item.role === 'assistant' || item.type === 'message') {
            if (typeof item.content === 'string') out.content += item.content;
            else if (Array.isArray(item.content)) {
                for (const part of item.content) {
                    if (!part) continue;
                    if (typeof part.text === 'string') out.content += part.text;
                    else if (typeof part.refusal === 'string') out.content += part.refusal;
                }
            }
        }
    }
}
function decodeModelOutput(raw, contentType) {
    const out = { content: '', thinking: '' };
    if (!raw) return out;
    const looksSse = /text\/event-stream/i.test(contentType || '') || /^\s*data:/.test(raw);
    if (looksSse) {
        let finalResponse = null;
        for (const line of raw.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            let json;
            try { json = JSON.parse(payload); }
            catch (_) { continue; }
            if (typeof json.type === 'string' && json.type.startsWith('response.')) {
                if (json.type === 'response.output_text.delta' && typeof json.delta === 'string') out.content += json.delta;
                else if ((json.type === 'response.reasoning_summary_text.delta' || json.type === 'response.reasoning_text.delta') && typeof json.delta === 'string') out.thinking += json.delta;
                else if (json.type === 'response.completed') finalResponse = json.response || null;
                continue;
            }
            const choice = Array.isArray(json.choices) ? json.choices[0] : null;
            if (choice) {
                collectChatNode(choice.delta, out);
                collectChatNode(choice.message, out);
            }
        }
        if (finalResponse) {
            const fallback = { content: '', thinking: '' };
            collectResponsePayload(finalResponse, fallback);
            if (!out.content) out.content = fallback.content;
            if (!out.thinking) out.thinking = fallback.thinking;
        }
        return out;
    }
    try {
        const json = JSON.parse(raw);
        const choice = Array.isArray(json.choices) ? json.choices[0] : null;
        if (choice) {
            collectChatNode(choice.message, out);
            collectChatNode(choice.delta, out);
        }
        collectResponsePayload(json, out);
    } catch (_) { }
    return out;
}
function buildLogMarkdown(rec) {
    const reqBuf = Buffer.concat(rec.reqChunks);
    const resBuf = Buffer.concat(rec.resChunks);
    const reqRaw = reqBuf.toString('utf8');
    const resRaw = resBuf.toString('utf8');
    const reqPretty = prettyJson(reqRaw);
    const out = decodeModelOutput(resRaw, rec.contentType);
    let model = '';
    try {
        const parsed = JSON.parse(reqRaw);
        if (parsed && typeof parsed.model === 'string') model = parsed.model;
    } catch (_) { }
    const rows = [];
    rows.push('# 模型调用记录', '');
    rows.push(`- 时间：${humanTime(rec.startedAt)}${rec.finishedAt ? ' → ' + humanTime(rec.finishedAt) : ''}`);
    rows.push(`- 请求：${rec.method} ${rec.url}`);
    if (model) rows.push(`- 模型：${model}`);
    rows.push(`- 状态码：${rec.statusCode == null ? '（无响应）' : rec.statusCode}`);
    if (rec.contentType) rows.push(`- 响应类型：${rec.contentType}`);
    rows.push(`- 请求体：${reqBuf.byteLength} 字节，响应体：${resBuf.byteLength} 字节`);
    if (!rec.reqEnded) rows.push('- 注意：请求体未完整发送');
    if (rec.error) rows.push(`- 异常：${rec.error}`);
    rows.push('', '## 模型接收到的完整上下文', '');
    if (reqRaw) {
        const fence = fenceFor(reqPretty);
        rows.push(fence + 'json', reqPretty, fence);
    } else {
        rows.push('（空请求体）');
    }
    rows.push('', '## 模型返回的完整内容', '');
    if (out.content || out.thinking) {
        if (out.content) rows.push('### 正文', '', out.content, '');
        if (out.thinking) rows.push('### 思考内容', '', out.thinking, '');
    } else {
        rows.push('（响应中没有可解析的正文或思考文本，完整原始响应见下。）', '');
    }
    rows.push('## 原始响应（逐字保留）', '');
    if (resRaw) {
        const fence = fenceFor(resRaw);
        rows.push(fence + 'text', resRaw, fence);
    } else {
        rows.push('（空响应）');
    }
    rows.push('');
    return rows.join('\n');
}
async function writeContextLog(rec) {
    try {
        await fsp.mkdir(CONTEXT_DIR, { recursive: true });
        const markdown = buildLogMarkdown(rec);
        const base = stampOf(rec.startedAt);
        for (let n = 1; n <= 1000; n++) {
            const name = n === 1 ? base + '.md' : `${base}-${n}.md`;
            try {
                await fsp.writeFile(path.join(CONTEXT_DIR, name), markdown, { encoding: 'utf8', flag: 'wx' });
                return;
            } catch (err) {
                if (!err || err.code !== 'EEXIST') throw err;
            }
        }
    } catch (err) {
        console.error('写入 context 记录失败：', err && err.message ? err.message : err);
    }
}

function openWorkbench() {
    if (!fs.existsSync(WORKBENCH_FILE)) {
        console.error(`未找到工作台页面：${WORKBENCH_FILE}`);
        return;
    }
    const opts = { detached: true, stdio: 'ignore' };
    let child;
    if (process.platform === 'win32') {
        child = spawn('cmd.exe', ['/c', 'start', '', WORKBENCH_FILE], { ...opts, windowsHide: true });
    } else if (process.platform === 'darwin') {
        child = spawn('open', [WORKBENCH_FILE], opts);
    } else {
        child = spawn('xdg-open', [WORKBENCH_FILE], opts);
    }
    child.on('error', err => console.error('自动打开工作台失败：', err && err.message ? err.message : err));
    child.unref();
}

function proxy(req, res, targetUrl) {
    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin)) {
        sendJson(res, 403, { error: 'origin not allowed' }, origin);
        return;
    }

    let target;
    try {
        target = new URL(targetUrl);
    } catch (_) {
        sendJson(res, 400, { error: 'invalid target url' }, origin);
        return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        sendJson(res, 400, { error: 'target must be http or https' }, origin);
        return;
    }

    /* 只有模型调用（POST）需要留痕；/models 这类探活 GET 不记。 */
    const shouldLog = req.method === 'POST';
    const rec = shouldLog ? {
        startedAt: new Date(), finishedAt: null, method: req.method, url: target.href,
        reqChunks: [], resChunks: [], reqEnded: false, resEnded: false,
        statusCode: null, contentType: '', error: ''
    } : null;
    let finalized = false;
    const finishLog = () => {
        if (!rec || finalized) return;
        finalized = true;
        rec.finishedAt = new Date();
        void writeContextLog(rec);
    };

    /* 只转发模型接口需要的头；浏览器给本机中继的 Origin/Host 不带给上游。 */
    const headers = {};
    for (const name of FORWARD_HEADERS) {
        if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }

    const transport = target.protocol === 'https:' ? https : http;
    const upstream = transport.request(target, { method: req.method, headers }, upRes => {
        if (rec) {
            rec.statusCode = upRes.statusCode || 0;
            rec.contentType = String(upRes.headers['content-type'] || '');
            upRes.on('data', chunk => rec.resChunks.push(chunk));
            upRes.on('end', () => { rec.resEnded = true; finishLog(); });
            upRes.on('close', () => {
                if (!rec.resEnded) rec.error = rec.error || '上游响应未接收完整（连接提前关闭）';
                finishLog();
            });
        }
        const outHeaders = {};
        for (const [name, value] of Object.entries(upRes.headers)) {
            const key = name.toLowerCase();
            if (!HOP_BY_HOP.has(key) && !key.startsWith('access-control-')) outHeaders[name] = value;
        }
        Object.assign(outHeaders, corsHeaders(origin));
        res.writeHead(upRes.statusCode || 502, outHeaders);
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        upRes.pipe(res);
        upRes.on('error', err => {
            if (rec) {
                rec.error = rec.error || '上游响应出错：' + String((err && err.message) || err);
                finishLog();
            }
            if (!res.destroyed) res.destroy();
        });
    });

    upstream.setTimeout(UPSTREAM_TIMEOUT_MS, () => upstream.destroy(new Error('上游响应超时')));
    upstream.on('error', err => {
        if (rec) {
            rec.error = rec.error || '上游请求失败：' + String((err && err.message) || err);
            finishLog();
        }
        if (res.writableEnded) return;
        if (res.headersSent) { res.destroy(); return; }
        sendJson(res, 502, { error: 'upstream request failed: ' + String((err && err.message) || err) }, origin);
    });
    res.on('close', () => {
        if (!res.writableEnded) {
            upstream.destroy();
            if (rec) {
                rec.error = rec.error || '客户端中断，响应未接收完整';
                finishLog();
            }
        }
    });
    if (rec) {
        req.on('data', chunk => rec.reqChunks.push(chunk));
        req.on('end', () => { rec.reqEnded = true; });
    }
    req.on('error', err => {
        if (rec) {
            rec.error = rec.error || '客户端请求出错：' + String((err && err.message) || err);
            finishLog();
        }
        upstream.destroy();
    });
    req.on('close', () => {
        if (!req.complete) {
            if (rec) rec.error = rec.error || '客户端中断，请求未完整发送';
            upstream.destroy();
        }
    });
    req.pipe(upstream);
}

const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin)) {
        sendJson(res, 403, { error: 'origin not allowed' }, origin);
        return;
    }

    if (req.method === 'OPTIONS') {
        const requested = req.headers['access-control-request-headers'];
        res.writeHead(204, {
            ...corsHeaders(origin),
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': requested || 'Authorization, Content-Type, Accept',
            'Access-Control-Max-Age': '600',
            ...(req.headers['access-control-request-private-network'] === 'true'
                ? { 'Access-Control-Allow-Private-Network': 'true' } : {})
        });
        res.end();
        return;
    }

    let requestUrl;
    try {
        requestUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    } catch (_) {
        sendJson(res, 400, { error: 'invalid request url' }, origin);
        return;
    }

    if (requestUrl.pathname === '/health') {
        sendJson(res, 200, { ok: true, app: APP, port: PORT }, origin);
        return;
    }
    if (requestUrl.pathname !== '/api/proxy') {
        sendJson(res, 404, { error: 'not found' }, origin);
        return;
    }
    if (req.method !== 'GET' && req.method !== 'POST') {
        sendJson(res, 405, { error: 'method not allowed' }, origin);
        return;
    }
    const targetUrl = requestUrl.searchParams.get('url');
    if (!targetUrl) {
        sendJson(res, 400, { error: 'missing url parameter' }, origin);
        return;
    }
    proxy(req, res, targetUrl);
});

server.on('error', err => {
    if (err && err.code === 'EADDRINUSE') {
        console.error(`端口 ${PORT} 已被占用。请先关闭已经在运行的工作台接驳窗口，或结束占用该端口的程序。`);
    } else {
        console.error('工作台接驳服务启动失败：', err);
    }
    process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
    console.log(`墨 · 工作台本地接驳已启动：http://${HOST}:${PORT}/`);
    console.log('保持此窗口打开；关闭窗口即停止接驳。');
    if (OPEN) openWorkbench();
});

function shutdown() {
    server.close(() => process.exit(0));
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);