"use strict";
/**
 * 唯一标识生成。
 *
 * 与宿主无关：`crypto.randomUUID` 在扩展页面中可用，缺了也有时间戳兜底。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateId = void 0;
/** 生成简短的随机 ID，用于列表项的唯一标识 */
const generateId = () => {
    try {
        const uuid = globalThis?.crypto?.randomUUID?.();
        if (typeof uuid === 'string' && uuid.length > 0)
            return uuid.replace(/-/g, '').slice(0, 12);
    }
    catch {
        /* 无 crypto 的宿主回落到下面的时间戳方案 */
    }
    return `${Date.now().toString(36)}${Math.random().toString(36).substring(2, 9)}`;
};
exports.generateId = generateId;
