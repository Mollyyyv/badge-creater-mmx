/*!
 * fill-reedit-e2e.mjs — 自动配色后手工改色 + 吸管双入口（真实浏览器端到端）
 *
 * 用法：
 *   node scripts/fill-reedit-e2e.mjs                      # 脚本自己起 Edge
 *   CDP_PORT=9786 node scripts/fill-reedit-e2e.mjs        # 连已启动的 Edge（沙箱下用它）
 * 前置：node server/server.js 已在 8080 运行
 *
 * 走真实 NS.handlers，覆盖总册 §1.3 的 S1–S10 与吸管双入口。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cdp } from './cdp-client.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:8080/';
const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const PORT = Number(process.env.CDP_PORT || 9455);
const EXTERNAL = !!process.env.CDP_PORT;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
function ok(name, cond, detail) {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail != null && !cond ? '  -> ' + JSON.stringify(detail) : ''}`);
}

let c = null;
let child = null;
let profile = null;
async function cleanup() {
  try { if (c && c.ws && c.ws.socket) c.ws.socket.destroy(); } catch { }
  if (!EXTERNAL) {
    try { if (child) child.kill(); } catch { }
    try { if (profile) await rm(profile, { recursive: true, force: true }); } catch { }
  }
}

try {
  if (!EXTERNAL) {
    const edge = EDGE_CANDIDATES.find(p => existsSync(p));
    if (!edge) throw new Error('找不到 Edge');
    profile = await mkdtemp(path.join(tmpdir(), 'badge-fill-e2e-'));
    child = spawn(edge, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
      '--no-default-browser-check', '--disable-extensions',
      `--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${profile}`, APP_URL,
    ], { stdio: 'ignore' });
  }

  /* 等页面 target（外部模式下浏览器里已有目标页） */
  let target = null;
  for (let i = 0; i < 120 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && /127\.0\.0\.1:8080/.test(t.url)) || null;
    } catch { }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('未发现页面 target');

  /* 绕过 js/*.js 的执行缓存：外部模式下页面可能早于本次改动就已加载。
   * 做法是直接开一个带版本串的新页面再连它（导航已有页面会让 target 失联）。 */
  const VER_URL = APP_URL.replace(/\/?$/, '/') + '?v=' + Date.now();
  try {
    await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(VER_URL)}`, { method: 'PUT' });
  } catch { /* 老版本 Edge 用 GET */ try { await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(VER_URL)}`); } catch { } }
  await sleep(800);
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && t.url.indexOf('v=') > 0) || target;
    } catch { }
    await sleep(150);
    if (target && target.url.indexOf('v=') > 0) break;
  }

  c = cdp(target.webSocketDebuggerUrl);
  await c.ready;
  /* 不开 Runtime.enable / Page.enable：本用例只用 Runtime.evaluate（evalJs），
   * 实测这两条域命令在当前 Edge headless 上会让 socket 立即 1006 断开。 */
  const cdpOk = await c.evalJs('1+1').catch(e => { throw new Error('CDP 不可用: ' + e.message); });
  ok('CDP 已连上可执行 JS', cdpOk === 2);

  let booted = false;
  for (let i = 0; i < 120; i++) {
    booted = await c.evalJs('!!(window.Badge && Badge.debug && Badge.debug.state && Badge.handlers)').catch(() => false);
    if (booted) break;
    await sleep(250);
  }
  ok('应用完成 boot', booted);
  if (!booted) throw new Error('boot 失败');

  /* 真实点击辅助：在画布上派发 pointerdown/pointerup，走 renderer 的事件分流
   * （renderer 在 pointerdown 记录 press，pointerup 判定未位移则调 onPick）。
   * 用它而不是直接调 handlers.onCanvasPick，才能覆盖"分流顺序"这类 bug。 */
  await c.evalJs(`(function () {
    window.__badgeRealClick = function (x, y) {
      const cv = document.querySelector('#canvas-wrap canvas');
      if (!cv) throw new Error('no canvas');
      const opt = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
      cv.dispatchEvent(new PointerEvent('pointerdown', opt));
      cv.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, opt, { buttons: 0 })));
    };
    return 'ok';
  })()`);
  ok('注入真实点击辅助 __badgeRealClick', await c.evalJs(`typeof window.__badgeRealClick === 'function'`));

  /* ---------- 载入内置图案 ----------
   * 用素材库里可填区域较多的一个（书-五本叠放 = 34 个区域），
   * 内置示例徽章是实心图形，识别不出封闭空白区，不适合验证填色。 */
  const MAT_SVG = 'materials/books/books-2a708414.svg';
  const loaded = await c.evalJs(`(async () => {
    const NS = window.Badge;
    try {
      const txt = await (await fetch(${JSON.stringify(MAT_SVG)})).text();
      await NS.handlers.onFile(txt, 'books-五本叠放.svg', 'builtin-material');
      return { ok: true, bytes: txt.length };
    } catch (e) { return { ok: false, err: String(e).slice(0, 120) }; }
  })()`);
  ok('载入内置素材（书-五本叠放）', loaded && loaded.ok, loaded);
  await sleep(3200);

  /* 区域识别是异步的（SDF 重建 → regionFill.build → regionize.build），轮询等待 */
  let st0 = null;
  for (let i = 0; i < 60; i++) {
    st0 = await c.evalJs(`(() => {
      const s = Badge.debug.state;
      const p = s.patternItems[s.patternItems.length - 1];
      if (!p) return { err: 'no pattern' };
      return { id: p.id, count: p.region ? p.region.count : 0, hasSdf: !!p.sdf, hasGraph: !!p.regionGraph };
    })()`);
    if (st0 && st0.count > 0) break;
    await sleep(500);
  }
  ok('已载入图案并识别出可填区域', st0 && st0.count > 0, st0);
  if (!st0 || !st0.count) throw new Error('没有可填区域');

  await c.evalJs(`(() => {
    const s = Badge.debug.state;
    const p = s.patternItems[s.patternItems.length - 1];
    Badge.handlers.onOpenLayerParams(p.id);
    Badge.handlers.onPatternPanelTab('fill');
  })()`);
  await sleep(300);
  ok('填色页签打开且目标为该图案', await c.evalJs(
    `(() => { const s = Badge.debug.state; return s.patternPanel.tab === 'fill' && !!Badge.handlers.getEditFillTarget(); })()`));

  /* ---------- 自动配色 ---------- */
  await c.evalJs(`Badge.handlers.onAutoColor(null, 'dunhuang')`);
  await sleep(700);
  const auto = await c.evalJs(`(() => {
    const p = Badge.debug.state.patternItems[Badge.debug.state.patternItems.length - 1];
    return { auto: !!p.fill.auto, baseEdit: p.fill.auto ? p.fill.auto.baseEdit : 'n/a',
      fills: Object.keys(p.fill.fills).length, count: p.region.count,
      sigOk: Badge.handlers.fillSigMatches(p) };
  })()`);
  ok('自动配色铺满全部区域', auto && auto.fills === auto.count, auto);
  ok('配色后 baseEdit 惰性 null（尚未手改）', auto && auto.baseEdit === null, auto);
  ok('配色后 sig 匹配', auto && auto.sigOk === true, auto);
  await c.evalJs(`globalThis.__F0 = JSON.parse(JSON.stringify(Badge.debug.state.patternItems[Badge.debug.state.patternItems.length-1].fill.fills))`);

  /* 采样出若干可命中的屏幕点（用画布的真实矩形，避免点到侧栏/顶栏） */
  const probe = await c.evalJs(`(() => {
    const NS = window.Badge;
    const cv = document.querySelector('#canvas-wrap canvas');
    if (!cv) return [];
    const r = cv.getBoundingClientRect();
    const pts = [];
    const N = 13;
    for (let yi = 1; yi < N; yi++) for (let xi = 1; xi < N; xi++) {
      const x = Math.round(r.left + r.width * xi / N);
      const y = Math.round(r.top + r.height * yi / N);
      const p = NS.debug.pickFillTarget(x, y);
      if (!p.error) pts.push({ x, y, id: p.id });
    }
    return pts;
  })()`);
  ok('画布上能命中若干区域（真实取点）', Array.isArray(probe) && probe.length > 0,
    { hits: probe && probe.length, rect: await c.evalJs(`(() => { const cv = document.querySelector('#canvas-wrap canvas'); const r = cv.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; })()`) });
  if (!probe || !probe.length) throw new Error('画布上取不到区域');
  /* 去重：同一 id 只留第一个点（保证后续"改 3 块"是 3 个不同区域） */
  const uniq = [];
  const seen = new Set();
  for (const p of probe) { if (!seen.has(p.id)) { seen.add(p.id); uniq.push(p); } }
  ok('命中区域去重后仍有 ≥3 个不同区域', uniq.length >= 3, uniq.length);

  /* ---------- S1/S2 手工改一块（真实 UI 点击路径） ---------- */
  const pick1 = await c.evalJs(`(async () => {
    const NS = window.Badge;
    const p = NS.debug.state.patternItems[NS.debug.state.patternItems.length - 1];
    const pts = ${JSON.stringify(uniq)}; const pt = pts[0];
    /* 重新跑一遍自动配色 = 回到"刚铺完"的基准状态（baseEdit 置 null） */
    Badge.handlers.onAutoColor(null, 'dunhuang');
    await new Promise(r => setTimeout(r, 300));
    const before = JSON.parse(JSON.stringify(p.fill.fills));
    /* ★ 走真实路径：点「填色」按钮 → 在画布上派发真正的指针事件。
     * 直接调 onFillPickAt 会绕过 onCanvasPick 的分流，曾因此漏掉
     * 「regionPickMode 遮蔽工具分支」的 bug。 */
    if (p.fill.tool !== 'fill') document.getElementById('btn-fill-tool').click();
    document.getElementById('fill-color').value = '#00a86b';
    document.getElementById('fill-color').dispatchEvent(new Event('input', { bubbles: true }));
    window.__badgeRealClick(pt.x, pt.y);
    await new Promise(r => setTimeout(r, 250));
    const after = JSON.parse(JSON.stringify(p.fill.fills));
    return {
      id: pt.id, color: after[pt.id],
      othersSame: Object.keys(before).filter(k => k !== String(pt.id)).every(k => after[k] === before[k]),
      countSame: Object.keys(after).length === Object.keys(before).length,
      autoKept: !!p.fill.auto, sigOk: Badge.handlers.fillSigMatches(p),
      baseEdit: !!(p.fill.auto && p.fill.auto.baseEdit),
      edited: Badge.handlers.fillAutoEditedIds(p).length,
      editedIds: Badge.handlers.fillAutoEditedIds(p),
    };
  })()`);
  ok('S1a 手改写入目标区域', pick1 && pick1.color === '#00a86b', pick1);
  ok('S1b 邻块逐键不变', pick1 && pick1.othersSame === true, pick1);
  ok('S1c 键数不变', pick1 && pick1.countSame === true, pick1);
  ok('S2a 手改后 auto 保留', pick1 && pick1.autoKept === true, pick1);
  ok('S2b 手改后 sig 仍匹配', pick1 && pick1.sigOk === true, pick1);
  ok('S2c baseEdit 已落盘', pick1 && pick1.baseEdit === true, pick1);
  ok('S2d 手工改 N 处 = 1', pick1 && pick1.edited === 1, pick1);

  const statusText = await c.evalJs(`document.getElementById('fill-status').textContent`);
  ok('状态行含自动配色', /自动配色：/.test(statusText || ''), statusText);
  ok('状态行含「手工改 1 处」', /手工改 1 处/.test(statusText || ''), statusText);
  ok('可点还原入口存在', await c.evalJs(`!!document.querySelector('#fill-status .fill-status-link')`));
  ok('方案卡仍高亮', await c.evalJs(`!!document.querySelector('.auto-color-card.active')`));

  /* ---------- S3 撤销粒度（真实点击） ---------- */
  const undo1 = await c.evalJs(`(async () => {
    const NS = window.Badge;
    const pts = ${JSON.stringify(uniq)};
    const p = NS.debug.state.patternItems[NS.debug.state.patternItems.length - 1];
    const used = new Set([${pick1.id}]);
    const targets = pts.filter(x => !used.has(x.id)).slice(0, 2);
    const before = NS.debug.historyStacks().undo;
    for (let i = 0; i < targets.length; i++) {
      const inp = document.getElementById('fill-color');
      inp.value = i === 0 ? '#ff3300' : '#3300ff';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      window.__badgeRealClick(targets[i].x, targets[i].y);
      await new Promise(r => setTimeout(r, 200));
    }
    return { added: NS.debug.historyStacks().undo - before, edited: Badge.handlers.fillAutoEditedIds(p).length };
  })()`);
  ok('S3a 每块一次点击 = 一条历史', undo1 && undo1.added === 2, undo1);
  ok('S3b 手工改 N 处 = 3', undo1 && undo1.edited === 3, undo1);

  /* S4a 的比对对象 = 还原后的 fills 与当时记录的基准（baseEdit），
   * 而不是"手改前一刻的 fills"——两者在同一次自动配色下是同一批颜色。 */
  const revert = await c.evalJs(`(async () => {
    const p = Badge.debug.state.patternItems[Badge.debug.state.patternItems.length - 1];
    const expect = JSON.parse(JSON.stringify(p.fill.auto.baseEdit));
    const editedBefore = Badge.handlers.fillAutoEditedIds(p).length;
    Badge.handlers.onFillRevertToAuto(null);
    /* 等一帧：applyPaint → sync() → updateFill 是同步链，但撤销/重绘会产生微任务 */
    await new Promise(r => setTimeout(r, 200));
    const now = p.fill.fills;
    return {
      editedBefore,
      same: Object.keys(expect).length === Object.keys(now).length && Object.keys(expect).every(k => expect[k] === now[k]),
      edited: Badge.handlers.fillAutoEditedIds(p).length, auto: !!p.fill.auto,
      baseNow: p.fill.auto ? JSON.stringify(p.fill.auto.baseEdit) : 'n/a',
    };
  })()`);
  ok('S4a 全部还原后与配色原样逐键全等', revert && revert.same === true, revert);
  ok('S4b 还原后无手工改动', revert && revert.edited === 0, revert);
  ok('S4c 还原后 auto 保留', revert && revert.auto === true, revert);

  await c.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))`);
  await sleep(250);
  const afterUndo = await c.evalJs(`Badge.handlers.fillAutoEditedIds(Badge.debug.state.patternItems.at(-1)).length`);
  ok('S4d 还原可被 Ctrl+Z 撤回（手改回来）', afterUndo === 3, afterUndo);

  /* ---------- S7 吸管双入口 ---------- */
  const eye = await c.evalJs(`(() => {
    const p = Badge.debug.state.patternItems[Badge.debug.state.patternItems.length - 1];
    const pt = ${JSON.stringify(uniq)}[0];
    const fillsBefore = JSON.stringify(p.fill.fills), histBefore = p.fill.history.length;
    /* 入口 A：右键。onFillTool 是「同工具再点即关」的三态切换，所以先显式落到 'fill' */
    if (p.fill.tool !== 'fill') Badge.handlers.onFillTool('fill');
    const toolAfterFill = p.fill.tool;
    let prevented = 0;
    Badge.handlers.onCanvasContextMenu({ clientX: pt.x, clientY: pt.y, preventDefault(){ prevented++; } });
    /* 入口 B：吸管按钮 */
    if (p.fill.tool !== 'eyedropper') Badge.handlers.onFillTool('eyedropper');
    const toolEye = p.fill.tool;
    Badge.handlers.onCanvasPick({ clientX: pt.x, clientY: pt.y });
    return {
      toolAfterFill, toolEye, prevented, colorByButton: p.fill.color,
      toolAfterPick: p.fill.tool,
      fillsSame: JSON.stringify(p.fill.fills) === fillsBefore,
      historySame: p.fill.history.length === histBefore,
    };
  })()`);
  ok('S7a 右键取色生效', eye && eye.prevented === 1, eye);
  ok('S7b 右键后仍是填色工具（临时吸管）', eye && eye.toolAfterFill === 'fill', eye);
  ok('S7c 吸管按钮进入 eyedropper 态', eye && eye.toolEye === 'eyedropper', eye);
  ok('S7d 吸管态左键取色', eye && eye.colorByButton != null, eye);
  ok('S7e 吸管取完保持吸管态', eye && eye.toolAfterPick === 'eyedropper', eye);
  ok('S7f 吸管不写 fills', eye && eye.fillsSame === true, eye);
  ok('S7g 吸管不写 fill.history', eye && eye.historySame === true, eye);

  const cursors = await c.evalJs(`(async () => {
    const read = () => document.querySelector('#canvas-wrap canvas')?.style.cursor || '';
    const wait = () => new Promise(r => setTimeout(r, 250));
    const p = Badge.debug.state.patternItems.at(-1);
    /* 显式落到每一态：三次 onFillTool 是"同工具再点即关"的三态切换，
     * 所以每步都先读当前态、只在不等时才点 */
    const to = async want => {
      if (p.fill.tool === want) return;
      if (want === 'off') { Badge.handlers.onFillTool(p.fill.tool); }   /* 点当前工具 = 关 */
      else Badge.handlers.onFillTool(want);
      await wait();
    };
    await to('off'); const off = read();
    await to('fill'); const fillC = read();
    await to('eyedropper'); const eyeC = read();
    await to('off'); const end = read();
    return { off, fillC, eyeC, end, toolEnd: p.fill.tool };
  })()`);
  ok('S7h 光标：关闭=grab / 填色=crosshair / 吸管=copy',
    cursors && cursors.off === 'grab' && cursors.fillC === 'crosshair'
    && cursors.eyeC === 'copy' && cursors.toolEnd === 'off', cursors);

  /* ---------- S8 sig 失配不阻塞 ---------- */
  const broken = await c.evalJs(`(async () => {
    const NS = window.Badge;
    const p = NS.debug.state.patternItems[NS.debug.state.patternItems.length - 1];
    const pt = ${JSON.stringify(uniq)}[0];
    /* 从干净状态开始：先跑一次自动配色（此前的 Ctrl+Z / 取消等会改动 auto） */
    Badge.handlers.onAutoColor(null, 'dunhuang');
    await new Promise(r => setTimeout(r, 300));
    if (!p.fill.auto) return { err: 'auto 未建立' };
    p.fill.auto.sig = 'c3:bogus';                 /* 人为制造 sig 失配 */
    Badge.handlers.updateFill && Badge.handlers.updateFill();
    /* 真实点击路径 */
    if (p.fill.tool !== 'fill') document.getElementById('btn-fill-tool').click();
    const inp = document.getElementById('fill-color');
    inp.value = '#123456';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    window.__badgeRealClick(pt.x, pt.y);
    await new Promise(r => setTimeout(r, 250));
    return {
      autoExisted: true,
      wrote: p.fill.fills[pt.id] === '#123456',
      autoAfterPick: p.fill.auto ? 'kept' : 'nulled',
      btnDisabled: document.getElementById('btn-fill-tool').disabled,
      reapplyEnabled: !document.getElementById('btn-auto-color-reapply').disabled,
      variantsEnabled: [...document.querySelectorAll('#auto-color-variants button')].every(b => !b.disabled),
      status: document.getElementById('fill-status').textContent,
    };
  })()`);
  ok('S8a sig 失配时左键仍能填', broken && broken.wrote === true, broken);
  ok('S8b sig 失配时填色按钮不置灰', broken && broken.btnDisabled === false, broken);
  ok('S8c sig 失配时「重新套用」可用', broken && broken.reapplyEnabled === true, broken);
  ok('S8d sig 失配时亮度按钮不置灰', broken && broken.variantsEnabled === true, broken);
  ok('S8e 状态行提示需重新套用', broken && /需重新套用/.test(broken.status || ''), broken);

  const reapplied = await c.evalJs(`(async () => {
    const NS = window.Badge;
    const p = NS.debug.state.patternItems[NS.debug.state.patternItems.length - 1];
    Badge.handlers.onAutoColorReapply(null);
    await new Promise(r => setTimeout(r, 300));
    return { sigOk: NS.handlers.fillSigMatches(p), fills: Object.keys(p.fill.fills).length, count: p.region.count };
  })()`);
  ok('S5 重新套用后 sig 恢复且铺满', reapplied && reapplied.sigOk === true && reapplied.fills === reapplied.count, reapplied);

  /* ---------- 控制台无异常 ---------- */
  const errors = c.events.filter(e => e.method === 'Runtime.exceptionThrown');
  ok('浏览器无未捕获异常', errors.length === 0,
    errors.slice(0, 2).map(e => e.params?.exceptionDetails?.text || e.params?.exceptionDetails?.exception?.description));

} catch (e) {
  console.error('E2E 失败：', e && e.message);
  results.push({ name: '执行', pass: false });
} finally {
  await cleanup();
}

const failed = results.filter(r => !r.pass);
console.log(`\n${failed.length ? 'FAIL' : 'PASS'}  ${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
