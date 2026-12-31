"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.saveStr = exports.loadStr = void 0;
/**
 * UI 偏好的 localStorage 读写（只在面板页文档中使用，SW 无 localStorage）。
 */
const STORAGE_PREFIX = 'bagent.';
const storageKey = (key, ns) => ns === undefined || ns === null ? STORAGE_PREFIX + key : `${ns}${key}`;
/** 安全读原始字符串（getItem 抛错会崩初始化） */
const loadStr = (key, fallback = '', ns) => {
    try {
        const raw = localStorage.getItem(storageKey(key, ns));
        return raw == null ? fallback : raw;
    }
    catch {
        return fallback;
    }
};
exports.loadStr = loadStr;
/** 安全写原始字符串，返回是否成功 */
const saveStr = (key, value, ns) => {
    try {
        localStorage.setItem(storageKey(key, ns), value);
        return true;
    }
    catch {
        return false;
    }
};
exports.saveStr = saveStr;
