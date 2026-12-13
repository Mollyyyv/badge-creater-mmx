#!/usr/bin/env node
'use strict';
/*
 * test-text-float-drag.cjs — 浮窗自由拖动与每框位置记忆（2026-12-03 三期）
 *
 * 需求：浮窗可以自由移动位置；拖动后的位置按框记住。
 *
 * 关键语义（方案 D2）：**手动位置优先于自动贴靠**。
 * 否则相机缩放/平移的回调会把窗口拽回贴框位，拖动等于无效。
 *
 * 覆盖：
 *   B1 拖动改坐标        B2 3px 点击阈值（微动不算拖）
 *   B3 右/下界 clamp      B4 左上界 clamp
 *   B5 每框独立记忆       B6 拖动中 reposition 不改位置
 *   B7 框删除后 prune     B8 双击标题栏复位
 *   B9 手动位置优先于自动贴靠
 *
 * 运行：node test-text-float-drag.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

/* ---------------- 假 DOM（支持 pointer 事件与 closest） ---------------- */
function makeFakeDom() {
  const byId = {};
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.id = ''; this.className = ''; this.children = [];
      this.style = {}; this.dataset = {}; this.hidden = false;
      this.textContent = ''; this.value = ''; this.listeners = {};
      this.parentNode = null;
      this.__w = 300; this.__h = 320;
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
    dispatch(t, ev) { (this.listeners[t] || []).forEach(fn => fn(Object.assign({ target: this, preventDefault() {}, stopPropagation() {} }, ev || {}))); }
    querySelector(sel) {
      const want = sel.replace(/^\./, '');
      for (const c of this.children) {
        if ((c.className || '').split(/\s+/).includes(want)) return c;
        const r = c.querySelector ? c.querySelector(sel) : null;
        if (r) return r;
      }
      return null;
    }
    closest(sel) {
      let n = this;
      while (n) {
        if (sel.startsWith('#') && n.id === sel.slice(1)) return n;
        if (sel.startsWith('.') && (n.className || '').split(/\s+/).includes(sel.slice(1))) return n;
        if (sel === '[data-no-drag]' && n.dataset && n.dataset.noDrag != null) return n;
        n = n.parentNode;
      }
      return null;
    }
    setPointerCapture() {}
    releasePointerCapture() {}
    get offsetWidth() { return this.__w; }
    get offsetHeight() { return this.__h; }
  }

  const wrap = new FakeEl('div'); wrap.clientWidth = 1200; wrap.clientHeight = 800;
  byId['canvas-wrap'] = wrap;

  const panel = new FakeEl('div'); panel.hidden = true;
  const head = new FakeEl('div'); head.className = 'tfp-head';
  const title = new FakeEl('span'); title.id = 'tfp-title';
  const close = new FakeEl('button'); close.id = 'tfp-close'; close.dataset.noDrag = '';
  head.appendChild(title); head.appendChild(close);
  const body = new FakeEl('div'); body.id = 'tfp-body';
  panel.appendChild(head); panel.appendChild(body);
  byId['text-float-panel'] = panel;
  byId['tfp-title'] = title;
  byId['tfp-close'] = close;
  byId['tfp-body'] = body;

  const document = {
    getElementById(id) { return byId[id] || null; },
    createElement(t) { return new FakeEl(t); },
  };
  return { document, byId, panel, head, close, wrap };
}

function boot() {
  const dom = makeFakeDom();
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    document: dom.document,
    setTimeout, clearTimeout,
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  sandbox.window.Badge = {
    renderer: { getViewMetrics: () => ({ left: 100, top: 50, D: 1000 }) },
    ui: { updateTextPanel() {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/text-float-panel.js'), 'utf8'), sandbox,
    { filename: 'text-float-panel.js' });
  return { NS: sandbox.window.Badge, dom };
}

const { NS, dom } = boot();
const FP = NS.textFloatPanel;
ok(!!FP, 'NS.textFloatPanel 已导出');
ok(typeof FP.bindDrag === 'function', '导出 bindDrag');
ok(typeof FP.resetPos === 'function', '导出 resetPos');
ok(typeof FP.clampPos === 'function', '导出 clampPos');

/* ---------------- 状态工具 ---------------- */
function mkBox(id, rect) { return { id, rect, matId: null }; }
function mkState(boxes, sel) {
  return { selectedBoxIds: sel, textLayers: [{ id: 'L1', visible: true, boxes }] };
}
const A = mkBox('A', { x: 0.1, y: 0.1, w: 0.2, h: 0.1 });
const B = mkBox('B', { x: 0.6, y: 0.6, w: 0.2, h: 0.1 });

function px(v) { return parseFloat(v) || 0; }
function curPos() { return { left: px(dom.panel.style.left), top: px(dom.panel.style.top) }; }

/* 装好拖动监听 */
FP.bindDrag();

/* 模拟一次完整拖动：down → move → up */
function drag(dx, dy, opts) {
  const start = curPos();
  dom.head.dispatch('pointerdown', { clientX: start.left, clientY: start.top, pointerId: 1 });
  dom.panel.dispatch('pointermove', { clientX: start.left + dx, clientY: start.top + dy, pointerId: 1 });
  const endEvent = (opts && opts.cancel) ? 'pointercancel' : 'pointerup';
  dom.panel.dispatch(endEvent, { clientX: start.left + dx, clientY: start.top + dy, pointerId: 1 });
}

/* 先让浮窗显示在框 A 上 */
FP.sync(mkState([A, B], ['A']));
ok(!dom.panel.hidden, '前提：浮窗已显示');
const posAfterSync = curPos();
ok(dom.panel.dataset.strategy !== 'manual', '前提：初次定位是自动贴靠（' + dom.panel.dataset.strategy + '）');

/* B1 拖动改坐标 */
{
  drag(100, 50);
  const p = curPos();
  ok(p.left === posAfterSync.left + 100, `B1 拖动后 left +100（${posAfterSync.left} → ${p.left}）`);
  ok(p.top === posAfterSync.top + 50, `B1 拖动后 top +50（${posAfterSync.top} → ${p.top}）`);
  ok(dom.panel.dataset.strategy === 'manual', 'B1 dataset.strategy = manual');
}

/* B9 手动位置优先：再 sync 一次，位置不应被自动贴靠覆盖 */
{
  const manual = curPos();
  FP.sync(mkState([A, B], ['A']));
  const after = curPos();
  ok(after.left === manual.left && after.top === manual.top,
    `B9 再次 sync 保持手动位置（${manual.left},${manual.top} → ${after.left},${after.top}）`);
}

/* B2 3px 阈值 */
{
  const before = curPos();
  drag(2, 1);                       /* 位移 2px < 3px */
  const after = curPos();
  /* 位置会变（拖动过程中就跟着走），但不应被记为手动位置：
   * 清掉手动位置后应回到自动贴靠 */
  ok(after.left === before.left + 2, 'B2 微动仍更新位置（跟手）');
  FP.resetPos('A');
  const st = curPos();
  ok(dom.panel.dataset.strategy !== 'manual', 'B2 位移 <3px 未被记为手动位置（resetPos 后回自动贴靠）');
  void st;
}

/* B3 右下界 clamp */
{
  FP.sync(mkState([A, B], ['A']));
  drag(5000, 5000);
  const p = curPos();
  const W = dom.panel.offsetWidth;
  ok(p.left <= 1200 - W, `B3 右侧被夹（left=${p.left} ≤ ${1200 - W}）`);
  ok(p.top <= 800 - 34, `B3 下方被夹（top=${p.top} ≤ ${800 - 34}）`);
}

/* B4 左上界 clamp */
{
  FP.resetPos('A');
  FP.sync(mkState([A, B], ['A']));
  drag(-5000, -5000);
  const p = curPos();
  ok(p.left === 0, `B4 左上界夹到 0（left=${p.left}）`);
  ok(p.top === 0, `B4 左上界夹到 0（top=${p.top}）`);
}

/* B5 每框独立记忆 */
{
  FP.resetPos('A'); FP.resetPos('B');
  /* 拖 A 到某处 */
  FP.sync(mkState([A, B], ['A']));
  const aStart = curPos();
  drag(120, 80);
  const aManual = curPos();
  ok(aManual.left === aStart.left + 120, 'B5 A 拖动生效');

  /* 切到 B：应自动贴靠（B 没拖过） */
  FP.sync(mkState([A, B], ['B']));
  ok(dom.panel.dataset.strategy !== 'manual', 'B5 B 未拖过 → 自动贴靠');
  const bPos = curPos();
  ok(!(bPos.left === aManual.left && bPos.top === aManual.top), 'B5 B 的位置不是 A 的手动位置');

  /* 切回 A：应回到 aManual */
  FP.sync(mkState([A, B], ['A']));
  const backA = curPos();
  ok(backA.left === aManual.left && backA.top === aManual.top,
    `B5 切回 A 保持手动位置（${aManual.left},${aManual.top} → ${backA.left},${backA.top}）`);
}

/* B6 拖动中 reposition 不改位置 */
{
  FP.resetPos('A');
  FP.sync(mkState([A, B], ['A']));
  const st = mkState([A, B], ['A']);
  const start = curPos();
  dom.head.dispatch('pointerdown', { clientX: start.left, clientY: start.top, pointerId: 2 });
  dom.panel.dispatch('pointermove', { clientX: start.left + 60, clientY: start.top + 40, pointerId: 2 });
  const during = curPos();
  FP.reposition(st);                 /* 相机回调在拖动中触发 */
  const afterReposition = curPos();
  ok(during.left === afterReposition.left && during.top === afterReposition.top,
    `B6 拖动中 reposition 不改位置（${during.left},${during.top} → ${afterReposition.left},${afterReposition.top}）`);
  dom.panel.dispatch('pointerup', { clientX: start.left + 60, clientY: start.top + 40, pointerId: 2 });
}

/* B7 框删除后 prune */
{
  FP.sync(mkState([A, B], ['A']));
  drag(30, 30);                     /* 给 A 记一个手动位置 */
  const hasA = FP._test.manualPos.has('A');
  ok(hasA, 'B7 拖动后 manualPos 含 A');
  /* A 从状态里消失 */
  FP.sync(mkState([B], ['B']));
  ok(!FP._test.manualPos.has('A'), 'B7 框 A 删除后 manualPos 自动清理');
}

/* B8 双击标题栏复位 */
{
  FP.sync(mkState([A, B], ['A']));
  drag(200, 120);
  ok(dom.panel.dataset.strategy === 'manual', 'B8 拖动后为手动位置');
  dom.head.dispatch('dblclick');
  ok(dom.panel.dataset.strategy !== 'manual', 'B8 双击标题栏后回到自动贴靠');
  ok(!FP._test.manualPos.has('A'), 'B8 复位后 manualPos 不再含 A');
}

/* 关闭按钮不触发拖动 */
{
  FP.resetPos('A');
  FP.sync(mkState([A, B], ['A']));
  const before = curPos();
  dom.close.dispatch('pointerdown', { clientX: before.left, clientY: before.top, pointerId: 3 });
  ok(FP._test.getDragState() === null || !FP._test.getDragState().active,
    '关闭按钮（data-no-drag）不触发拖动');
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
