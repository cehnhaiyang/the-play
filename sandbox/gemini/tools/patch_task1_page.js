// 方案A: 在 page.js 增加可选模型 task_1(任务界面 / featureMode=40) + PB 37 -> 38
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
let src = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

// 1) PB 37 -> 38
sub('PB', 1, '    var PB = 37;', '    var PB = 38;');

// 2) 档位表加 task_1
sub('TIER', 1,
  "        'flash':      { modeId: 'fbb127bbb056c959', modelNum: 1, capTail: 1 },\n" +
  "        'pro':        { modeId: '9d8ca3786ebdfbea', modelNum: 3, capTail: 1 }\n" +
  '    };',
  "        'flash':      { modeId: 'fbb127bbb056c959', modelNum: 1, capTail: 1 },\n" +
  "        'pro':        { modeId: '9d8ca3786ebdfbea', modelNum: 3, capTail: 1 },\n" +
  "        // task_1: 任务界面(「任务」分段)的 Helium 档。它不是 modelId, 而是\n" +
  "        //   inner[49] = userSelectedFeatureMode = 40 (前端 _.eHe = _.Og(a,50,b))。\n" +
  "        //   modeId/modelNum 与 auto 同, 靠 featureMode 把请求切进 Helium。\n" +
  "        'task_1':     { modeId: 'cf41b0e0dd7d53e5', modelNum: 6, capTail: 1, featureMode: 40 }\n" +
  '    };');

// 3) normalizeTier 别名
sub('normalizeTier', 1,
  "        if (/^(gemini[-_ ]?)?pro$/.test(k)) return 'pro';\n",
  "        if (/^(gemini[-_ ]?)?pro$/.test(k)) return 'pro';\n" +
  "        if (/^task[-_ ]?1$/.test(k)) return 'task_1';\n");

// 4) tierSpec 带出 featureMode
sub('tierSpec', 1,
  '        return { tier: t, modeId: s.modeId, modelNum: s.modelNum, capTail: s.capTail };',
  '        return { tier: t, modeId: s.modeId, modelNum: s.modelNum, capTail: s.capTail, featureMode: s.featureMode };');

// 5) buildInner 增加 featureMode 参数
sub('buildInnerSig', 1,
  '    function buildInner(prompt, lang, cid, rid, rcid, modelNum, extThink) {',
  '    function buildInner(prompt, lang, cid, rid, rcid, modelNum, extThink, featureMode) {');
sub('buildInnerSet', 1,
  '        a[80] = extThink ? 2 : 1;\n        a[59] = uuidUpper();',
  '        a[80] = extThink ? 2 : 1;\n' +
  '        // 第 50 位(userSelectedFeatureMode): 前端 _.eHe = _.Og(a,50,b), 落到 JSON 数组下标 49。\n' +
  '        //   实测: 仅此一项 = 40, 其余(短模型头 + modeId cf41…)不变, 服务端返回 served="Helium"。\n' +
  '        if (featureMode != null) a[49] = featureMode;\n' +
  '        a[59] = uuidUpper();');

// 6) directGenerate 传下去
sub('directGenerate', 1,
  "        var inner = buildInner(prompt, lang, opts.cid || '', opts.rid || '', opts.rcid || '', modelNum, !!opts.extendedThinking);",
  "        var inner = buildInner(prompt, lang, opts.cid || '', opts.rid || '', opts.rcid || '', modelNum, !!opts.extendedThinking, spec.featureMode);");

fs.writeFileSync(P, src.replace(/\n/g, '\r\n'), 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
