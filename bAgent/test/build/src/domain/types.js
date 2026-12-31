"use strict";
/**
 * 独立插件的领域契约。
 *
 * 模型协议消息（AiChatMessage）与界面记录（AgentMessage）刻意分开：
 * 前者只含模型能看到的四种角色与 tool_calls 配对，后者带脚本、观察结果、
 * 用量与中文提示，由 buildTranscript 单向投影成前者。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SANDBOX_NODE_TIMEOUT_MAX_MS = exports.SANDBOX_NODE_TIMEOUT_DEFAULT_MS = exports.SANDBOX_ACTIONS = void 0;
exports.SANDBOX_ACTIONS = ['list', 'read', 'write', 'delete', 'edit', 'lines', 'checkjs', 'node'];
exports.SANDBOX_NODE_TIMEOUT_DEFAULT_MS = 60000;
exports.SANDBOX_NODE_TIMEOUT_MAX_MS = 300000;
