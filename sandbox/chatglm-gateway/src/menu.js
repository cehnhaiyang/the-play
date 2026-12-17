'use strict';

/**
 * 控制台菜单
 *
 * 启动后不再直接连网关，而是给出选项：
 *   [1] 设置日志等级
 *   [2] 删除网页端通过该网关创建的所有会话
 *   [3] 启动网关
 *   [0] 退出
 *
 * 读取输入用 `terminal:false` 的 readline：TTY 下交给终端行规程（回车提交、Ctrl+C 产生 SIGINT），
 * 管道输入也能同样工作（测试用）。
 *
 * 网关运行中停止方式有两个：Ctrl+C，或输入 q 回车。
 * 后者是为了 Windows —— 外部进程没法给 Node 投递 SIGINT，而 TTY 里用户也可能不方便按 Ctrl+C。
 */

const readline = require('node:readline');

const { loadConfig, updateConfigFile } = require('./config');
const { AuthManager } = require('./auth');
const { SessionStore } = require('./session');
const { CreatedLog } = require('./created');
const { UpstreamClient } = require('./upstream');
const { createLogger, startGateway } = require('./app');

const LINE = '─'.repeat(68);

/** ask() 被 abort 时的返回值（与 null=EOF 区分开） */
const CANCELLED = Symbol('cancelled');

const LOG_LEVELS = [
  ['trace', '最详细：连每一帧 SSE 原文都打印到命令行'],
  ['debug', '帧摘要 + 请求过程（推荐）'],
  ['info', '只打关键步骤'],
  ['warn', '只打警告和错误'],
  ['error', '只打错误'],
];

/** 输入读取器：既支持 TTY 交互，也支持管道喂数据 */
class Prompt {
  constructor() {
    this.rl = readline.createInterface({ input: process.stdin, terminal: false });
    this.queue = [];
    this.waiters = [];
    this.closed = false;
    this.echo = !process.stdin.isTTY;

    this.rl.on('line', (line) => {
      const value = String(line).replace(/\r$/, '');
      if (this.waiters.length) this.waiters.shift()(value);
      else this.queue.push(value);
    });

    this.rl.on('close', () => {
      this.closed = true;
      while (this.waiters.length) this.waiters.shift()(null);
    });
  }

  /**
   * @param {string} text 提示语
   * @param {{signal?: AbortSignal}} [opts] 传入 signal 可在外部取消等待（返回 CANCELLED）
   * @returns {Promise<string|null|symbol>} null = EOF，CANCELLED = 被取消
   */
  ask(text, opts = {}) {
    const { signal } = opts;
    process.stdout.write(text);

    const take = (value) => {
      if (value !== null && this.echo) process.stdout.write(`${value}\n`);
      return value;
    };

    if (this.queue.length) return Promise.resolve(take(this.queue.shift()));
    if (this.closed) return Promise.resolve(null);

    return new Promise((resolve) => {
      const waiter = (value) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(take(value));
      };
      const onAbort = () => {
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve(CANCELLED);
      };
      this.waiters.push(waiter);
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  close() {
    try { this.rl.close(); } catch { /* ignore */ }
  }
}

function say(text = '') {
  process.stdout.write(`${text}\n`);
}

function nowText(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function shortId(id) {
  return id.length > 12 ? `${id.slice(0, 12)}…` : id;
}

function printMenu(config) {
  say('');
  say(LINE);
  say('  智谱清言本地网关 · 主菜单');
  say(LINE);
  say(`  当前日志等级 : ${config.log.level}   （命令行实时输出；文件始终 trace）`);
  say(`  监听地址     : http://${config.server.host}:${config.server.port}`);
  say('');
  say('  [1] 设置日志等级');
  say('  [2] 删除网页端通过该网关创建的所有会话');
  say('  [3] 启动网关');
  say('  [0] 退出');
  say(LINE);
}

async function menuLogLevel(config, prompt) {
  say('');
  say(`  当前控制台日志等级：${config.log.level}`);
  say('  （文件日志固定为 trace，不受这里影响；改完会写回 config.json）');
  say('');
  LOG_LEVELS.forEach(([name, desc], i) => {
    const mark = name === config.log.level ? '  ← 当前' : '';
    say(`  [${i + 1}] ${name.padEnd(5)}  ${desc}${mark}`);
  });
  say('  [0] 返回主菜单');
  say('');

  const ans = await prompt.ask('  请选择等级: ');
  if (ans === null || ans === CANCELLED) return false;
  const choice = ans.trim();
  if (!choice || choice === '0') return true;

  const index = Number(choice) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= LOG_LEVELS.length) {
    say(`  ✗ 无效选择：「${choice}」`);
    return true;
  }

  const [level] = LOG_LEVELS[index];
  config.log.level = level;
  try {
    updateConfigFile({ log: { level } });
    say(`  ✓ 日志等级已设为 ${level}，并已写入 config.json（下次启动仍然生效）`);
  } catch (err) {
    say(`  ! 已设为 ${level}，但写入 config.json 失败：${err.message}`);
  }
  return true;
}

async function menuDeleteConversations(config, prompt) {
  say('');
  say(LINE);
  say('  删除网页端通过该网关创建的所有会话');
  say(LINE);

  const created = new CreatedLog({ file: config.paths.created });
  const sessions = new SessionStore({ file: config.paths.sessions, max: config.session.max });

  const ids = [...new Set([...created.ids(), ...sessions.conversationIds()])];
  if (!ids.length) {
    say('  没有找到通过本网关创建的会话（台账和会话映射都是空的）。');
    return true;
  }

  // 补上网页端的标题，方便辨认；拿不到也不影响
  // 列表批量查（快）+ 逐个 detail 兜底（准），顺便标出哪些其实已经不存在了
  const info = new Map();
  let titleWarn = '';
  try {
    const auth = new AuthManager({ config });
    const client = new UpstreamClient({ config, auth });
    const found = await client.resolveTitles(ids);
    for (const [id, v] of found) info.set(id, v);
  } catch (err) {
    titleWarn = err.message;
  }

  const ledger = new Map(created.list().map(x => [x.conversationId, x]));
  const aliveIds = ids.filter(id => info.get(id)?.exists !== false);
  const goneIds = ids.filter(id => info.get(id)?.exists === false);

  say(`  共 ${ids.length} 个会话${goneIds.length ? `（其中 ${goneIds.length} 个上游已不存在，会被顺带清掉本地记录）` : ''}：`);
  say('');
  ids.forEach((id, i) => {
    const meta = ledger.get(id);
    const upstreamTitle = info.get(id)?.title || '';
    const title = upstreamTitle || (meta && meta.label) || '';
    const when = meta ? nowText(meta.createdAt) : '';
    const flag = info.get(id)?.exists === false ? '  [上游已不存在]' : '';
    say(`  [${String(i + 1).padStart(2)}] ${shortId(id)}  ${when}  「${title.slice(0, 30)}」${flag}`);
  });
  if (titleWarn) say(`  (标题拉取失败，仅用本地记录显示：${titleWarn})`);
  say('');

  const confirm = await prompt.ask('  确认删除以上所有会话？输入 y 确认，其它任意键取消: ');
  if (confirm === null || confirm === CANCELLED) return false;
  if (confirm.trim().toLowerCase() !== 'y') {
    say('  已取消，未删除任何会话。');
    return true;
  }

  const auth = new AuthManager({ config });
  const client = new UpstreamClient({ config, auth });
  const BATCH = 50;
  const deleted = [];
  const failed = [];

  // 已不存在的直接算删掉，省一次请求
  deleted.push(...goneIds);

  const targets = aliveIds;
  for (let i = 0; i < targets.length; i += BATCH) {
    const chunk = targets.slice(i, i + BATCH);
    try {
      await client.deleteConversations(chunk);
      deleted.push(...chunk);
      say(`  · 已删除 ${deleted.length}/${ids.length}`);
    } catch (err) {
      // 整批失败就逐个重试，定位真正删不掉的
      say(`  · 分批失败（${err.message}），改为逐个删除`);
      for (const id of chunk) {
        try {
          await client.deleteConversations([id]);
          deleted.push(id);
        } catch (oneErr) {
          failed.push({ id, error: oneErr.message });
        }
      }
    }
  }

  const removedLog = created.remove(deleted);
  const removedMap = sessions.pruneByConversationIds(deleted);
  sessions.flush();

  say('');
  say(`  删除完成：成功 ${deleted.length} 个，失败 ${failed.length} 个`);
  say(`  本地台账清掉 ${removedLog} 条，会话映射清掉 ${removedMap} 条`);
  for (const f of failed.slice(0, 10)) say(`  ✗ ${f.id}：${f.error}`);
  return true;
}

async function menuStartGateway(config, prompt, state) {
  const logger = createLogger(config);
  const auth = new AuthManager({ config, logger });

  let instance;
  try {
    instance = await startGateway({ config, logger, auth });
  } catch (err) {
    say('');
    say(`  ✗ 启动失败：${err.message}`);
    logger.error('boot', `启动失败：${err.message}`);
    logger.close();
    return true;
  }

  state.running = true;
  say('');
  say('  ── 网关运行中 ──  停止方式：按 Ctrl+C，或输入 q 回车 ──');
  say('');

  await new Promise((resolve) => {
    const ac = new AbortController();
    let done = false;

    const finish = async (reason) => {
      if (done) return;
      done = true;
      process.removeListener('SIGINT', onSig);
      ac.abort();                       // 撤掉「等 q 回车」的挂起提问，避免吃掉下一条输入
      await instance.stop(reason);
      logger.close();
      state.running = false;
      say('');
      say('  网关已停止，已回到主菜单。');
      resolve();
    };

    const onSig = () => { finish('SIGINT'); };
    process.on('SIGINT', onSig);

    prompt.ask('  > 输入 q 回车停止网关: ', { signal: ac.signal }).then((line) => {
      if (line === null) { finish('输入结束'); return; }         // 管道输入耗尽
      if (line === CANCELLED) return;                            // 已由 Ctrl+C 结束
      finish('手动停止');
    });
  });

  return true;
}

async function runMenu() {
  const config = loadConfig();
  const prompt = new Prompt();
  const state = { running: false };
  // 窗口标题由这里设：.bat 里不能写汉字（cmd.exe 会解析错位），见 tools/make-bat.js
  try { process.title = '智谱清言本地网关'; } catch { /* ignore */ }

  // 网关没在跑时按 Ctrl+C：直接退出
  process.on('SIGINT', () => {
    if (state.running) return;                 // 运行中由 startGateway 的监听器处理
    say('');
    say('  已退出。');
    prompt.close();
    process.exit(0);
  });

  for (;;) {
    printMenu(config);
    const answer = await prompt.ask('  请选择 [0-3]: ');
    if (answer === null || answer === CANCELLED) break;         // EOF / 被取消
    const choice = answer.trim();

    if (choice === '0' || choice.toLowerCase() === 'q') {
      say('  已退出。');
      break;
    } else if (choice === '1') {
      if (!await menuLogLevel(config, prompt)) break;
    } else if (choice === '2') {
      if (!await menuDeleteConversations(config, prompt)) break;
    } else if (choice === '3') {
      if (!await menuStartGateway(config, prompt, state)) break;
    } else if (choice === '') {
      continue;
    } else {
      say(`  ✗ 无效选择：「${choice}」，请输入 0-3`);
    }
  }

  prompt.close();
}

module.exports = { runMenu, LOG_LEVELS, Prompt, CANCELLED };
