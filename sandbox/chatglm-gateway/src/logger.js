'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { trace: 5, debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * 双通道日志：
 *   - 控制台按 level 过滤，只显示摘要，避免刷屏
 *   - 文件（默认 trace）记录全量，包括每一帧 SSE，是「所有交互日志」的落盘副本
 */
class Logger {
  constructor({ level = 'info', dir = 'logs', fileLevel = 'trace', filePrefix = 'gateway' } = {}) {
    this.consoleLevel = LEVELS[level] ?? LEVELS.info;
    this.fileLevel = LEVELS[fileLevel] ?? LEVELS.trace;
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
    const t = new Date();
    const tag = `${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;
    this.file = path.join(this.dir, `${filePrefix}-${tag}.log`);
    this.fd = fs.openSync(this.file, 'a');
  }

  _write(level, tag, msg) {
    const n = LEVELS[level] ?? LEVELS.info;
    const line = `[${stamp()}] [${level.toUpperCase().padEnd(5)}] [${tag}] ${msg}`;
    if (n >= this.fileLevel) {
      try { fs.writeSync(this.fd, `${line}\n`); } catch { /* 写文件失败不影响主流程 */ }
    }
    if (n >= this.consoleLevel) {
      process.stdout.write(`${line}\n`);
    }
  }

  trace(tag, msg) { this._write('trace', tag, msg); }
  debug(tag, msg) { this._write('debug', tag, msg); }
  info(tag, msg) { this._write('info', tag, msg); }
  warn(tag, msg) { this._write('warn', tag, msg); }
  error(tag, msg) { this._write('error', tag, msg); }

  /** 运行时改控制台级别（菜单「设置日志等级」用）；文件级别始终不动 */
  setConsoleLevel(level) {
    const n = LEVELS[String(level || '').toLowerCase()];
    if (n === undefined) return false;
    this.consoleLevel = n;
    return true;
  }

  close() {
    try { fs.closeSync(this.fd); } catch { /* ignore */ }
  }
}

/** 打印前脱敏 token / 签名 */
function mask(value, keepHead = 10, keepTail = 4) {
  if (value === undefined || value === null) return '';
  const s = String(value);
  if (s.length <= keepHead + keepTail + 3) return s;
  return `${s.slice(0, keepHead)}…${s.slice(-keepTail)}(len=${s.length})`;
}

function oneLine(s, max = 400) {
  const flat = String(s ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

module.exports = { Logger, mask, oneLine, LEVELS };
