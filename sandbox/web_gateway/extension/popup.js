/**
 * 扩展弹窗 —— 由扩展主动探测两个状态，网关不反向检测扩展：
 *   1. 网关是否启动：能不能连上 /health
 *   2. 脚本是否注入：页面主上下文里有没有 window.__qwenPage
 */

const GATEWAY = 'http://127.0.0.1:8790';

const $ = (id) => document.getElementById(id);

function setText(id, text, cls) {
  $(id).textContent = text;
  $(id).className = cls || 'muted';
}

async function readGateway() {
  try {
    const res = await fetch(`${GATEWAY}/health`, { cache: 'no-store' });
    if (!res.ok) return { online: false, reason: `HTTP ${res.status}` };
    return { online: true, data: await res.json() };
  } catch {
    return { online: false, reason: '未启动' };
  }
}

/** 找到当前的 chat.qwen.ai 标签页 */
async function findPageTab() {
  const tabs = await chrome.tabs.query({ url: 'https://chat.qwen.ai/*' });
  return tabs.find((t) => t.active) || tabs[0] || null;
}

/** 在页面主上下文里读 window.__qwenPage，读不到就是没注入 */
async function readPageStats(tabId) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => (window.__qwenPage ? window.__qwenPage.stats() : null),
    });
    return result ? result.result : null;
  } catch {
    return null;
  }
}

async function reinject(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => { if (window.__qwenPage) { window.__qwenPage.stop(); delete window.__qwenPage; } },
  });
  await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['content.js'] });
}

async function refresh() {
  const gateway = await readGateway();
  const tab = await findPageTab();
  const pageStats = tab ? await readPageStats(tab.id) : null;

  if (gateway.online) {
    const { queue, stats, model } = gateway.data;
    setText('gw', `在线 · 端口 ${new URL(GATEWAY).port}`, 'ok');
    setText('queue', `${queue.waiting} / ${queue.active}`, '');
    setText('reqs', `${stats.ok} / ${stats.failed}`, '');
    setText('model', model, '');
  } else {
    setText('gw', gateway.reason, 'bad');
    setText('queue', '—', 'muted');
    setText('reqs', '—', 'muted');
    setText('model', '—', 'muted');
  }

  setText('page', !tab ? '无页面' : pageStats ? '已注入' : '未注入', !tab ? 'muted' : pageStats ? 'ok' : 'bad');

  const notes = [];
  if (!gateway.online) notes.push('网关没启动，双击 start-gateway.bat。');
  if (!tab) notes.push('没打开 chat.qwen.ai，打开后扩展会自动注入。');
  else if (pageStats) notes.push(`已领任务 ${pageStats.jobs} 个，回传 ${pageStats.frames} 帧。`);
  else notes.push('页面脚本没在运行，点下面的按钮重新注入。');
  $('note').textContent = notes.join(' ');

  const button = $('reconnect');
  button.disabled = !tab;
  if (!tab) return;

  button.onclick = async () => {
    button.disabled = true;
    button.textContent = '正在注入…';
    await reinject(tab.id);
    button.textContent = '重新注入页面脚本';
    setTimeout(refresh, 600);
  };
}

refresh();
setInterval(refresh, 3000);
