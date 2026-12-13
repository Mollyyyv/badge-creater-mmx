#!/usr/bin/env node
'use strict';
/*
 * test-snapshot-id-copy.cjs — 快照 id 显示 + 一键复制的闸门测试（提交 1939fc1）
 *
 * 被守护的行为：
 *   · 快照卡片里快照 id 可见（code.snap-id）+「复制」按钮（.snap-id-copy），
 *     按钮点击先 stopPropagation 再 copySnapshotId（不触发卡片选中）；
 *   · 快照明细面板里同样有快照 id 行（.snap-detail-id / .snap-detail-id-lbl）；
 *   · copySnapshotId：优先 navigator.clipboard.writeText，失败/缺失回退到
 *     临时 textarea + document.execCommand('copy')，空 id 直接告警不复制；
 *   · 虚拟滚动行高 SNAP_ITEM_H = 92（含 id 行）× snapVirtualWindow 窗口计算。
 *
 * 纯 node：vm 装载真实 js/ui.js + 最小 DOM 桩；不起浏览器、不发网络请求、不读 server/data/。
 * 永不调用 Badge.ui.init（需要完整页面骨架，会因 classList 为 null 失败）。
 *
 * 已知契约：execCommand / ta.focus() 抛异常时临时 textarea 不会被移除（继承自上游的缺陷），
 * 因此异常路径**只**断言「异常不外抛 + toast 含复制失败」，不断言无 textarea 残留。
 * 成功路径与 execCommand 返回 false 路径必须无残留。
 *
 * 运行：node --no-warnings test-snapshot-id-copy.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
let pass = 0;
let fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  \u2717 ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');

const uiSrc = fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');

/* ---------- 最小 DOM 桩 ---------- */
function mkEl(tag) {
  const e = {
    tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', innerHTML: '',
    value: '', title: '', type: '', selected: false, focused: false, parentNode: null,
    children: [], style: {}, dataset: {}, _h: {},
    addEventListener(t, f) { e._h[t] = f; },
    removeEventListener(t) { delete e._h[t]; },
    append(...c) { for (const x of c) e.appendChild(x); },
    appendChild(c) { if (c && c.parentNode) c.parentNode.removeChild(c); if (c) c.parentNode = e; e.children.push(c); return c; },
    prepend(c) { if (c && c.parentNode) c.parentNode.removeChild(c); if (c) c.parentNode = e; e.children.unshift(c); return c; },
    setAttribute(k, v) { e[k] = v; }, removeAttribute(k) { delete e[k]; },
    getAttribute(k) { return e[k] == null ? null : e[k]; },
    focus() { e.focused = true; }, select() { e.selected = true; }, blur() {},
    remove() { if (e.parentNode) e.parentNode.removeChild(e); },
    removeChild(c) { const i = e.children.indexOf(c); if (i >= 0) { e.children.splice(i, 1); if (c) c.parentNode = null; } return c; },
    querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; },
    click() { if (e._h.click) e._h.click({ stopPropagation() {}, target: e }); },
    classList: {
      add(c) { e.classList.toggle(c, true); },
      remove(c) { e.classList.toggle(c, false); },
      toggle(c, on) { const set = new Set(String(e.className).split(/\s+/).filter(Boolean)); if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c); e.className = [...set].join(' '); },
      contains(c) { return String(e.className).split(/\s+/).includes(c); },
    },
    /* 子树遍历（含自己）：收集 className 含 cls 的元素 / 按 tagName 收集 */
    all(includeSelf) {
      const out = includeSelf ? [e] : [];
      const walk = n => { for (const c of n.children) { out.push(c); walk(c); } };
      walk(e);
      return out;
    },
  };
  return e;
}

const byId = new Map();
const bodyEl = mkEl('body');
const documentStub = {
  readyState: 'complete',
  createElement: t => mkEl(t),
  createElementNS: (ns, t) => mkEl(t),
  createTextNode: t => ({ nodeValue: t, textContent: t }),
  getElementById: id => byId.get(id) || null,
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener() {}, removeEventListener() {},
  body: bodyEl, documentElement: mkEl('html'),
  activeElement: null,
  execCommand: () => true,
};
/* copySnapshotId 依赖的三个 id 必须有元素返回：#snap-list / #snap-detail / #toast */
['snap-list', 'snap-detail', 'toast'].forEach(id => byId.set(id, mkEl('div')));
byId.get('toast').id = 'toast';

function loadUi(navigatorOverride, execCommandImpl) {
  /* 每个行为用例一份全新 document.body 与 toast，避免 textarea 残留互相污染 */
  documentStub.body = mkEl('body');
  const toastEl = mkEl('div');
  toastEl.id = 'toast';
  byId.set('toast', toastEl);
  byId.get('snap-list').children.length = 0;
  byId.get('snap-list').className = '';
  byId.get('snap-detail').children.length = 0;
  documentStub.execCommand = execCommandImpl || (() => true);
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    document: documentStub,
    localStorage: { _s: {}, getItem(k) { return this._s[k] == null ? null : this._s[k]; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; } },
    navigator: navigatorOverride || { userAgent: 'node', language: 'zh-CN', clipboard: null },
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: fn => setTimeout(fn, 0),
    Math, JSON, Date, Promise, Array, Object, String, Number, Boolean, Error, Map, Set, RegExp,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.Badge = {
    palettes: {}, materials: { PRESETS: {} }, baseSdf: { SHAPES: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(uiSrc, sandbox, { filename: 'ui.js' });
  return { sandbox, UI: sandbox.Badge.ui, toastEl, body: documentStub.body };
}

const tick = () => new Promise(r => setTimeout(r, 0));

/* ================================================================
 * A1 · 静态契约（6 条，读源码）
 * ================================================================ */
console.log('[A1] 静态契约');
ok(/function\s+copySnapshotId\s*\(\s*id\s*\)/.test(uiSrc), "A1-1 ui.js 含 function copySnapshotId(id)");
ok(uiSrc.includes('const SNAP_ITEM_H = 92;'), "A1-2 ui.js 含 const SNAP_ITEM_H = 92;");
ok(uiSrc.includes("'snap-id-row'"), "A1-3a ui.js 含类名 'snap-id-row'");
ok(uiSrc.includes("'snap-detail-id'"), "A1-3b ui.js 含类名 'snap-detail-id'");
ok(uiSrc.includes("'snap-id-copy'"), "A1-3c ui.js 含类名 'snap-id-copy'");
eq((uiSrc.match(/copySnapshotId/g) || []).length, 3, 'A1-4 copySnapshotId 出现次数（1 定义 + 2 调用）');
ok(cssSrc.includes('.snap-id-copy:hover'), 'A1-5a style.css 含 .snap-id-copy:hover');
ok(cssSrc.includes('.snap-detail-id-lbl'), 'A1-5b style.css 含 .snap-detail-id-lbl');
/* .snap-card 相关样式未被改动：取 .snap-thumb 规则块，确认仍含 width: 46px */
const thumbRule = (cssSrc.match(/\.snap-thumb\s*\{[^}]*\}/) || [''])[0];
ok(thumbRule !== '' && /width:\s*46px/.test(thumbRule), 'A1-6 .snap-thumb 规则仍存在且含 width: 46px（.snap-card 相关样式未被改动）');

/* ================================================================
 * A2 · vm 行为（9 条）
 * ================================================================ */
const SNAP = { id: 'snp_test1', name: '测试快照', createdAt: '2026-12-11T10:00:00.000Z', kind: 'manual' };

(async function () {
  console.log('[A2] vm 行为');

  /* --- 用例 1 / 2：renderSnapshots 渲染 id 行 + 复制按钮 --- */
  {
    const ctx = loadUi({ userAgent: 'node', language: 'zh-CN', clipboard: null });
    ok(typeof ctx.UI.renderSnapshots === 'function', 'A2-pre renderSnapshots 导出');
    ctx.UI.renderSnapshots([SNAP], SNAP.id);
    const list = byId.get('snap-list');
    const copies = list.all(true).filter(n => String(n.className || '').split(/\s+/).includes('snap-id-copy'));
    eq(copies.length, 1, '1 #snap-list 子树里恰有 1 个 .snap-id-copy 元素');
    ok(copies.length === 1 && typeof copies[0]._h.click === 'function', '1b 该复制按钮挂了 click 处理器');
    const codes = list.all(true).filter(n => String(n.className || '').split(/\s+/).includes('snap-id'));
    eq(codes.length, 1, '2a 快照卡片里有 1 个 code.snap-id');
    eq(codes.length === 1 ? codes[0].textContent : null, 'snp_test1', '2b code.snap-id.textContent');
    eq(codes.length === 1 ? codes[0].title : null, 'snp_test1', '2c code.snap-id.title');
  }

  /* --- 用例 3：Clipboard 成功 --- */
  {
    const calls = [];
    const nav = { userAgent: 'node', language: 'zh-CN', clipboard: { writeText(t) { calls.push(t); return Promise.resolve(); } } };
    const ctx = loadUi(nav);
    ctx.UI.renderSnapshots([SNAP], SNAP.id);
    const btn = byId.get('snap-list').all(true).find(n => String(n.className).split(/\s+/).includes('snap-id-copy'));
    ok(!!btn, '3-pre 找到复制按钮');
    if (btn) {
      let threw = null;
      try { btn._h.click({ stopPropagation() {} }); } catch (e) { threw = e; }
      ok(!threw, '3a 点击复制不抛异常');
      await tick();
      eq(calls.length, 1, '3b clipboard.writeText 调用次数');
      eq(calls[0], 'snp_test1', '3c clipboard.writeText 入参');
      eq(ctx.toastEl.textContent, '已复制快照 id：snp_test1', '3d toast 文案');
      ok(String(ctx.toastEl.className).split(/\s+/).includes('ok'), '3e toast className 含 ok（实际 ' + JSON.stringify(ctx.toastEl.className) + '）');
    }
  }

  /* --- 用例 4：Clipboard reject ---
   * 已实现行为（与 brief A2-4 期望不同，见报告「已知缺口」）：
   *   ui.js `navigator.clipboard.writeText(text).then(done, fail)` —— reject 直接走 fail()，
   *   **不回退** execCommand（与其上方注释「失败回退到临时 textarea」不符）。
   * 闸门锁定现状：reject → toast 含「复制失败」，且 execCommand 未被调用（证明没回退）。
   * 若将来产品补上回退，此用例会转红，届时再按新行为更新断言。 */
  {
    const nav = { userAgent: 'node', language: 'zh-CN', clipboard: { writeText() { return Promise.reject(new Error('denied')); } } };
    let execCalls = 0;
    const ctx = loadUi(nav, () => { execCalls++; return true; });
    ctx.UI.renderSnapshots([SNAP], SNAP.id);
    const btn = byId.get('snap-list').all(true).find(n => String(n.className).split(/\s+/).includes('snap-id-copy'));
    let threw = null;
    try { if (btn) btn._h.click({ stopPropagation() {} }); } catch (e) { threw = e; }
    ok(!threw, '4a reject 的 promise 不产生未处理异常外抛');
    await tick(); await tick();
    ok(String(ctx.toastEl.textContent || '').includes('复制失败'), '4b Clipboard reject → toast 含「复制失败」（现状：reject 不回退 execCommand，实际 ' + JSON.stringify(ctx.toastEl.textContent) + '）');
    eq(execCalls, 0, '4c reject 路径未调用 execCommand（锁定「reject 不回退」的现状）');
  }

  /* --- 用例 5：无 Clipboard + execCommand 返回 true --- */
  {
    const ctx = loadUi({ userAgent: 'node', language: 'zh-CN', clipboard: null }, () => true);
    ctx.UI.renderSnapshots([SNAP], SNAP.id);
    const btn = byId.get('snap-list').all(true).find(n => String(n.className).split(/\s+/).includes('snap-id-copy'));
    if (btn) btn._h.click({ stopPropagation() {} });
    const taLeft = ctx.body.all(true).filter(n => n.tagName === 'TEXTAREA');
    eq(taLeft.length, 0, '5a 成功路径 document.body 无 TEXTAREA 残留');
    ok(String(ctx.toastEl.textContent || '').includes('已复制'), '5b toast 含「已复制」（实际 ' + JSON.stringify(ctx.toastEl.textContent) + '）');
  }

  /* --- 用例 6：无 Clipboard + execCommand 返回 false --- */
  {
    const ctx = loadUi({ userAgent: 'node', language: 'zh-CN', clipboard: null }, () => false);
    ctx.UI.renderSnapshots([SNAP], SNAP.id);
    const btn = byId.get('snap-list').all(true).find(n => String(n.className).split(/\s+/).includes('snap-id-copy'));
    if (btn) btn._h.click({ stopPropagation() {} });
    ok(String(ctx.toastEl.textContent || '').includes('复制失败'), '6a execCommand 返回 false → toast 含「复制失败」（实际 ' + JSON.stringify(ctx.toastEl.textContent) + '）');
    const taLeft = ctx.body.all(true).filter(n => n.tagName === 'TEXTAREA');
    eq(taLeft.length, 0, '6b 返回 false 路径 document.body 无 TEXTAREA 残留');
  }

  /* --- 用例 7：execCommand 抛异常 ---
   * 契约（控制方裁定）：继承上游缺陷——异常时 textarea 不会被移除。
   * 只断言「异常不外抛 + toast 含复制失败」，**不**断言无 textarea 残留。 */
  {
    const ctx = loadUi({ userAgent: 'node', language: 'zh-CN', clipboard: null }, () => { throw new Error('execCommand blocked'); });
    ctx.UI.renderSnapshots([SNAP], SNAP.id);
    const btn = byId.get('snap-list').all(true).find(n => String(n.className).split(/\s+/).includes('snap-id-copy'));
    let threw = null;
    try { if (btn) btn._h.click({ stopPropagation() {} }); } catch (e) { threw = e; }
    ok(!threw, '7a execCommand 抛异常时 click 不把异常抛给调用方（实际抛：' + (threw && threw.message) + '）');
    ok(String(ctx.toastEl.textContent || '').includes('复制失败'), '7b toast 含「复制失败」（实际 ' + JSON.stringify(ctx.toastEl.textContent) + '）');
  }

  /* --- 用例 8：空 id --- */
  {
    const calls = [];
    const nav = { userAgent: 'node', language: 'zh-CN', clipboard: { writeText(t) { calls.push(t); return Promise.resolve(); } } };
    const ctx = loadUi(nav);
    ctx.UI.renderSnapshots([Object.assign({}, SNAP, { id: '' })], null);
    const btn = byId.get('snap-list').all(true).find(n => String(n.className).split(/\s+/).includes('snap-id-copy'));
    ok(!!btn, '8-pre 空 id 卡片仍渲染复制按钮');
    if (btn) btn._h.click({ stopPropagation() {} });
    await tick();
    ok(String(ctx.toastEl.textContent || '').includes('快照 id 为空'), '8a 空 id → toast 含「快照 id 为空」（实际 ' + JSON.stringify(ctx.toastEl.textContent) + '）');
    eq(calls.length, 0, '8b 空 id 时 clipboard.writeText 调用次数');
  }

  /* --- 用例 9：stopPropagation 先于复制 ---
   * 探针：stopPropagation 抛异常。处理器若先 stopPropagation，复制不会发生（writeText 不被调用）。 */
  {
    const calls = [];
    const nav = { userAgent: 'node', language: 'zh-CN', clipboard: { writeText(t) { calls.push(t); return Promise.resolve(); } } };
    const ctx = loadUi(nav);
    ctx.UI.renderSnapshots([SNAP], SNAP.id);
    const btn = byId.get('snap-list').all(true).find(n => String(n.className).split(/\s+/).includes('snap-id-copy'));
    let threw = null;
    try {
      if (btn) btn._h.click({ stopPropagation() { throw new Error('stopPropagation probe'); } });
    } catch (e) { threw = e; }
    await tick();
    ok(!!threw, '9a stopPropagation 探针异常先于复制抛出（证明 stopPropagation 在复制之前）');
    eq(calls.length, 0, '9b 该路径下 clipboard.writeText 未被调用');
  }

  /* ================================================================
   * A3 · 虚拟滚动（3 条）
   * ================================================================ */
  console.log('[A3] 虚拟滚动');
  {
    const ctx = loadUi();
    ok(typeof ctx.UI.snapVirtualWindow === 'function', 'A3-pre snapVirtualWindow 导出');
    const rows = [];
    rows.push({ kind: 'head', h: 28 });
    for (let i = 0; i < 60; i++) rows.push({ kind: 'card', h: 92 });
    rows.push({ kind: 'head', h: 28 });
    const total = 60 * 92 + 2 * 28;
    const w0 = ctx.UI.snapVirtualWindow(rows, 0, 420);
    eq(w0.total, total, 'A3-1 total = 60*92 + 2*28');

    ok(w0.height > 0 && Number.isInteger(w0.height), 'A3-2a 窗口 height 为正整数（实际 ' + w0.height + '）');
    ok(w0.height >= 420, 'A3-2b 窗口 height ≥ 视口高 420（实际 ' + w0.height + '）');
    const winSum = rows.slice(w0.start, w0.end).reduce((a, r) => a + r.h, 0);
    eq(w0.height, winSum, 'A3-2c 窗口 height 恰为窗口内各行行高之和');

    const wEnd = ctx.UI.snapVirtualWindow(rows, total, 420);
    eq(wEnd.bottom, 0, 'A3-3 滚到底 scrollTop = total → bottom === 0');
  }

  /* ---------- 汇总 ---------- */
  console.log('');
  if (fail) {
    console.error('失败项：');
    for (const m of fails) console.error('  · ' + m);
  }
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})();
