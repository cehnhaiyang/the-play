"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.estimatePromptTokens = exports.estimateTokens = void 0;
/**
 * 本地 token 估算。
 *
 * 只在服务端不回 usage 时用（流式默认不带、部分本地代理不带）。
 *
 * 按**字符类别**分别计数而不是 `字符数 / 4`：Agent 的上下文里中文、代码、
 * JSON 各占相当比例，而三者的 token/字符比差了近 10 倍 —— 一刀切会在
 * 中文占比高的会话里低估一半以上，而"要不要压缩"正是拿这个数判断的。
 *
 * 系数取自各 tokenizer 的公开经验值，误差约 ±20%：
 * - ASCII 字母数字：约 4 字符/token
 * - 中文等 CJK：约 1.5 字符/token（一个汉字常占 1~2 token）
 * - 其余符号与空白：约 3 字符/token
 *
 * 刻意不引入 tokenizer 依赖：这里的用途是"判断上下文是否接近上限"，
 * 不是计费核对。真值由服务端 usage 提供，估算只负责在没有它时给个量级。
 */
const estimateTokens = (text) => {
    if (!text)
        return 0;
    let ascii = 0;
    let cjk = 0;
    let other = 0;
    // 用 code point 迭代：中文在 BMP 内，但 emoji 等补充平面字符
    // 用 charCodeAt 会算成两个字符，凭空多算一倍
    for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        if (code < 0x80) {
            if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122))
                ascii += 1;
            else
                other += 1;
            continue;
        }
        // CJK 统一表意文字、日文假名、韩文音节、全角标点
        if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x3400 && code <= 0x9fff)
            || (code >= 0xac00 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff)
            || (code >= 0xff00 && code <= 0xffef)) {
            cjk += 1;
            continue;
        }
        other += 1;
    }
    return Math.ceil(ascii / 4 + cjk / 1.5 + other / 3);
};
exports.estimateTokens = estimateTokens;
/**
 * 一条消息的 token 数。
 *
 * **必须把 `tool_calls` 的参数算进来。** 它们和正文一样要随每次请求重发，
 * 而 Agent 的脚本源码正是装在那里面的 —— 漏算时"每步写一个大脚本"这条路
 * 永远量不到：实测连发 3 步 90 万字符的脚本，实际发出 180 万 token，
 * 引擎自报仍是 1707，直到服务商报错才发现。
 */
const messageTokens = (message) => {
    let total = (0, exports.estimateTokens)(message.content);
    for (const call of message.tool_calls || []) {
        // 工具名与 id 各算一份小开销，参数串是主要部分
        total += (0, exports.estimateTokens)(call.name) + (0, exports.estimateTokens)(call.arguments) + 4;
    }
    return total;
};
/** 按完整入参估算一次请求的 prompt token（系统提示词由 chat 拼入，此处已含） */
const estimatePromptTokens = (messages) => messages.reduce((sum, message) => sum + messageTokens(message), 0);
exports.estimatePromptTokens = estimatePromptTokens;
