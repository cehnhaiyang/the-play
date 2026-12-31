"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OVERLAY_MESSAGE_TARGET = void 0;
/**
 * 面板浮层宿主（内容脚本）与面板页之间的 postMessage 约定。
 *
 * 面板页跑在 iframe 里，与宿主页面不同源，收起按钮与展开状态只能靠 postMessage
 * 回传；两侧必须用同一个 target 值，所以放在契约文件里只写一份。
 */
exports.OVERLAY_MESSAGE_TARGET = 'bagent-overlay';
