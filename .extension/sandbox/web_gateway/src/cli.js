'use strict';

/**
 * start-gateway.bat 的菜单与离线小工具（不需要网关在跑）
 *
 *   node src/cli.js menu                     交互菜单：1 日志等级 / 2 删会话 / 3 启动网关
 *   node src/cli.js log-level show
 *   node src/cli.js log-level set <trace|debug|info|warn|error>
 *   node src/cli.js purge --list             看台账里有哪些网关创建的会话
 *   node src/cli.js purge                    把台账里的会话从上游全部删掉
 *
 * 菜单选「3 启动网关」时以退出码 3 结束，.bat 收到后去启动 src/main.js。
 */

const fs = require('node:fs');
const readline = require('node:readline');

const { loadConfig } = require('./config');
const { LEVELS, oneLine } = require('./logger');
const { AuthManager } = require('./providers/chatglm/auth');
const { UpstreamClient } = require('./providers/chatglm/upstream');
const { CreatedLog } = require('./providers/chatglm/created');
const { SessionStore } = require('./providers/chatglm/session');

const say = (msg = '') => process.stdout.write(`${msg}\n`);

/** 菜单场景不落盘日志，只把上游交互打在这个窗口里 */
const lineLogger = {
  trace() {},
  debug() {},
  info: (tag, msg) => say(`    [${tag}] ${msg}`),
  warn: (tag, msg) => say(`    [${tag}] ${msg}`),
  error: (tag, msg) => say(`    [${tag}] ${msg}`),
  close() {},
};

/* ─────────────────────── 读键盘 ─────────────────────── */

let rl = null;
let waiters = [];
let backlog = [];
let inputClosed = false;

function ask(prompt) {
  if (!rl) {
    rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: process.stdin.isTTY === true,
    });
    // 一行一行收：没人等就先存起来，免得粘贴 / 管道输入时丢行
    rl.on('line', (line) => {
      const text = String(line).trim();
      const fn = waiters.shift();
      if (fn) fn(text);
      else backlog.push(text);
    });
    rl.on('close', () => {
      inputClosed = true;
      while (waiters.length) { const fn = waiters.shift(); fn(null); }
    });
  }
  if (backlog.length) {
    const text = backlog.shift();
    process.stdout.write(`${prompt}${text}\n`);
    return Promise.resolve(text);
  }
  if (inputClosed) return Promise.resolve(null);
  process.stdout.write(prompt);
  return new Promise((resolve) => { waiters.push(resolve); });
}

/* ─────────────────────── 杂项 ─────────────────────── */

const pad2 = (n) => String(n).padStart(2, '0');

function when(ms) {
  const d = new Date(Number(ms) || 0);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function chatglmParts(config) {
  return {
    upstream: config.chatglm.upstream,
    auth: config.chatglm.auth,
    session: config.chatglm.session,
    paths: config.paths,
  };
}

/* ─────────────────────── 日志等级 ─────────────────────── */

function logLevelShow() {
  const config = loadConfig();
  say('');
  say(`  控制台日志等级（本窗口）: ${config.log.level}`);
  say(`  文件日志等级（logs/）  : ${config.log.fileLevel}`);
  say(`  配置文件              : ${config.paths.configFile}`);
  if (process.env.GATEWAY_LOG_LEVEL) {
    say(`  注意：环境变量 GATEWAY_LOG_LEVEL=${process.env.GATEWAY_LOG_LEVEL} 会盖掉控制台等级`);
  }
  say('');
  return 0;
}

function logLevelSet(level) {
  const name = String(level || '').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(LEVELS, name) || name === 'silent') {
    say(`  未知的日志等级：${level || '(空)'}（可用：trace / debug / info / warn / error）`);
    return 1;
  }

  const config = loadConfig();
  const file = config.paths.configFile;
  const before = config.log.level;

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    say(`  读取 ${file} 失败：${err.message}`);
    return 1;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  if (!raw.log || typeof raw.log !== 'object' || Array.isArray(raw.log)) raw.log = {};
  raw.log.level = name;

  try {
    fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
  } catch (err) {
    say(`  写入 ${file} 失败：${err.message}`);
    return 1;
  }

  say('');
  say(`  控制台日志等级：${before} → ${name}`);
  say(`  已写入 ${file}，下次启动网关生效`);
  say('');
  return 0;
}

/* ─────────────────────── 删除网关创建的会话 ─────────────────────── */

function purgeList() {
  const config = loadConfig();
  const created = new CreatedLog({ file: config.paths.created, logger: lineLogger });
  const items = created.list();

  say('');
  if (!items.length) {
    say('  台账是空的：没有通过本网关创建的 chatglm 会话。');
    say('');
    return 0;
  }

  say(`  台账里有 ${items.length} 条通过本网关创建的 chatglm 会话：`);
  say('');
  for (const it of items) {
    say(`    ${it.conversationId}  ${when(it.createdAt)}  ${it.model || '-'}  ${oneLine(it.label, 28)}`);
  }
  say('');
  return 0;
}

async function purgeRun() {
  const config = loadConfig();
  const created = new CreatedLog({ file: config.paths.created, logger: lineLogger });
  const ids = created.ids();

  say('');
  if (!ids.length) {
    say('  台账是空的：没有需要删除的会话。');
    say('');
    return 0;
  }

  const cfg = chatglmParts(config);
  const auth = new AuthManager({ config: cfg, logger: lineLogger });
  const upstream = new UpstreamClient({ config: cfg, logger: lineLogger, auth });
  const sessions = new SessionStore({
    file: config.paths.sessions,
    logger: lineLogger,
    max: config.chatglm.session.max,
  });

  const BATCH = 50;
  let done = 0;
  let err = null;

  say(`  准备删除 ${ids.length} 条会话（每批 ${BATCH} 条）`);
  say('');

  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    try {
      await upstream.deleteConversations(batch);
    } catch (e) {
      err = e;
      say(`  [失败] ${e.message}`);
      break;
    }
    done += batch.length;
    created.remove(batch);
    sessions.pruneByConversationIds(batch);
    say(`  已删除 ${done} / ${ids.length}`);
  }

  try { sessions.flush(); } catch { /* ignore */ }

  say('');
  if (done) say(`  上游已删除 ${done} 条，台账同步清掉 ${done} 条`);
  if (err) {
    say(`  还剩 ${ids.length - done} 条没删掉，仍留在台账里，下次可以重试`);
    say('');
    return 1;
  }
  say('  台账已清空');
  say('');
  return 0;
}

/* ─────────────────────── 菜单 ─────────────────────── */

async function menu() {
  for (;;) {
    say('  ------------------------------------------------------------');
    say('    1  设置日志等级');
    say('    2  删除所有网关创建的会话');
    say('    3  启动网关');
    say('  ------------------------------------------------------------');
    say('    关闭窗口或按 Ctrl+C 退出');
    say('');

    const pick = await ask('  请选择 [1 / 2 / 3]: ');
    if (pick === null) {
      say('');
      return 0;
    }

    if (pick === '1') {
      logLevelShow();
      const lvl = await ask('  新的控制台日志等级（trace / debug / info / warn / error），回车返回: ');
      if (lvl === null) return 0;
      if (lvl) logLevelSet(lvl);
      say('');
      continue;
    }

    if (pick === '2') {
      purgeList();
      const yn = await ask('  确认删除以上全部会话？(Y/N): ');
      if (yn === null) return 0;
      if (/^y(es)?$/i.test(yn)) await purgeRun();
      else say('  已取消。\n');
      continue;
    }

    if (pick === '3') return 3;

    say('');
    say(`  无效输入：${pick}`);
    say('');
  }
}

/* ─────────────────────── 入口 ─────────────────────── */

async function main(argv) {
  const [cmd, ...rest] = argv;

  if (cmd === 'menu') return await menu();
  if (cmd === 'log-level') {
    return rest[0] === 'set' ? logLevelSet(rest[1]) : logLevelShow();
  }
  if (cmd === 'purge') {
    return rest.includes('--list') ? purgeList() : await purgeRun();
  }

  say('用法：');
  say('  node src/cli.js menu');
  say('  node src/cli.js log-level show');
  say('  node src/cli.js log-level set <trace|debug|info|warn|error>');
  say('  node src/cli.js purge --list');
  say('  node src/cli.js purge');
  return 1;
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => {
      if (rl) { try { rl.close(); } catch { /* ignore */ } }
      process.exit(code || 0);
    })
    .catch((err) => {
      say(`  出错：${(err && err.stack) || err}`);
      process.exit(1);
    });
}

module.exports = { main };
