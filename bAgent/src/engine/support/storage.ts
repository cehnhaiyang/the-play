/**
 * UI 偏好的 localStorage 读写（只在面板页文档中使用，SW 无 localStorage）。
 */
const STORAGE_PREFIX = 'bagent.';

const storageKey = (key: string, ns?: string): string =>
    ns === undefined || ns === null ? STORAGE_PREFIX + key : `${ns}${key}`;

/** 安全读原始字符串（getItem 抛错会崩初始化） */
export const loadStr = (key: string, fallback = '', ns?: string): string => {
    try {
        const raw = localStorage.getItem(storageKey(key, ns));
        return raw == null ? fallback : raw;
    } catch {
        return fallback;
    }
};

/** 安全写原始字符串，返回是否成功 */
export const saveStr = (key: string, value: string, ns?: string): boolean => {
    try {
        localStorage.setItem(storageKey(key, ns), value);
        return true;
    } catch {
        return false;
    }
};
