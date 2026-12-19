'use strict';

/**
 * 一次性清理：把「旧版网关走 /chatglm/backend-api/assistant/stream 时留下的」记录删掉。
 *
 * 为什么：那条线建的会话在网页端看不到正文（数据落在别的库），
 * 对应的会话映射复用下去会一直看不到内容，所以换成 chat/stream 后把它们清掉。
 *
 *   node tools/cleanup-old-endpoint.js [--dry]
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const dry = process.argv.includes('--dry');

// 旧端点时期（改端点之前）建的会话 —— 这些在网页端是空的，直接清掉
const OLD = new Set([
  '6b23c00d45f2be6491e11ec4',   // 最早那条（已不存在）
]);

const sessionsFile = path.join(ROOT, 'data', 'sessions.json');
const createdFile = path.join(ROOT, 'data', 'created-conversations.json');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// 1) sessions.json
{
  const raw = readJson(sessionsFile, { entries: [] });
  const list = Array.isArray(raw) ? raw : (raw.entries || []);
  const kept = list.filter(e => e && !OLD.has(e.conversationId));
  const removed = list.length - kept.length;
  console.log(`sessions.json: ${list.length} 条 → 保留 ${kept.length}，清掉 ${removed}`);
  if (!dry && removed) fs.writeFileSync(sessionsFile, `${JSON.stringify({ entries: kept }, null, 2)}\n`, 'utf8');
}

// 2) created-conversations.json
{
  const raw = readJson(createdFile, { items: [] });
  const list = raw.items || [];
  const kept = list.filter(e => e && !OLD.has(e.conversationId));
  const removed = list.length - kept.length;
  console.log(`created-conversations.json: ${list.length} 条 → 保留 ${kept.length}，清掉 ${removed}`);
  if (!dry && removed) fs.writeFileSync(createdFile, `${JSON.stringify({ items: kept }, null, 2)}\n`, 'utf8');
}

console.log(dry ? '（dry run，未写盘）' : '已清理');
