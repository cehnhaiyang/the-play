// relay.js: /export 应答改为「把 md 与 jpg 落盘, 再把路径回给调用方」
//   上一版只把 page.js 的回执原样透传; 现在导出物要真的成为磁盘上的文件。
//   目录: gemini/exports/<标题>-<时间戳>/  里面是 <标题>.md 与 img-N.jpg(占位符指向同目录, 故必须同目录)。
const fs = require('fs');
const P = 'D:/the-play/sandbox/gemini/relay.js';
let src = fs.readFileSync(P, 'utf8');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}

// 1) 落盘目录常量, 紧跟下载目录
sub('EXPORT_DIR', 1,
  "const DOWNLOAD_DIR = pathMod.join(__dirname, 'downloads');",
  "const DOWNLOAD_DIR = pathMod.join(__dirname, 'downloads');\n// 导出落盘目录: 与 relay.js 同级的 exports/<会话>-<时间戳>/\nconst EXPORT_DIR = pathMod.join(__dirname, 'exports');");

// 2) 文件名白名单化(与 /upload 同一套思路): 它来自页面标题, 可能含中文, 但要挡住 / \\ .. 与控制字符
sub('safeName', 1,
  "// ── 命令行反馈 ──────────────────────────────────────────────────────────────",
  [
    "// 导出落盘用的文件名清洗: 去掉路径分隔符与控制字符, 拒绝以点开头, 并限制长度。",
    "//   中文保留(文件名要能读), 只挡\"能穿越目录\"与\"Windows 非法\"的字符。",
    "function safeFileName(s, fallback) {",
    "    let t = String(s == null ? '' : s).replace(/[\\\\/:*?\"<>|\\u0000-\\u001f]/g, '_').replace(/\\s+/g, ' ').trim();",
    "    t = t.replace(/^\\.+/, '');",
    "    if (t.length > 60) t = t.slice(0, 60).trim();",
    "    return t || fallback;",
    "}",
    "",
    "// ── 命令行反馈 ──────────────────────────────────────────────────────────────",
  ].join('\n'));

// 3) notify: 落盘 + 回路径
sub('notify', 1,
  [
    "        tasks[id].notify = () => {",
    "            const t = tasks[id];",
    "            if (!t) return;",
    "            clearTimeout(guard);",
    "            let rep = null;",
    "            try { rep = JSON.parse(t.text || 'null'); } catch (e) { rep = { ok: false, err: '回传非 JSON: ' + String(t.text || '').slice(0, 160) }; }",
    "            log('[导出] ' + id + ' conv=' + (convId || '(当前会话)') + ' -> ' + (rep && rep.ok ? ('zip=' + rep.zip + ' ' + rep.bytes + 'B 图' + ((rep.images || []).length) + '张') : ('失败: ' + ((rep && rep.err) || '?'))));",
    "            sendJson(res, 200, rep || { ok: false, err: '空响应' });",
    "            delete tasks[id];",
    "        };",
  ].join('\n'),
  [
    "        tasks[id].notify = () => {",
    "            const t = tasks[id];",
    "            if (!t) return;",
    "            clearTimeout(guard);",
    "            let rep = null;",
    "            try { rep = JSON.parse(t.text || 'null'); } catch (e) { rep = { ok: false, err: '回传非 JSON: ' + String(t.text || '').slice(0, 160) }; }",
    "            if (!rep || !rep.ok) {",
    "                log('[导出] ' + id + ' conv=' + (convId || '(当前会话)') + ' 失败: ' + ((rep && rep.err) || '?'));",
    "                sendJson(res, 200, rep || { ok: false, err: '空响应' });",
    "                delete tasks[id];",
    "                return;",
    "            }",
    "            // 落盘: 一个目录装 md + 全部 jpg —— 占位符 ![图片 N](img-N.jpg) 是相对路径, 必须同目录才指得到。",
    "            //   图片的 base64 只在这里用一次, 之后从应答里剔除: 回给调用方的是路径, 不是几百 KB 的 base64。",
    "            let out = null;",
    "            try {",
    "                const dir = pathMod.join(EXPORT_DIR, safeFileName(rep.base, 'gemini-chat-' + id));",
    "                fs.mkdirSync(dir, { recursive: true });",
    "                const mdName = safeFileName(rep.md_name, 'chat.md');",
    "                const mdPath = pathMod.join(dir, mdName.endsWith('.md') ? mdName : mdName + '.md');",
    "                fs.writeFileSync(mdPath, String(rep.md || ''), 'utf8');",
    "                const imgs = [];",
    "                for (const im of (rep.images || [])) {",
    "                    const nm = safeFileName(im && im.name, 'img.jpg');",
    "                    const p = pathMod.join(dir, nm);",
    "                    fs.writeFileSync(p, Buffer.from(String((im && im.b64) || ''), 'base64'));",
    "                    imgs.push({ name: nm, path: p, bytes: fs.statSync(p).size, w: im.w || 0, h: im.h || 0 });",
    "                }",
    "                out = {",
    "                    ok: true, conv: rep.conv || convId || null, title: rep.title || '',",
    "                    dir: dir, md: mdPath, md_bytes: fs.statSync(mdPath).size,",
    "                    images: imgs, messages: rep.messages || null, ms: rep.ms || null,",
    "                };",
    "                log('[导出] ' + id + ' ' + out.md + ' (' + out.md_bytes + 'B) + 图' + imgs.length + '张');",
    "            } catch (e) {",
    "                log('[导出] ' + id + ' 落盘失败: ' + e.message);",
    "                out = { ok: false, err: '写盘失败: ' + e.message, title: rep.title || '', conv: rep.conv || null };",
    "            }",
    "            sendJson(res, 200, out);",
    "            delete tasks[id];",
    "        };",
  ].join('\n'));

fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
