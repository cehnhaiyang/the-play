'use strict';

/** 看一眼台账 / 会话映射里现在有什么 */

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');

function load(rel) {
  const f = path.join(ROOT, rel);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}

const ledger = load('data/created-conversations.json');
const sessions = load('data/sessions.json');

console.log('── created-conversations.json ──');
if (!ledger) console.log('  (不存在)');
else {
  console.log(`  条目数: ${ledger.items.length}`);
  ledger.items.forEach((it, i) => {
    console.log(`  [${i + 1}] ${it.conversationId}  ${new Date(it.createdAt).toLocaleString()}  「${it.label}」  model=${it.model}`);
  });
}

console.log('\n── sessions.json ──');
if (!sessions) console.log('  (不存在)');
else {
  const entries = sessions.entries || [];
  console.log(`  条目数: ${entries.length}`);
  const ids = [...new Set(entries.map(e => e.conversationId))];
  console.log(`  不同 conversation_id: ${ids.length}`);
  ids.slice(0, 10).forEach((id, i) => console.log(`  [${i + 1}] ${id}`));
}
