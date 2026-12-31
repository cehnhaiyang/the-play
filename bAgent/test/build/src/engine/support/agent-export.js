"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseAgentSessionMarkdown = exports.exportAgentSession = exports.buildAgentSessionMarkdown = exports.agentSessionTitle = exports.AGENT_SESSION_TITLE_MAX = void 0;
const ids_1 = require("./ids");
/** 补零到两位 */
const pad2 = (value) => String(value).padStart(2, '0');
/** 本地时区时间戳：yyyy-MM-dd HH:mm:ss */
const formatDateTime = (at) => {
    const d = new Date(at);
    const date = [d.getFullYear(), pad2(d.getMonth() + 1), pad2(d.getDate())].join('-');
    const time = [pad2(d.getHours()), pad2(d.getMinutes()), pad2(d.getSeconds())].join(':');
    return `${date} ${time}`;
};
/** 只有时刻。段落标题用 —— 日期在文件头已经写过一遍了 */
const formatClock = (at) => formatDateTime(at).slice('yyyy-MM-dd '.length);
/** 文件名里不能出现的字符（Windows 最严格，一次列全）；控制字符一并换掉 */
const UNSAFE_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;
/**
 * 代码围栏：比正文里最长的一串反引号更长。
 *
 * 固定写 ``` 会在两种情况下把导出件写坏 —— Agent 常写生成 Markdown 的脚本，
 * 脚本本身就含 ```；返回值里带代码片段同理。围栏被提前闭合后，
 * 后面的内容会被整段当成代码或正文错位，而导出件看起来"没报错"。
 */
const fenceFor = (text) => {
    const runs = text.match(/`+/g) || [];
    const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
    return '`'.repeat(Math.max(3, longest + 1));
};
/** 代码块；lang 传空串即不带语法标记 */
const codeBlock = (text, lang) => {
    const fence = fenceFor(text);
    return `${fence}${lang}\n${text.replace(/\s+$/, '')}\n${fence}`;
};
/** 引用块：逐行加 ">"，空行写成 ">"，否则引用会在空行处断成两段 */
const blockquote = (text) => text.replace(/\s+$/, '').split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
/** 推理：折叠起来。一段推理动辄上万字，平铺会把正文彻底淹没 */
const reasoningBlock = (reasoning) => `<details>\n<summary>推理过程</summary>\n\n${blockquote(reasoning)}\n\n</details>`;
/** 段落标题：角色 + 关键标记 + 时刻 */
const sectionHeading = (message, index) => {
    const clock = formatClock(message.at);
    if (message.role === 'user')
        return `${index}. 用户 · ${clock}`;
    if (message.role === 'notice')
        return `${index}. 界面提示 · ${clock}`;
    // 压缩分界线既不是模型的发言也不是用户的提问。写成「助手」会让读到这份
    // 导出件的人（以及把它喂给别的模型的用户）以为那是模型说过的话
    if (message.compaction)
        return `${index}. 上下文压缩 · ${clock}`;
    if (message.role === 'assistant')
        return `${index}. 助手 · ${clock}`;
    const label = message.label || message.tool || '未知工具';
    return `${index}. 工具 ${label}${message.ok === false ? '（失败）' : ''} · ${clock}`;
};
/** token 数：只在有实测或估算值时写出来，没有就不占位置 */
const usageLine = (usage) => {
    if (!usage)
        return null;
    const approx = usage.estimated ? '~' : '';
    return `token：${approx}${usage.promptTokens} 输入 + ${approx}${usage.completionTokens} 输出 = ${approx}${usage.totalTokens}`;
};
/** 压缩记录的一行摘要说明 */
const compactionLine = (compaction) => `已压缩 ${compaction.coveredMessages} 条（${compaction.beforeTokens} → ${compaction.afterTokens} token）`
    + `${compaction.overBudget ? '，**压缩后仍超预算**' : ''}`;
/** 一条消息的正文块，顺序与界面一致 */
const sectionBody = (message, includeReasoning) => {
    const text = message.content.trim();
    // 压缩消息：正文就是摘要本身，另加一行说明它覆盖了什么
    if (message.compaction)
        return [`> ${compactionLine(message.compaction)}`, text];
    // 不带思考的导出只掐推理这一块：脚本与返回值是「发生了什么」，
    // 推理是「它当时怎么想的」，后者才是分享时要去掉的那部分
    const reasoning = includeReasoning && message.reasoning ? [reasoningBlock(message.reasoning)] : [];
    if (message.role === 'tool') {
        const body = [];
        if (text)
            body.push(text);
        body.push(...reasoning);
        if (message.script)
            body.push(`**脚本**\n\n${codeBlock(message.script, 'js')}`);
        // 返回值即使为空也写出来：界面上这张卡片永远有这一栏，
        // 省略会让「没有返回」和「没有这一步」在导出件里长得一样
        body.push(`**返回值**\n\n${codeBlock(message.result || '(空)', 'text')}`);
        const cost = usageLine(message.usage);
        if (cost)
            body.push(`> ${cost}`);
        return body;
    }
    const body = [...reasoning];
    if (text)
        body.push(message.role === 'notice' ? blockquote(text) : text);
    const cost = usageLine(message.usage);
    if (cost)
        body.push(`> ${cost}`);
    return body;
};
/** 一条消息 → 一个 Markdown 段落；块之间留空行 */
const messageSection = (message, index, includeReasoning) => [`## ${sectionHeading(message, index)}`, ...sectionBody(message, includeReasoning)].join('\n\n');
/**
 * 会话标题的长度上限。
 *
 * 导出文件名与引擎的自动会话名共用它：两处各写一个数字时，改了一处不会报错，
 * 只会让同一份会话在文件名里被截掉后半句、在列表里不截（或反过来）。
 */
exports.AGENT_SESSION_TITLE_MAX = 24;
/**
 * 会话标题：第一条用户提问压成一行，用作文件名（标题里换行会让文件名带上控制字符）。
 *
 * 引擎的会话列表**也用它**（用户没自己起名时的自动名字）：同一个概念在两处各写
 * 一遍时，改了一处另一处不会报错，只会让同一份会话在文件名里叫一个名字、
 * 在列表里叫另一个。
 */
const agentSessionTitle = (messages) => {
    const first = messages.find((message) => message.role === 'user' && message.content.trim());
    return first ? first.content.replace(/\s+/g, ' ').trim().slice(0, exports.AGENT_SESSION_TITLE_MAX) : '未命名会话';
};
exports.agentSessionTitle = agentSessionTitle;
/** 取一次选项，把缺省值补齐（两个 builder 与导出动作对缺省的理解必须一致） */
const resolveExportOptions = (options) => ({
    includeReasoning: options.includeReasoning !== false,
    at: options.at ?? Date.now(),
});
/**
 * 导出文件名：`Agent对话_<标题>_<带思考|不带思考>_<yyyyMMddHHmmss>.md`
 *
 * 标记带不带思考是刻意的：两种导出常会被连着一起来一遍，
 * 只靠文件名分不出哪份含推理，事后只能逐个打开翻。
 *
 * 带时间戳同理：落盘路径由下载目录决定、同名自动编号，
 * 不留时间的话一串「Agent对话_xxx (1).md」谁也认不出哪份是新的。
 */
const buildAgentSessionFileName = (messages, options = {}) => {
    const { includeReasoning, at } = resolveExportOptions(options);
    const stamp = formatDateTime(at).replace(/[-: ]/g, '');
    const title = (0, exports.agentSessionTitle)(messages).replace(UNSAFE_FILENAME_CHARS, '_');
    return `Agent对话_${title}_${includeReasoning ? '带思考' : '不带思考'}_${stamp}.md`;
};
/** 会话 → Markdown 单文件（推理、脚本、返回值按选项收录） */
const buildAgentSessionMarkdown = (messages, options = {}) => {
    const { includeReasoning, at } = resolveExportOptions(options);
    const header = [
        `导出时间：${formatDateTime(at)}`,
        `共 ${messages.length} 条记录`,
        includeReasoning ? '含推理过程' : '不含推理过程',
    ].join(' · ');
    const sections = messages.map((message, index) => messageSection(message, index + 1, includeReasoning));
    return `${['# Agent 会话导出', `> ${header}`, ...sections].join('\n\n')}\n`;
};
exports.buildAgentSessionMarkdown = buildAgentSessionMarkdown;
/**
 * 导出会话：组内容 + 触发下载。
 *
 * Blob 的 type 带上 charset，保证系统按 UTF-8 打开导出的 Markdown。
 */
const exportAgentSession = (messages, options = {}) => {
    // 时间戳只在这里取一次：文件名与文件头必须是同一个时刻
    const resolved = resolveExportOptions(options);
    const blob = new Blob([(0, exports.buildAgentSessionMarkdown)(messages, resolved)], {
        type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildAgentSessionFileName(messages, resolved);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
};
exports.exportAgentSession = exportAgentSession;
/* -------------------------------------------------------------------------- */
/* 反向：导出的 Markdown → 会话消息                                             */
/* -------------------------------------------------------------------------- */
/** 文件头必须是这一行：别的 Markdown 文件不该被当成会话导入 */
const EXPORT_HEADER = '# Agent 会话导出';
const clockSeconds = (h, m, s) => Number(h) * 3600 + Number(m) * 60 + Number(s);
/**
 * 段落标题 → 结构化信息。**序号必须等于 expected**。
 *
 * 序号严格递增这一条不是装饰：助手正文或工具返回值本身可能就是 Markdown，
 * 里面完全可能出现 `## 2. 助手 · 12:00:00` 这样的文字。要求序号连续之后，
 * 只有真正由导出器写出的下一段会被认作分节标题。
 */
const parseSectionHeading = (line, expected) => {
    let m = /^## (\d+)\. 上下文压缩 · (\d{2}):(\d{2}):(\d{2})$/.exec(line);
    if (m && Number(m[1]) === expected) {
        return { kind: 'compaction', label: '', ok: true, clockSec: clockSeconds(m[2], m[3], m[4]) };
    }
    m = /^## (\d+)\. 用户 · (\d{2}):(\d{2}):(\d{2})$/.exec(line);
    if (m && Number(m[1]) === expected) {
        return { kind: 'user', label: '', ok: true, clockSec: clockSeconds(m[2], m[3], m[4]) };
    }
    m = /^## (\d+)\. 界面提示 · (\d{2}):(\d{2}):(\d{2})$/.exec(line);
    if (m && Number(m[1]) === expected) {
        return { kind: 'notice', label: '', ok: true, clockSec: clockSeconds(m[2], m[3], m[4]) };
    }
    m = /^## (\d+)\. 助手 · (\d{2}):(\d{2}):(\d{2})$/.exec(line);
    if (m && Number(m[1]) === expected) {
        return { kind: 'assistant', label: '', ok: true, clockSec: clockSeconds(m[2], m[3], m[4]) };
    }
    m = /^## (\d+)\. 工具 (.+) · (\d{2}):(\d{2}):(\d{2})$/.exec(line);
    if (m && Number(m[1]) === expected) {
        const rawLabel = m[2];
        const failed = rawLabel.endsWith('（失败）');
        return {
            kind: 'tool',
            label: failed ? rawLabel.slice(0, -'（失败）'.length) : rawLabel,
            ok: !failed,
            clockSec: clockSeconds(m[3], m[4], m[5]),
        };
    }
    return null;
};
/** 认得出导出格式的帧头，并把「导出时间」解析成本地 Date；认不出返回 null */
const parseExportDate = (markdown) => {
    const m = /^> 导出时间：(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/m.exec(markdown);
    if (!m)
        return null;
    const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
    return Number.isNaN(date.getTime()) ? null : date;
};
/** 去掉正文首尾的空行（段落之间留空是 Markdown 的排版，不属于内容） */
const trimBlankLines = (text) => text.replace(/^\n+/, '').replace(/\n+$/, '');
/** 引用块逐行去掉一层 `> `；导出器对空行写的是单个 `>` */
const unquote = (text) => text.split('\n').map((line) => (line === '>' ? '' : line.startsWith('> ') ? line.slice(2) : line)).join('\n');
/**
 * 取走段尾的 token 用量行。
 *
 * 导出把用量写成 `> token：1 输入 + 2 输出 = 3`（估算值带 `~`）。它是正文
 * 之后**单独**追加的一块，所以必须从末尾取，不能当成正文的一部分。
 */
const takeUsage = (body) => {
    const m = /(?:^|\n\n)> token：(~?)(\d+) 输入 \+ (~?)(\d+) 输出 = (~?)(\d+)$/.exec(body);
    if (!m)
        return { body };
    const usage = {
        promptTokens: Number(m[2]),
        completionTokens: Number(m[4]),
        totalTokens: Number(m[6]),
        estimated: m[1] === '~' || m[3] === '~' || m[5] === '~',
    };
    return { body: body.slice(0, m.index), usage };
};
/** 非工具消息的推理块在正文**之前** */
const takeLeadingReasoning = (body) => {
    const m = /^<details>\n<summary>推理过程<\/summary>\n\n([\s\S]*?)\n\n<\/details>(?:\n\n|$)/.exec(body);
    if (!m)
        return { body };
    return { body: body.slice(m[0].length), reasoning: unquote(m[1]) };
};
/** 工具消息的推理块在用途之后、脚本之前 */
const takeTrailingReasoning = (body) => {
    const m = /(?:^|\n\n)<details>\n<summary>推理过程<\/summary>\n\n([\s\S]*?)\n\n<\/details>$/.exec(body);
    if (!m)
        return { body };
    return { body: body.slice(0, m.index), reasoning: unquote(m[1]) };
};
/** 产物尾部的「**返回值**」代码块（`text` 围栏） */
const RESULT_TAIL_RE = /(?:^|\n\n)\*\*返回值\*\*\n\n(`{3,})text\n([\s\S]*?)\n\1$/;
/** 产物尾部的「**脚本**」代码块（`js` 围栏）；没有脚本的工具不写这一块 */
const SCRIPT_TAIL_RE = /(?:^|\n\n)\*\*脚本\*\*\n\n(`{3,})js\n([\s\S]*?)\n\1$/;
/** 压缩记录行 → 结构化字段；认不出就退化成整段摘要，不让导入失败 */
const parseCompactionBody = (body) => {
    const m = /^> 已压缩 (\d+) 条（(\d+) → (\d+) token）(，\*\*压缩后仍超预算\*\*)?(?:\n\n([\s\S]*))?$/.exec(body);
    if (!m) {
        return { summary: body, coveredMessages: 0, beforeTokens: 0, afterTokens: 0, overBudget: false };
    }
    return {
        summary: (m[5] || '').replace(/\n+$/, ''),
        coveredMessages: Number(m[1]),
        beforeTokens: Number(m[2]),
        afterTokens: Number(m[3]),
        overBudget: !!m[4],
    };
};
const AGENT_TOOL_NAMES = ['js', 'focus', 'tamper', 'storage', 'tokens', 'sandbox'];
/**
 * 从工具 label 反推工具名。
 *
 * 导出只写 label（`sandbox·read` 或 `js`），不写 `message.tool`。能认出来就填上
 * ——它对继续这轮对话有用（下一轮重建历史时 tool_calls 的 name 取它）。
 */
const toolNameFromLabel = (label) => {
    const head = label.split('·')[0].trim();
    return AGENT_TOOL_NAMES.includes(head) ? head : undefined;
};
/**
 * 把导出的 Markdown 反向解析成消息列表（顺序与原会话一致）。
 *
 * 认不出格式（不是本应用导出的文件）时返回 null：引擎据此报一句可读的错误，
 * 而不是把一段无关文字变成一个全是垃圾消息的新会话。
 */
const parseAgentSessionMarkdown = (markdown) => {
    if (typeof markdown !== 'string')
        return null;
    const text = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (!text.trimStart().startsWith(EXPORT_HEADER))
        return null;
    const exportDate = parseExportDate(text);
    if (!exportDate)
        return null;
    // 1. 切段：标题序号必须连续，正文里的同名文字不会被误当标题
    const sections = [];
    let current = null;
    for (const line of text.split('\n')) {
        const head = parseSectionHeading(line, sections.length + 1);
        if (head) {
            current = { ...head, lines: [] };
            sections.push(current);
            continue;
        }
        if (current)
            current.lines.push(line);
    }
    if (sections.length === 0)
        return null;
    /*
     * 2. 时间戳。段落标题只有时刻没有日期，文件头有一次导出日期：
     * 从最后一段倒着走，越往前只可能越早，遇到时刻"变小"就回退一天。
     * 不这样做的话，跨午夜的会话在导出件里时间会来回跳，排序也乱。
     */
    const stamps = new Array(sections.length);
    let cursor = exportDate.getTime();
    for (let i = sections.length - 1; i >= 0; i -= 1) {
        const sec = sections[i].clockSec;
        let at = new Date(exportDate.getFullYear(), exportDate.getMonth(), exportDate.getDate(), Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60).getTime();
        while (at > cursor)
            at -= 24 * 60 * 60 * 1000;
        stamps[i] = at;
        cursor = at;
    }
    // 3. 逐段还原成 AgentMessage；字段缺省要与导出时的省略一一对应
    const messages = [];
    sections.forEach((section, index) => {
        const at = stamps[index];
        const body = trimBlankLines(section.lines.join('\n'));
        if (section.kind === 'compaction') {
            const parsed = parseCompactionBody(body);
            const compaction = {
                summary: parsed.summary,
                // 分界线只看它在消息流里的位置，不靠这个锚点（见 splitByCompaction）
                upTo: '',
                at,
                coveredMessages: parsed.coveredMessages,
                beforeTokens: parsed.beforeTokens,
                afterTokens: parsed.afterTokens,
                overBudget: parsed.overBudget,
            };
            messages.push({ id: (0, ids_1.generateId)(), role: 'assistant', content: parsed.summary, compaction, at });
            return;
        }
        if (section.kind === 'tool') {
            const noUsage = takeUsage(body);
            let rest = noUsage.body;
            let result = '';
            const resultMatch = RESULT_TAIL_RE.exec(rest);
            if (resultMatch) {
                result = resultMatch[2] === '(空)' ? '' : resultMatch[2];
                rest = rest.slice(0, resultMatch.index);
            }
            let script;
            const scriptMatch = SCRIPT_TAIL_RE.exec(rest);
            if (scriptMatch) {
                script = scriptMatch[2];
                rest = rest.slice(0, scriptMatch.index);
            }
            const withReasoning = takeTrailingReasoning(rest);
            const tool = toolNameFromLabel(section.label);
            const message = {
                id: (0, ids_1.generateId)(),
                role: 'tool',
                content: trimBlankLines(withReasoning.body),
                label: section.label,
                ok: section.ok,
                result,
                at,
            };
            if (tool)
                message.tool = tool;
            if (withReasoning.reasoning)
                message.reasoning = withReasoning.reasoning;
            if (script !== undefined)
                message.script = script;
            if (noUsage.usage)
                message.usage = noUsage.usage;
            // js 的参数对象只有 code 一个字段：有脚本就能把 callArgs 还原出来
            if (tool === 'js' && script)
                message.callArgs = JSON.stringify({ code: script });
            messages.push(message);
            return;
        }
        const noUsage = takeUsage(body);
        const withReasoning = takeLeadingReasoning(noUsage.body);
        const content = section.kind === 'notice'
            ? unquote(trimBlankLines(withReasoning.body))
            : trimBlankLines(withReasoning.body);
        const message = {
            id: (0, ids_1.generateId)(),
            role: section.kind,
            content,
            at,
        };
        if (withReasoning.reasoning)
            message.reasoning = withReasoning.reasoning;
        if (noUsage.usage)
            message.usage = noUsage.usage;
        messages.push(message);
    });
    return messages;
};
exports.parseAgentSessionMarkdown = parseAgentSessionMarkdown;
