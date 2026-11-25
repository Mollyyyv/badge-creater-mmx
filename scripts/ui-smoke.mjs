/*!
 * ui-smoke.mjs — 无依赖 CDP 冒烟测试（Edge headless）
 * 用法：node scripts/ui-smoke.mjs [index.html 路径]
 * 断言 P0：顶栏无四模式按钮、侧栏有整体卡、底板/图案/文本「参数调试」抽屉可开、
 *          参数页不再含被迁移的卡片。
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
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

/* 最小 CDP WebSocket 客户端：Node 内置 WebSocket 在部分 Edge 版本上握手不稳，
 * 这里直接用 http upgrade + 帧编解码（CDP 消息量小，够用）。 */
class CdpSocket {
  constructor() {
    this.buf = Buffer.alloc(0);
    this.socket = null;
    this.handlers = { message: [], error: [], close: [] };
  }
  on(ev, fn) { (this.handlers[ev] || (this.handlers[ev] = [])).push(fn); }
  emit(ev, arg) { for (const fn of this.handlers[ev] || []) fn(arg); }
  connect(url) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        host: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13',
          Origin: `http://127.0.0.1:${u.port}`,
        },
      });
      req.on('upgrade', (res, socket, head) => {
        if (process.env.CDP_DEBUG) console.error('[cdp] upgrade status=' + res.statusCode);
        if (res.statusCode !== 101) { reject(new Error('WS status ' + res.statusCode)); return; }
        this.socket = socket;
        socket.setNoDelay(true);
        socket.on('data', d => this._onData(d));
        socket.on('close', () => {
          if (process.env.CDP_DEBUG) console.error('[cdp] socket close');
          this.emit('close', { code: 1006 });
        });
        socket.on('error', e => {
          if (process.env.CDP_DEBUG) console.error('[cdp] socket error ' + e.message);
          this.emit('error', e);
        });
        if (head && head.length) this._onData(head);
        resolve();
      });
      req.on('response', res => { reject(new Error('WS response ' + res.statusCode)); res.resume(); });
      req.on('error', reject);
      req.end();
    });
  }
  _onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2)); off = 10;
      }
      let mask = null;
      if (masked) {
        if (this.buf.length < off + 4) return;
        mask = this.buf.subarray(off, off + 4); off += 4;
      }
      if (this.buf.length < off + len) return;
      let payload = this.buf.subarray(off, off + len);
      if (mask) {
        const p = Buffer.from(payload);
        for (let i = 0; i < p.length; i++) p[i] ^= mask[i % 4];
        payload = p;
      }
      this.buf = this.buf.subarray(off + len);
      if (process.env.CDP_DEBUG) console.error('[cdp] frame op=' + opcode + ' len=' + len + ' ' + payload.toString('utf8').slice(0, 100));
      if (opcode === 1) this.emit('message', payload.toString('utf8'));
      else if (opcode === 8) {
        this.emit('close', { code: payload.length >= 2 ? payload.readUInt16BE(0) : 1000 });
        try { this.socket.destroy(); } catch (e) { /* ignore */ }
        return;
      } else if (opcode === 9) this._sendFrame(0xA, payload);
    }
  }
  _sendFrame(opcode, payload) {
    if (!this.socket || this.socket.destroyed) return;
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
    const len = data.length;
    let header;
    if (len < 126) header = Buffer.alloc(2);
    else if (len < 65536) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
    header[0] = 0x80 | opcode;
    header[1] |= 0x80;
    const mask = crypto.randomBytes(4);
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i % 4];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }
  send(text) { this._sendFrame(1, text); }
  close() {
    try { this._sendFrame(8, Buffer.from([0x03, 0xe8])); } catch (e) { /* ignore */ }
    try { this.socket.destroy(); } catch (e) { /* ignore */ }
  }
}

function cdp(wsUrl) {
  const ws = new CdpSocket();
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.on('message', text => {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { console.error('WS bad message', String(text).slice(0, 120)); return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  const ready = ws.connect(wsUrl);
  ws.on('error', e => console.error('WS error', e.message || e));
  ws.on('close', e => console.error('WS closed', e.code, e.reason));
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

  /* 等待 boot 完成（只读诊断出口是 Badge.debug） */
  let booted = false;
  for (let i = 0; i < 80; i++) {
    booted = await c.evalJs('!!(window.Badge && Badge.debug && Badge.debug.state && Badge.ui)').catch(() => false);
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

  /* 7. 两页签等宽 */
  const tabW = await c.evalJs(`(() => {
    const a = document.getElementById('tab-layers').getBoundingClientRect().width;
    const b = document.getElementById('tab-params').getBoundingClientRect().width;
    return { a, b };
  })()`);
  ok('两页签等宽（差 ≤1px）', tabW && Math.abs(tabW.a - tabW.b) <= 1, JSON.stringify(tabW));

  /* 8. 新建文本层 → 卡片五个动作 */
  await c.evalJs(`document.getElementById('btn-layer-new-text').click()`);
  await sleep(260);
  const acts = await c.evalJs(`(() => {
    const card = document.querySelector('#layer-list [data-kind="text"]');
    if (!card) return null;
    return {
      n: card.querySelectorAll('.layer-actions button').length,
      copy: !!card.querySelector('.layer-copy'),
      del: !!card.querySelector('.layer-del'),
    };
  })()`);
  ok('文本卡有 5 个动作（参数/复制/删除/显隐/锁定）',
    acts && acts.n === 5 && acts.copy && acts.del, JSON.stringify(acts));

  /* 9. 参数浮窗：fixed + portal + 单壳 */
  await c.evalJs(`document.querySelector('#layer-list [data-kind="text"] .layer-params-btn').click()`);
  await sleep(220);
  const floatInfo = await c.evalJs(`(() => {
    const d = document.getElementById('layer-params-drawer');
    const sec = d.querySelector('details.sec');
    return {
      hidden: d.hidden,
      pos: getComputedStyle(d).position,
      parent: d.parentElement === document.body,
      secBorder: sec ? getComputedStyle(sec).borderTopWidth : null,
      left: d.style.left,
    };
  })()`);
  ok('浮窗 position:fixed 且 portal 到 body',
    floatInfo && !floatInfo.hidden && floatInfo.pos === 'fixed' && floatInfo.parent,
    JSON.stringify(floatInfo));
  ok('浮窗单壳（内层卡边框 0）',
    floatInfo && floatInfo.secBorder === '0px', String(floatInfo && floatInfo.secBorder));

  /* 10. 拖动浮窗 */
  const dragRes = await c.evalJs(`(() => {
    const d = document.getElementById('layer-params-drawer');
    const g = document.getElementById('lpf-grip');
    const r = d.getBoundingClientRect();
    const base = { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: r.left + 10, clientY: r.top + 10 };
    g.dispatchEvent(new PointerEvent('pointerdown', base));
    d.dispatchEvent(new PointerEvent('pointermove', Object.assign({}, base, { clientX: base.clientX + 90, clientY: base.clientY + 40 })));
    d.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, base, { clientX: base.clientX + 90, clientY: base.clientY + 40 })));
    const r2 = d.getBoundingClientRect();
    return { dx: Math.round(r2.left - r.left), dy: Math.round(r2.top - r.top) };
  })()`);
  ok('浮窗可拖动（≈90/40px）',
    dragRes && Math.abs(dragRes.dx - 90) <= 3 && Math.abs(dragRes.dy - 40) <= 3,
    JSON.stringify(dragRes));

  /* 11. Ctrl+C 复制文本层 */
  const beforeCopy = await c.evalJs(`Badge.state.textLayers.length`);
  await c.evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }))`);
  await sleep(200);
  const afterCopy = await c.evalJs(`Badge.state.textLayers.length`);
  ok('Ctrl+C 复制文本层', afterCopy === beforeCopy + 1, beforeCopy + ' -> ' + afterCopy);

  /* 12. 文本卡右键 → 新建文本框五分布 */
  await c.evalJs(`(() => {
    const card = document.querySelector('#layer-list [data-kind="text"]');
    const r = card.getBoundingClientRect();
    card.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 20,
    }));
  })()`);
  await sleep(140);
  const menuInfo = await c.evalJs(`(() => {
    const m = document.getElementById('ctx-menu');
    if (!m || m.hidden) return null;
    return { labels: [...m.querySelectorAll('.ctx-item .ctx-label')].map(e => e.textContent) };
  })()`);
  ok('文本卡右键菜单含「新建文本框」',
    menuInfo && menuInfo.labels.includes('新建文本框'), JSON.stringify(menuInfo));

  const subInfo = await c.evalJs(`(() => {
    const m = document.getElementById('ctx-menu');
    const first = m.querySelector('.ctx-item');
    first.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const s = document.getElementById('ctx-submenu');
    return { hidden: s.hidden, labels: [...s.querySelectorAll('.ctx-label')].map(e => e.textContent) };
  })()`);
  ok('子菜单为五种分布',
    subInfo && !subInfo.hidden &&
    subInfo.labels.join(',') === '直排,上弧线,下弧线,整圈环字,斜排',
    JSON.stringify(subInfo));

  /* 13. 导出弹层 */
  await c.evalJs(`Badge.contextMenu.close(); document.getElementById('btn-export').click()`);
  await sleep(160);
  const popInfo = await c.evalJs(`(() => {
    const p = document.getElementById('export-pop');
    return {
      hidden: p.hidden,
      parent: p.parentElement === document.body,
      pos: getComputedStyle(p).position,
      headerSelect: !!document.querySelector('.topbar #sel-export-format'),
    };
  })()`);
  ok('导出弹层打开且 fixed/portal',
    popInfo && !popInfo.hidden && popInfo.pos === 'fixed' && popInfo.parent,
    JSON.stringify(popInfo));
  ok('顶栏无导出格式控件', popInfo && !popInfo.headerSelect, JSON.stringify(popInfo));
  await c.evalJs(`document.getElementById('export-pop-cancel')?.click()`);

  /* 14. 全程无异常 */
  const lateErrors = c.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok('无浏览器异常', lateErrors.length === 0,
    lateErrors.slice(0, 2).map(e => e.params?.exceptionDetails?.text || '').join(' | '));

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
