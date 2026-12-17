'use strict';

/**
 * 用 Node 生成 .bat（强制 CRLF，避免 cmd.exe 解析多行块出错）
 *
 * ⚠️ 生成的 .bat **必须是纯 ASCII**（注释、echo、title 都算）。
 * cmd.exe 在 `chcp 65001` 之后会把行偏移记错位，遇到多字节汉字就从行中间
 * 开始当命令执行 —— 实测那两条 rem 注释被切成了
 * 「'选择盖掉。' 不是内部或外部命令」和「'改，或写进' 不是内部或外部命令」。
 * 中文提示统一由 node 打印（见 tools/exit-banner.js 与 src/menu.js）。
 *
 * 另外清掉继承来的 CHATGLM_LOG_LEVEL：日志等级由菜单 [1] 写入 config.json，
 * 环境变量会把它盖掉。端口仍可在这里（CHATGLM_PORT）或 config.json 里改。
 */

const fs = require('node:fs');
const path = require('node:path');

const LINES = [
  '@echo off',
  'chcp 65001 >nul',
  'setlocal EnableExtensions',
  '',
  'cd /d "%~dp0"',
  '',
  'rem ============================================================',
  'rem  Keep this file ASCII-only: after chcp 65001 cmd.exe tracks',
  'rem  line offsets by character count and will run the tail of a',
  'rem  multibyte line as a command.',
  'rem  Log level is set from menu [1] and saved to config.json, so',
  'rem  clear the inherited env var instead of letting it win.',
  'rem  Port can be set below (CHATGLM_PORT) or in config.json.',
  'rem ============================================================',
  'set "CHATGLM_LOG_LEVEL="',
  '',
  'where node >nul 2>nul',
  'if errorlevel 1 goto :no_node',
  '',
  'if not exist "src\\main.js" goto :no_src',
  '',
  'node "src\\main.js"',
  'set "EXITCODE=%ERRORLEVEL%"',
  'node "tools\\exit-banner.js" %EXITCODE%',
  'pause',
  'exit /b %EXITCODE%',
  '',
  ':no_node',
  'echo [ERROR] Node.js not found.',
  'echo         Install Node.js 18 or newer: https://nodejs.org/',
  'echo.',
  'pause',
  'exit /b 1',
  '',
  ':no_src',
  'echo [ERROR] src\\main.js not found. Keep this file in the project root.',
  'echo.',
  'pause',
  'exit /b 1',
  '',
];

const body = `${LINES.join('\r\n')}`;
if (/[^\x00-\x7F]/.test(body)) {
  throw new Error('生成的 .bat 含非 ASCII 字符：cmd.exe 会把它当命令执行');
}

const out = path.resolve(__dirname, '..', 'start-gateway.bat');
fs.writeFileSync(out, body, 'utf8');
console.log('written:', out, body.length, 'bytes');
