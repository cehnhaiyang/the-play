// README: 把 /export 一节改写成「relay 落盘」版(不再是 zip 下载), 并补上目录结构与局限
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/README.md';
let src = fs.readFileSync(P, 'utf8');
const rep = [];
function sub(name, from, to) {
  const n = src.split(from).length - 1;
  if (n !== 1) throw new Error('[' + name + '] 期望 1 处, 实际 ' + n);
  src = src.split(from).join(to);
  rep.push(name + ' ok');
}

// 1) 接口表那一行: 不再是 zip 下载
sub('route',
  '| `GET /export?conv=<id>` | **导出当前会话**：整条会话 → 一个 md + 图片 jpg，打包成 zip 由页面下载（只读，不触发生成） |',
  '| `GET /export?conv=<id>` | **导出当前会话**：整条会话 → 一个 md + 图片 jpg，落盘到 `gemini/exports/`（只读，不触发生成） |');

// 2) 整节替换
const START = '## 导出会话（md + 图片）\n';
const END = '## 工作原理（关键点）\n';
const a = src.indexOf(START), b = src.indexOf(END);
if (a < 0 || b < 0 || b < a) throw new Error('导出会话一节定位失败');
const NEW = `## 导出会话（md + 图片）

把**页面当前所在的这条会话**整体导出：所有消息写进一个 \`.md\`，会话里的图片导出成 \`.jpg\`，并在 md 的对应位置留占位符。纯读 DOM，不触发生成、不改会话历史，可反复调用。

\`\`\`bash
# 导出页面当前所在的会话
curl "http://127.0.0.1:8787/export"

# 指定会话(不是当前会话时会先切过去, 需要侧栏可展开)
curl "http://127.0.0.1:8787/export?conv=c_e99336278874ef07"

# 大图多时可放宽扩展侧等待(毫秒, 默认 120000, 上限 180000)
curl "http://127.0.0.1:8787/export?timeout=180000"
\`\`\`

返回（文件已经写在磁盘上，路径可直接用）：

\`\`\`json
{"ok":true,"conv":"c_e99336278874ef07","title":"阴阳师百闻牌游戏概览",
 "dir":"D:\\\\the-play\\\\sandbox\\\\gemini\\\\exports\\\\阴阳师百闻牌游戏概览-20260221-143012",
 "md":"D:\\\\…\\\\阴阳师百闻牌游戏概览-20260221-143012\\\\阴阳师百闻牌游戏概览.md",
 "md_bytes":27943,
 "images":[{"name":"img-1.jpg","path":"D:\\\\…\\\\img-1.jpg","bytes":158074,"w":1248,"h":832}],
 "messages":{"user":23,"model":23},"ms":1830}
\`\`\`

落盘结构（md 与图片**同目录**，占位符是相对路径，解压/搬走后仍指得到）：

\`\`\`
gemini/exports/阴阳师百闻牌游戏概览-20260221-143012/
├── 阴阳师百闻牌游戏概览.md
└── img-1.jpg
\`\`\`

md 长这样：

\`\`\`markdown
# 阴阳师百闻牌游戏概览

- 会话 ID：c_e99336278874ef07
- 导出时间：20260221-143012
- 消息数：用户 23 · Gemini 23
- 图片数：1（同目录 img-1.jpg … img-N.jpg，N = 图片数）

---

## 用户 1

> 附件：对话.md

先看看这个文件

## Gemini 1

看完了，脉络非常清晰——……
**加粗**、\`行内代码\`、列表、表格、代码块、引用都会保留。

![图片 1](img-1.jpg)
\`\`\`

几个必须知道的实现约束（都是实测踩出来的）：

- **为什么由 relay 写盘，而不是让页面直接触发浏览器下载**：md 与图片必须落在同一目录，\`![](img-1.jpg)\` 才指得到；而连续触发多个 \`<a download>\` 会被浏览器的「多文件下载」拦截挡掉，只会落下第一个文件（那就得自己打 zip，用户拿到的是压缩包而不是文件）。另外后台标签页里程序化下载会不会被拦，无法在看不到下载目录的情况下确认；而 relay 写盘是可读可查的事实，路径能直接回给调用方。
- **图片怎么取**：会话里的图片有两种链接，取法不同。
  - \`blob:\` → 页面内 \`fetch\` 被 CSP 拦（实测 \`Failed to fetch\`），只能用 \`<canvas>\` 重编码为 jpeg。
  - \`https://\`（\`lh3.googleusercontent.com\` 等）→ 直接 canvas 会被标脏（该域不回 CORS 头，\`toDataURL\` 抛 \`SecurityError\`），故先 \`fetch(src, {credentials:'include'})\` 再画到 canvas。
  - 重编码为 jpeg 前铺一层白底：jpg 没有透明通道，否则透明区会变黑。
- **哪些图会被排除**：附件类型图标（\`drive-thirdparty.googleusercontent.com\`，32×32）、步骤品牌 logo（\`www.gstatic.com\`，192×192）、短边小于 120px 的图、以及位于按钮/页脚等装饰区域的图。只导「回答里真正的内容图」。
- **表格必须按容器递归**：真机上表格外面套着 \`table-block > response-element > div\`，这些自定义元素都不在块级白名单里，按标签名判断会把整张表压成一行无结构文字（第一版就踩到了）。现在容器判据改为「含块级后代」。
- **屏幕阅读器标签要跳过**：\`user-query\` 里的 \`.cdk-visually-hidden\` 是「你说 …」，不跳过就会在每条提问前多一句重复；\`model-response\` 里的「Gemini 说」同理。
- **附件只列文件名**：同一附件在 DOM 里出现两处（\`aria-label="对话.md"\` 与标签文本「对话」），只保留带扩展名的那个。
- **局限**：思考块不导出（免费账号该字段恒为空）；\`sources-list\`（网页来源）导出时是空壳，不导出；图片一律转 jpeg，原本是 png/webp 的会重新编码，透明背景变白底；文件名取自侧栏标题（侧栏未展开时退用第一条提问）。

`;
src = src.slice(0, a) + NEW + src.slice(b);
rep.push('section ok');

// 3) 目录结构补 exports/
sub('tree',
  '├── relay.js                     本地转发器(Node,零依赖)',
  '├── relay.js                     本地转发器(Node,零依赖)\n├── exports/                     /export 的落盘目录(md + jpg, 每次一个子目录)');

fs.writeFileSync(P, src, 'utf8');
console.log(rep.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
