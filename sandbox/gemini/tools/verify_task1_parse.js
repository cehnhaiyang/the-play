// 从 page.js 里抠出 TIER/normalizeTier/tierSpec 三个函数体, 在 node 里真跑一遍, 验证 task_1 解析结果
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const src = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n');
const a = src.indexOf('    var TIER = {');
const b = src.indexOf('    // 旧 DOM 路(直连关闭时)');
if (a < 0 || b < 0) throw new Error('anchor not found');
const snippet = src.slice(a, b);
const fn = new Function(snippet + '\nreturn { TIER, TIER_DEFAULT, normalizeTier, tierSpec };');
const m = fn();
for (const k of ['auto', 'flash-lite', 'flash', 'pro', 'task_1', 'task-1', 'TASK_1', 'task_2', 'gpt-4o', '']) {
  const t = m.normalizeTier(k);
  const s = m.tierSpec(k);
  console.log(JSON.stringify(k) + ' -> tier=' + JSON.stringify(t) + ' spec=' + JSON.stringify(s));
}
