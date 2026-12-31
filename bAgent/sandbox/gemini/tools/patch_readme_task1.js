const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/README.md';
let src = fs.readFileSync(P, 'utf8');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

sub('head', 1,
  '请求体的 `model` 只认这 4 个名字（都落到官方「基础」档，不会误进付费 PLUS/ADVANCED 档）。免费账号里 `auto` 与 `flash-lite` 是同一个底层档：\n\n' +
  '| `model` | 底层 modeId | 底层家族 | 免费账号 |\n' +
  '|---|---|---|---|\n' +
  '| `auto`（默认） | `cf41b0e0dd7d53e5` | flash-lite | ✅ 可用（唯一可选档） |\n' +
  '| `flash-lite` | `cf41b0e0dd7d53e5` | flash-lite | ✅ 与 auto 同档 |\n' +
  '| `flash` | `fbb127bbb056c959` | flash | ⚠️ 需付费，免费账号会被服务端兜底 |\n' +
  '| `pro` | `9d8ca3786ebdfbea` | pro | ⚠️ 需付费，免费账号会被服务端兜底 |\n',
  '请求体的 `model` 只认这 5 个名字（`auto` / `flash-lite` / `flash` / `pro` 落到官方「基础」档，不会误进付费 PLUS/ADVANCED 档；`task_1` 是任务界面那档）。免费账号里 `auto` 与 `flash-lite` 是同一个底层档：\n\n' +
  '| `model` | 底层 modeId | 底层家族 | 免费账号 |\n' +
  '|---|---|---|---|\n' +
  '| `auto`（默认） | `cf41b0e0dd7d53e5` | flash-lite | ✅ 可用（唯一可选档） |\n' +
  '| `flash-lite` | `cf41b0e0dd7d53e5` | flash-lite | ✅ 与 auto 同档 |\n' +
  '| `flash` | `fbb127bbb056c959` | flash | ⚠️ 需付费，免费账号会被服务端兜底 |\n' +
  '| `pro` | `9d8ca3786ebdfbea` | pro | ⚠️ 需付费，免费账号会被服务端兜底 |\n' +
  '| `task_1` | `cf41b0e0dd7d53e5` | flash-lite（**任务界面 Helium**） | ✅ 可用，`served` 返回 `Helium` |\n');

sub('task1 note', 1,
  '> 别名（`gemini-flash` / `gemini-pro` / `gemini-flash-lite`）与原始 16 位 id 也能识别，其余值回落到 `auto`。\n' +
  '> `flash` / `pro` 的 id 已内置，付费账号可直接用；免费账号调用会退回自动档或报错，属套餐限制。\n',
  '> 别名（`gemini-flash` / `gemini-pro` / `gemini-flash-lite` / `task-1`）与原始 16 位 id 也能识别，其余值回落到 `auto`。\n' +
  '> `flash` / `pro` 的 id 已内置，付费账号可直接用；免费账号调用会退回自动档或报错，属套餐限制。\n' +
  '> **`task_1` 不是 modelId**：Helium 属于「任务」界面，靠 `inner[49] = userSelectedFeatureMode = 40` 切换\n' +
  '> （前端源码 `_.eHe = function(a,b){ return _.Og(a,50,b) }`，第 50 位字段 = JSON 下标 49）。\n' +
  '> 其余字段（短模型头、modeId `cf41…`、modelNum 6）与 `auto` 完全相同；实测响应 `payload[42]` 为 `Helium`。\n');

sub('version', 1,
  '  当前 `page.js PB=37` · `bridge.js BUILD=27` · `relay.js EXPECT_BUILD=27 EXPECT_PB=37`。',
  '  当前 `page.js PB=38` · `bridge.js BUILD=27` · `relay.js EXPECT_BUILD=27 EXPECT_PB=38`。');

fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
