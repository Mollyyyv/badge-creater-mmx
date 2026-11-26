/*!
 * ai-smoke.mjs — AI 文生图模块浏览器冒烟（P2 / S12）
 *
 * 前置：
 *   1. `node server/server.js` 已启动（默认 http://127.0.0.1:8080）；
 *   2. 浏览器已带 `--remote-debugging-port=9444` 打开该地址。
 *   推荐：`powershell -File scripts/ai-smoke.ps1`（自动启动/关闭 Edge）。
 *
 * 用法：node scripts/ai-smoke.mjs
 *   CDP_PORT=9444  浏览器调试端口
 *   AI_BASE=http://127.0.0.1:8080
 *
 * 断言（8 项 + 控制台 0 error）：模块挂载、提示词上限、细节档位、
 * 模型配置态、mock 生成出卡、合规徽章、mock 横幅、取消按钮复位。
 */
const CDP_PORT = process.env.CDP_PORT || '9444';
const BASE = process.env.AI_BASE || 'http://127.0.0.1:8080';
const sleep = ms => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS  ' + m); } else { fail++; console.error('FAIL  ' + m); } };

async function listTargets() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://localhost:${CDP_PORT}/json/list`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page' && t.url.startsWith(BASE))
        || list.find(t => t.type === 'page' && !/^(chrome|edge|devtools)/.test(t.url));
      if (page) return page;
    } catch (e) { /* 等待浏览器 */ }
    await sleep(250);
  }
  throw new Error(`CDP ${CDP_PORT} 无可用页面（确认浏览器已打开 ${BASE} 且带 --remote-debugging-port）`);
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(m.params.exceptionDetails.text || 'exception');
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map(a => a.value || a.description || '').join(' '));
    }
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    const timer = setTimeout(() => { pending.delete(mid); reject(new Error('CDP 超时：' + method)); }, 15000);
    pending.set(mid, {
      resolve: v => { clearTimeout(timer); resolve(v); },
      reject: e => { clearTimeout(timer); reject(e); },
    });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const evalJs = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };
  return { ws, ready, send, evalJs, consoleErrors };
}

(async () => {
  const target = await listTargets();
  const cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await sleep(1200);

  const before = await cdp.evalJs(`(() => ({
    ai: !!(window.Badge && window.Badge.ai),
    maxLength: document.getElementById('ai-prompt')?.maxLength,
    detail: document.querySelector('#ai-detail-seg button.active')?.dataset.detail,
    options: Array.from(document.querySelectorAll('#ai-model option')).map(o => [o.value, o.disabled]),
    status: document.getElementById('ai-status')?.textContent || ''
  }))()`);

  ok(!!before.ai, 'NS.ai 已挂载');
  ok(before.maxLength === 120, '提示词 maxlength=120（实际 ' + before.maxLength + '）');
  ok(before.detail === 'standard', '细节程度默认 standard（实际 ' + before.detail + '）');
  ok(Array.isArray(before.options) && before.options.length === 3, '模型下拉 3 项');
  ok(/今日/.test(before.status), '状态栏已显示额度');

  await cdp.evalJs(`(() => {
    const sel = document.getElementById('ai-model');
    sel.value = 'mock';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const t = document.getElementById('ai-prompt');
    t.value = '盾牌纹样，中央五角星';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('ai-generate').click();
    return true;
  })()`);

  let cards = 0;
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    cards = await cdp.evalJs(`document.querySelectorAll('.ai-card').length`);
    if (cards > 0) break;
  }

  const after = await cdp.evalJs(`(() => {
    const card = document.querySelector('.ai-card');
    return {
      cards: document.querySelectorAll('.ai-card').length,
      badge: card && card.querySelector('.ai-badge')?.textContent,
      provider: card && card.querySelector('.ai-card-provider')?.textContent,
      bannerHidden: document.getElementById('ai-banner')?.hidden,
      cancelHidden: document.getElementById('ai-cancel')?.hidden,
      status: document.getElementById('ai-status')?.textContent || '',
      count: document.getElementById('ai-prompt-count')?.textContent
    };
  })()`);

  ok(after.cards >= 1, 'mock 生成后出现结果卡（' + after.cards + ' 张）');
  ok(after.badge === '合规 · 黑白线稿', 'mock PNG 显示合规徽章（实际 ' + after.badge + '）');
  ok(after.provider === 'mock', '结果卡标注 provider=mock（实际 ' + after.provider + '）');
  ok(after.bannerHidden === false, 'mock 结果显示「内置示例」横幅');
  ok(after.cancelHidden === true, '生成结束后取消按钮隐藏');
  ok(/上次|生成中/.test(after.status), '状态栏显示耗时');
  ok(!!after.count && after.count.endsWith('/120'), '提示词计数 x/120（实际 ' + after.count + '）');
  ok(cdp.consoleErrors.length === 0, '控制台 0 error（实际 ' + cdp.consoleErrors.length + '）');

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  cdp.ws.close();
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('SMOKE ERROR: ' + (e && e.message));
  process.exit(2);
});
