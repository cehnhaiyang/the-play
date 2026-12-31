// 用最新的 snippet 重做 page.js 的导出功能段: 先摘掉上一次插入的整段, 再插入新段。
//   PB 已是 37, 不重复 +1(重复会白升版本号)。
// 起点标记取「行首注释 + 前缀」而不是整行: 段落标题里的后半句会随实现变化, 用它做锚会失配。
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/gemini-relay-extension/page.js';
const SNIP = 'D:/the-play/sandbox/gemini/tools/snippet_page_export.js';

let src = fs.readFileSync(P, 'utf8').replace(/\r\n/g, '\n');
const snip = fs.readFileSync(SNIP, 'utf8').replace(/\r\n/g, '\n').replace(/\s+$/, '\n');
const START = '    // ── 导出当前会话: 全部消息转 Markdown';
const END = '    // 时序即生效条件: 模型(账号级)与 等级/工具(会话级)分两次写, New chat 之后必须再写一次';

const a = src.indexOf(START);
if (a < 0) throw new Error('未找到旧插入段的起点');
const b = src.indexOf(END, a);
if (b < 0) throw new Error('未找到旧插入段的终点');
console.log('旧段 ' + (b - a) + ' 字符 -> 新段 ' + snip.length + ' 字符');
src = src.slice(0, a) + snip + src.slice(b);

const cnt = src.split(START).length - 1;
if (cnt !== 1) throw new Error('新段起点出现次数应为 1, 实际 ' + cnt);
if (src.indexOf('zipStore') >= 0) throw new Error('旧段残留: zipStore 仍在');
fs.writeFileSync(P, src.replace(/\n/g, '\r\n'), 'utf8');
console.log('bytes=' + fs.statSync(P).size);
