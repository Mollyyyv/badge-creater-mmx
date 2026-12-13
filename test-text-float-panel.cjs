#!/usr/bin/env node
'use strict';
/*
 * test-text-float-panel.cjs — 整个「文本框属性」搬进每框独立的悬浮窗（2026-12-03 二期修订）
 *
 * 用户要求：不是只要一个精简小窗，而是把**常驻侧栏的整块「文本框属性」**
 * 变成与单个文本框绑定的悬浮窗 —— 选中哪个框，它旁边就出现属于那个框的完整面板。
 *
 * 覆盖两组：
 *   A. 静态归属：单框参数的控件都应在 #text-float-panel 里，且不在侧栏面板里；
 *      全局项（材质渐变开关 / 平涂阴影 / 内容 / 图层不透明度）必须**留在侧栏**。
 *   B. 运行时行为（假 DOM）：选中显示 / 换框跟随 / 失选隐藏 / 多选隐藏 /
 *      图层隐藏不显示 / 关闭后重新选中恢复 / 定位不压框中心且不出容器。
 *
 * 运行：node test-text-float-panel.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

/* ================= A. 静态归属 ================= */
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const floatStart = html.indexOf('id="text-float-panel"');
  ok(floatStart > 0, 'index.html 有 #text-float-panel');

  const dStart = html.indexOf('<details class="sec" data-panel="text"');
  const dEnd = html.indexOf('</details>', dStart);
  const sidebar = dStart >= 0 ? html.slice(dStart, dEnd) : '';

  const inFloat = id => html.indexOf('id="' + id + '"') > floatStart;
  const inSidebar = id => sidebar.indexOf('id="' + id + '"') >= 0;

  /* 单框参数：必须在浮窗里 */
  const BOX_CONTROLS = {
    'text-rect-x': '框位置 X', 'text-rect-y': '框位置 Y',
    'text-rect-w': '框宽', 'text-rect-h': '框高',
    'text-rotation': '旋转', 'text-font-size': '字号',
    'sel-text-anchor': '锚点', 'sel-text-layout': '布局',
    'sel-text-overflow': '溢出', 'sel-text-material': '材质',
    'sel-text-font': '字体', 'sel-text-weight': '字重',
    'sel-text-filltype': '填充类型', 'text-fill-color': '填充色',
    'text-stroke-w': '描边宽', 'text-stroke-color': '描边色',
    'chk-text-outline': '轮廓开关', 'text-autoshrink': '最小字号保护',
    'btn-box-dup': '复制框', 'btn-box-del': '删除框',
    'btn-box-center-h': '水平居中', 'btn-text-fit': '适配文字',
    /* 2026-12-03 三期：内容输入框也迁入单框浮窗（每个框的文本内容本就属于该框） */
    'text-content': '文本内容', 'btn-text-apply': '应用内容按钮',
  };
  for (const [id, label] of Object.entries(BOX_CONTROLS)) {
    ok(inFloat(id), `单框参数「${label}」(${id}) 在浮窗内`);
    ok(!inSidebar(id), `单框参数「${label}」(${id}) 不在侧栏面板内`);
  }

  /* 全局项：必须留在侧栏，不能进浮窗 */
  const GLOBAL_CONTROLS = {
    'chk-text-mat-on': '启用材质渐变',
    'text-shadow-row': '平涂阴影', 'text-opacity': '图层不透明度',
  };
  for (const [id, label] of Object.entries(GLOBAL_CONTROLS)) {
    ok(inSidebar(id), `全局项「${label}」(${id}) 留在侧栏`);
    ok(!inFloat(id), `全局项「${label}」(${id}) 不放进单框浮窗`);
  }

  /* 「框/层」分页必须已删除（「框」页参数已全进浮窗，「层」页只剩不透明度） */
  ok(html.indexOf('id="text-prop-seg"') < 0, '「框/层」分页 #text-prop-seg 已删除');
  ok(html.indexOf('id="text-layer-props"') < 0, '分页容器 #text-layer-props 已拆除');

  /* 浮窗结构 */
  ok(/id="tfp-title"/.test(html), '浮窗有标题 #tfp-title');
  ok(/id="tfp-close"/.test(html), '浮窗有关闭按钮 #tfp-close');
  ok(/id="tfp-body"/.test(html), '浮窗有滚动容器 #tfp-body');
  ok(/class="float-layer" id="text-float-layer"/.test(html), '有浮层容器 #text-float-layer');
  /* 浮层必须在 canvas-wrap 内、sel-overlay 之前 */
  const cw = html.indexOf('id="canvas-wrap"');
  const fl = html.indexOf('id="text-float-layer"');
  const so = html.indexOf('id="sel-overlay"');
  ok(cw > 0 && cw < fl && fl < so, '浮层在 #canvas-wrap 内且在 #sel-overlay 之前（选区框绘制在浮窗之上）');

  /* 内容区固定在顶部（Q5）：.tfp-content 必须在 .tfp-body 之前 */
  const ci = html.indexOf('class="tfp-content"');
  const bi = html.indexOf('id="tfp-body"');
  ok(ci > 0 && ci < bi, '内容区 .tfp-content 在参数滚动区 .tfp-body 之前（不随滚动消失）');

  /* 关闭按钮不触发拖动 */
  ok(/id="tfp-close"[^>]*data-no-drag|data-no-drag[^>]*id="tfp-close"/.test(html),
    '关闭按钮带 data-no-drag（点关闭不会误触发拖动）');
}

/* ================= A2. 白底样式（2026-12-03 三期） ================= */
{
  const css = fs.readFileSync(path.join(ROOT, 'css', 'style.css'), 'utf8');
  const s = css.indexOf('.float-layer');
  const e = css.indexOf('/* ---------- 选框覆盖层');
  ok(s > 0 && e > s, '找到浮窗 CSS 区间');
  const block = s > 0 && e > s ? css.slice(s, e) : '';

  /* 不得残留任何深色字面量（白底化的核心判据） */
  const DARK = ['rgba(20, 22, 26', '#E8EBEF', '#B9C0C9', '#C9D0D8', '#8E97A3', '#D8DDE4', '#F2F5F8'];
  for (const d of DARK) {
    ok(block.indexOf(d) < 0, `浮窗样式不含深色字面量 ${d}`);
  }
  /* 必须使用侧栏同一套 token */
  ok(/background: var\(--panel\)/.test(block), '浮窗背景用 var(--panel)（与侧栏同色）');
  ok(/color: var\(--text\)/.test(block), '浮窗文字用 var(--text)');
  ok(/border: 1px solid var\(--border\)/.test(block), '浮窗边框用 var(--border)');
  ok(/box-shadow: var\(--shadow-pop\)/.test(block), '浮窗阴影用 var(--shadow-pop)');
  /* 宽度 300px（实测 280px 放不下双标签行） */
  ok(/width: 300px/.test(block), '浮窗宽 300px');
  /* 拖动把手 */
  ok(/cursor: grab/.test(block), '标题栏 cursor: grab');
  ok(/cursor: grabbing/.test(block), '拖动中 cursor: grabbing');
  /* 标签宽度必须交还内容（全局 .ctrl-row .lbl 是 78px，浮窗放不下） */
  ok(/\.text-float-panel \.ctrl-row \.lbl \{[^}]*width: auto/.test(block),
    '浮窗内标签宽度 auto（避免 78px 标签在 300px 里溢出）');
}

/* ================= B. 运行时行为 ================= */
function makeFakeDom() {
  const byId = {};
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.id = ''; this.className = ''; this.children = [];
      this.style = {}; this.dataset = {}; this.hidden = false;
      this.textContent = ''; this.value = ''; this.listeners = {};
    }
    appendChild(c) { this.children.push(c); return c; }
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
    dispatch(t) { (this.listeners[t] || []).forEach(fn => fn({ target: this })); }
    get offsetHeight() { return 320; }
    count() { return 1 + this.children.reduce((s, c) => s + c.count(), 0); }
  }
  const canvasWrap = new FakeEl('div');
  canvasWrap.clientWidth = 1200; canvasWrap.clientHeight = 800;
  const panel = new FakeEl('div');
  panel.hidden = true;
  const title = new FakeEl('span');
  const close = new FakeEl('button');
  byId['canvas-wrap'] = canvasWrap;
  byId['text-float-panel'] = panel;
  byId['tfp-title'] = title;
  byId['tfp-close'] = close;
  const document = {
    getElementById(id) { return byId[id] || null; },
    createElement(tag) { return new FakeEl(tag); },
  };
  return { document, byId, panel, title, close };
}

function boot() {
  const dom = makeFakeDom();
  const uiCalls = { n: 0 };
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    document: dom.document,
    setTimeout, clearTimeout,
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  sandbox.window.Badge = {
    renderer: { getViewMetrics: () => ({ left: 100, top: 50, D: 1000 }) },
    ui: { updateTextPanel() { uiCalls.n++; } },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/text-float-panel.js'), 'utf8'), sandbox,
    { filename: 'text-float-panel.js' });
  return { NS: sandbox.window.Badge, dom, uiCalls };
}

const { NS, dom, uiCalls } = boot();
const FP = NS.textFloatPanel;
ok(!!FP, 'NS.textFloatPanel 已导出');
ok(typeof FP.sync === 'function' && typeof FP.hide === 'function' && typeof FP.isOpen === 'function',
  '导出 sync / hide / isOpen');

function mkBox(id, rect) { return { id, rect, matId: null }; }
function mkState(boxes, sel, layerVisible) {
  return {
    selectedBoxIds: sel,
    textLayers: [{ id: 'L1', visible: layerVisible !== false, boxes }],
  };
}
const A = mkBox('A', { x: 0.1, y: 0.1, w: 0.2, h: 0.1 });
const B = mkBox('B', { x: 0.6, y: 0.6, w: 0.2, h: 0.1 });
const S = (sel, layerVisible) => mkState([A, B], sel, layerVisible);

/* B1 选中显示 */
{
  FP.sync(S(['A']));
  ok(!dom.panel.hidden, 'B1 选中框后浮窗显示');
  ok(dom.panel.dataset.boxId === 'A', 'B1 浮窗绑定 A（实际 ' + dom.panel.dataset.boxId + '）');
  ok(FP.isOpen(), 'B1 isOpen() = true');
  ok(uiCalls.n > 0, 'B1 调用了 ui.updateTextPanel() 回显字段');
  ok(/A/.test(dom.title.textContent), 'B1 标题含框标识（' + dom.title.textContent + '）');
}

/* B2 换框跟随 */
{
  FP.sync(S(['A']));
  const posA = { l: dom.panel.style.left, t: dom.panel.style.top };
  FP.sync(S(['B']));
  ok(dom.panel.dataset.boxId === 'B', 'B2 换框后绑定 B');
  const moved = (dom.panel.style.left !== posA.l) || (dom.panel.style.top !== posA.t);
  ok(moved, 'B2 浮窗位置随框变化（' + posA.l + ',' + posA.t + ' → ' + dom.panel.style.left + ',' + dom.panel.style.top + '）');
}

/* B3 失选隐藏 */
{
  FP.sync(S([]));
  ok(dom.panel.hidden, 'B3 清空选择后隐藏');
  ok(!FP.isOpen(), 'B3 isOpen() = false');
}

/* B4 多选隐藏 */
{
  FP.sync(S(['A', 'B']));
  ok(dom.panel.hidden, 'B4 多选时隐藏（多框参数可能不同，逐框窗会矛盾）');
}

/* B5 图层隐藏不显示 */
{
  FP.sync(S(['A'], false));
  ok(dom.panel.hidden, 'B5 所在图层隐藏时不显示');
}

/* B6 关闭抑制与恢复 */
{
  FP.sync(S(['A']));
  /* 关闭按钮的监听由 bindClose() 安装（main 在 syncFloatPanel 里调用） */
  ok(typeof FP.bindClose === 'function', '导出 bindClose（安装关闭按钮监听）');
  FP.bindClose();
  dom.close.dispatch('click');
  ok(dom.panel.hidden, 'B6 点关闭后隐藏');
  FP.sync(S(['A']));
  ok(dom.panel.hidden, 'B6 同一框再次 sync 仍被抑制（不会立刻弹回）');
  FP.sync(S([]));
  FP.sync(S(['A']));
  ok(!dom.panel.hidden, 'B6 取消选中后重新选中 → 恢复显示');
}

/* B7 几何：不压框中心 + 在容器内 */
{
  const W = 280, H = 320;
  const cases = [
    ['居中普通框', { boxLeft: 400, boxTop: 300, boxRight: 700, boxBottom: 480 }, 1200, 800],
    ['靠右上角', { boxLeft: 950, boxTop: 40, boxRight: 1150, boxBottom: 120 }, 1200, 800],
    ['靠左下角', { boxLeft: 40, boxTop: 650, boxRight: 240, boxBottom: 760 }, 1200, 800],
    ['几乎满屏', { boxLeft: 20, boxTop: 20, boxRight: 1180, boxBottom: 780 }, 1200, 800],
    ['容器 700', { boxLeft: 250, boxTop: 200, boxRight: 450, boxBottom: 360 }, 700, 700],
  ];
  for (const [name, box, ww, wh] of cases) {
    const p = FP.pickPlacement(box, W, H, ww, wh);
    const cx = (box.boxLeft + box.boxRight) / 2;
    const cy = (box.boxTop + box.boxBottom) / 2;
    const covers = p.left <= cx && cx <= p.left + W && p.top <= cy && cy <= p.top + H;
    const inside = p.left >= 8 && p.top >= 8 && p.left + W <= ww - 8 && p.top + H <= wh - 8;
    ok(!covers, `B7 ${name}：不压框中心（strategy=${p.strategy}）`);
    ok(inside, `B7 ${name}：完全在容器内`);
  }
}

/* B8 单节点：反复 sync 不增长 DOM */
{
  const n0 = dom.panel.count();
  for (let i = 0; i < 20; i++) FP.sync(S(i % 2 ? ['A'] : ['B']));
  ok(dom.panel.count() === n0, `B8 反复 sync 20 次 DOM 节点数不变（${n0}）`);
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
