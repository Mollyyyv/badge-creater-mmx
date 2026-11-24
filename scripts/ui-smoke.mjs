/*!
 * ui-smoke.mjs — 无依赖 CDP 冒烟测试（Edge headless）
 * 用法：node scripts/ui-smoke.mjs [index.html 路径]
 * 断言 P0：顶栏无四模式按钮、侧栏有整体卡、底板/图案/文本「参数调试」抽屉可开、
 *          参数页不再含被迁移的卡片。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const PAGE = path.resolve(process.argv[2] || path.join(ROOT, 'index.html'));
const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const PORT = Number(process.env.CDP_PORT || 9444);
const EXTERNAL = !!process.env.CDP_PORT;   // 由外部脚本启动浏览器（Windows 沙箱下 Node 直接启动 Edge 会被终止）

const edge = EDGE_CANDIDATES.find(p => existsSync(p));
if (!edge) { console.error('找不到 Edge'); process.exit(2); }
if (!existsSync(PAGE)) { console.error('找不到页面：' + PAGE); process.exit(2); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function ok(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail && !cond ? '  → ' + detail : ''}`);
}

async function fetchTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', ev => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { console.error('WS bad message', String(ev.data).slice(0, 120)); return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('error', e => console.error('WS error', e.message || e));
  ws.addEventListener('close', e => console.error('WS closed', e.code, e.reason));
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const mid = ++id;
      const timer = setTimeout(() => { pending.delete(mid); reject(new Error('CDP timeout: ' + method)); }, 15000);
      pending.set(mid, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      });
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
    });
  }
  async function evalJs(expression) {
    const r = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    });
    if (r.exceptionDetails) throw new Error('JS: ' + (r.exceptionDetails.text || '') + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result?.value;
  }
  return { ws, ready, send, evalJs, events };
}

const profile = EXTERNAL ? null : await mkdtemp(path.join(tmpdir(), 'badge-smoke-'));
const child = EXTERNAL ? null : spawn(edge, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--allow-file-access-from-files',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  pathToFileURL(PAGE).href,
], { stdio: 'ignore' });

let c;
try {
  let target = null;
  let lastList = [];
  for (let i = 0; i < 160 && !target; i++) {
    try {
      const list = await fetchTargets();
      lastList = list;
      target = list.find(t => t.type === 'page' && /index\.html/.test(t.url)) || null;
    } catch { /* not ready */ }
    if (!target) await sleep(250);
  }
  if (!target) {
    console.error('targets:', lastList.map(t => `${t.type} ${t.url}`).join('\n') || '(none)');
    throw new Error('未发现页面 target');
  }

  c = cdp(target.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Runtime.enable');
  await c.send('Page.enable');

  /* 等待 boot 完成 */
  let booted = false;
  for (let i = 0; i < 80; i++) {
    booted = await c.evalJs('!!(window.Badge && Badge.state && Badge.ui)').catch(() => false);
    if (booted) break;
    await sleep(250);
  }
  ok('应用完成 boot', booted);

  const errors = c.events.filter(e => e.method === 'Runtime.exceptionThrown');
  if (errors.length) console.log('浏览器异常：', JSON.stringify(errors.slice(0, 3), null, 2));

  /* 1. 顶栏四模式按钮已删除 */
  ok('顶栏无 #layer-mode-seg', await c.evalJs('document.querySelectorAll("#layer-mode-seg").length') === 0);

  /* 2. 侧栏有整体卡 */
  ok('侧栏出现整体卡', await c.evalJs('!!document.querySelector("#layer-list [data-kind=\\"group\\"]")'));

  /* 3. 底板卡有「参数调试」按钮，点击后抽屉打开并承载底座卡 */
  const baseBtn = await c.evalJs(`(() => {
    const card = document.querySelector('#layer-list [data-kind="base"]');
    return !!(card && card.querySelector('.layer-params-btn'));
  })()`);
  ok('底板卡有「参数调试」按钮', baseBtn);

  if (baseBtn) {
    await c.evalJs(`document.querySelector('#layer-list [data-kind="base"] .layer-params-btn').click()`);
    await sleep(160);
    const opened = await c.evalJs(`(() => {
      const d = document.getElementById('layer-params-drawer');
      return !!(d && !d.hidden && d.querySelector('[data-panel="base"]'));
    })()`);
    ok('点击后抽屉展开且承载底座参数卡', opened);
  }

  /* 4. 参数页不再含被迁移的卡片 */
  ok('参数页无 base/pattern/text 卡', await c.evalJs(`(() => {
    const p = document.getElementById('pane-params');
    return !!p && !p.querySelector('[data-panel="base"]') &&
      !p.querySelector('[data-panel="pattern"]') && !p.querySelector('[data-panel="text"]');
  })()`));

  /* 5. 图案参数调试：4 张卡按顺序迁入 */
  const patBtn = await c.evalJs(`!!document.querySelector('#layer-list [data-kind="pattern"] .layer-params-btn')`);
  ok('图案卡有「参数调试」按钮', patBtn);
  if (patBtn) {
    await c.evalJs(`document.querySelector('#layer-list [data-kind="pattern"] .layer-params-btn').click()`);
    await sleep(160);
    const order = await c.evalJs(`(() => {
      const slot = document.getElementById('layer-param-slot');
      if (!slot) return null;
      return [...slot.querySelectorAll('details[data-panel]')].map(e => e.dataset.panel);
    })()`);
    ok('图案参数组顺序=pattern,region,mat,tex', Array.isArray(order) && order.join(',') === 'pattern,region,mat,tex', JSON.stringify(order));
  }

  /* 6. 关闭抽屉 */
  await c.evalJs(`document.getElementById('lpd-close')?.click()`);
  await sleep(100);
  ok('抽屉可关闭', await c.evalJs(`document.getElementById('layer-params-drawer')?.hidden === true`));

  const failed = results.filter(r => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error('SMOKE ERROR:', err.message);
  process.exitCode = 2;
} finally {
  try { c?.ws.close(); } catch { /* ignore */ }
  try {
    if (child) {
      if (process.platform === 'win32') spawn('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    }
  } catch { /* ignore */ }
  await sleep(500);
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
