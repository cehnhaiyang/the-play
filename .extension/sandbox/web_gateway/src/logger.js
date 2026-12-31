'use strict';

/**
 * 统一日志：一份日志两个出口
 *   · 控制台（.bat 窗口）：`HH:MM:SS.mmm [标签] 内容`，标签按语义上色，按 log.level 过滤
 *   · 文件（logs/gateway-*.log）：`[日期 时间] [级别] [标签] 内容`，按 log.fileLevel 过滤
 *     （默认 trace，逐帧原文全部落盘，出问题可以回查）
 *
 * 标签颜色：SYS/PAGE/REQ/JOB/OK/WRN/ERR 沿用页面转发侧的老约定；
 * 其余标签（auth、r0001…）按级别上色 —— debug/trace 灰、warn 黄、error 红。
 */

const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { trace: 5, debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

/** 固定标签的颜色（页面转发侧沿用这几个标签） */
const TAG_COLOR = { SYS: '36', PAGE: '35', REQ: '97', JOB: '36', OK: '32', WRN: '33', ERR: '31' };
/** 其余标签按级别上色 */
const LEVEL_COLOR = { trace: '2', debug: '2', info: '', warn: '33', error: '31' };

const pad2 = (n) => String(n).padStart(2, '0');

function clockText(d = new Date()) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function stampText(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${clockText(d)}`;
}

class Logger {
  constructor({ level = 'debug', fileLevel = 'trace', dir = 'logs', filePrefix = 'gateway', color } = {}) {
    this.consoleLevel = LEVELS[level] ?? LEVELS.debug;
    this.fileLevel = LEVELS[fileLevel] ?? LEVELS.trace;
    this.useColor = color ?? (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR);
    this.file = '';
    this.fd = null;
    try {
      const abs = path.resolve(dir);
      fs.mkdirSync(abs, { recursive: true });
      const d = new Date();
      const id = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`
        + `-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
      this.file = path.join(abs, `${filePrefix}-${id}.log`);
      this.fd = fs.openSync(this.file, 'a');
    } catch (err) {
      process.stderr.write(`[warn] 日志文件打不开，只输出到控制台：${err.message}\n`);
    }
  }

  _paint(code, text) {
    return code && this.useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  }

  _write(level, tag, msg) {
    const n = LEVELS[level] ?? LEVELS.info;
    const label = `[${String(tag).padStart(3)}]`;

    if (this.fd && n >= this.fileLevel) {
      try {
        fs.writeSync(this.fd, `[${stampText()}] [${level.toUpperCase().padEnd(5)}] ${label} ${msg}\n`);
      } catch { /* 落盘失败不影响主流程 */ }
    }
    if (n >= this.consoleLevel) {
      const color = TAG_COLOR[String(tag).trim()] || LEVEL_COLOR[level] || '';
      process.stdout.write(`${this._paint('2', clockText())} ${this._paint(color, label)} ${msg}\n`);
    }
  }

  trace(tag, msg) { this._write('trace', tag, msg); }
  debug(tag, msg) { this._write('debug', tag, msg); }
  info(tag, msg) { this._write('info', tag, msg); }
  warn(tag, msg) { this._write('warn', tag, msg); }
  error(tag, msg) { this._write('error', tag, msg); }

  /** 运行时改控制台级别（文件级别不动） */
  setConsoleLevel(level) {
    const n = LEVELS[String(level || '').toLowerCase()];
    if (n === undefined) return false;
    this.consoleLevel = n;
    return true;
  }

  close() {
    try { if (this.fd) fs.closeSync(this.fd); } catch { /* ignore */ }
    this.fd = null;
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
