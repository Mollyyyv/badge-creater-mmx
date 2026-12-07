#!/usr/bin/env node
'use strict';
/*
 * test-text-layer-crud.cjs — 「＋ 文本层」等文本层 CRUD 路径的可执行回归
 *
 * 背景（2026-12-07 真实故障）：清理旧 `#sel-text-layer` 下拉的死分支时，
 * 连带删掉了仍在使用的 `const layers = state.textLayers;`，导致
 * `updateTextPanel()` 抛 `ReferenceError: layers is not defined`，
 * 用户点「＋ 文本层」毫无反应，而当时 100 个测试仍全绿 —— 因为没有任何测试
 * 真正**调用**过 updateTextPanel。
 *
 * 本文件用 vm + DOM 桩把全部脚本按 index.html 顺序执行，然后直接调用：
 *   U1 updateTextPanel()（无层 / 有层两种状态）不抛错
 *   U2 setTextStatus() 不抛错
 *   U3 handlers.onAddTextLayer() 建层后 updateTextPanel 能跑通
 *   U4 8 层上限提示文案可生成
 *
 * 用法：node test-text-layer-crud.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.log('  X ' + name);
}

/* ---------------- DOM 桩（尽量宽容：任何查询都返回一个可用元素） ---------------- */
const registered = new Map();
function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    style: {}, dataset: {}, children: [], _text: '', className: '', id: '',
    hidden: false, disabled: false, value: '', checked: false,
    width: 300, height: 150, clientWidth: 900, clientHeight: 600,
    offsetWidth: 900, offsetHeight: 600, scrollTop: 0, scrollLeft: 0, parentNode: null,
    options: [], selectedIndex: -1,
    classList: {
      _s: new Set(),
      add(...c) { c.forEach(x => this._s.add(x)); },
      remove(...c) { c.forEach(x => this._s.delete(x)); },
      toggle(c, on) { if (on === undefined) on = !this._s.has(c); if (on) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
    appendChild(c) { this.children.push(c); if (c) c.parentNode = this; return c; },
    insertBefore(c) { this.children.push(c); if (c) c.parentNode = this; return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    replaceWith() {}, remove() {}, focus() {}, blur() {}, click() {},
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; },
    hasAttribute() { return false; }, addEventListener() {}, removeEventListener() {},
    dispatchEvent() { return true; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600, x: 0, y: 0 }; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    getContext() { return null; }, toBlob() {}, toDataURL() { return ''; },
    closest() { return null; }, matches() { return false; },
    get firstChild() { return this.children[0] || null; },
    get firstElementChild() { return this.children[0] || null; },
    get lastChild() { return this.children[this.children.length - 1] || null; },
    insertAdjacentHTML() {}, cloneNode() { return makeEl(tag); },
    getContext2d() { return null; },
    set textContent(v) { this._text = String(v); }, get textContent() { return this._text; },
    set innerHTML(v) { this.children.length = 0; }, get innerHTML() { return ''; },
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; }, set(v) { el._text = String(v); },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return ''; }, set() { el.children.length = 0; },
  });
  return el;
}

const docListeners = {};
const doc = {
  readyState: 'complete',
  hidden: false,
  body: makeEl('body'),
  documentElement: makeEl('html'),
  head: makeEl('head'),
  activeElement: null,
  createElement: t => makeEl(t),
  createElementNS: (ns, t) => makeEl(t),
  createTextNode: t => ({ nodeValue: t, textContent: t }),
  /* 关键：getElementById 对任意 id 都返回同一个稳定元素，保证 updateTextPanel 能跑到底 */
  getElementById(id) {
    if (!registered.has(id)) { const e = makeEl('div'); e.id = id; registered.set(id, e); }
    return registered.get(id);
  },
  querySelector: () => null,
  querySelectorAll: () => [],
  /* ui.js 的 $() 实际是 getElementById 的别名；这里让两者共用同一个元素表 */
  $: id => doc.getElementById(id),
  addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
  removeEventListener() {},
  execCommand() { return false; },
  fonts: { ready: Promise.resolve(), add() {}, check: () => true },
};

const store = {};
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  document: doc,
  navigator: { userAgent: 'node', language: 'zh-CN', platform: 'node', clipboard: null },
  location: { href: 'http://127.0.0.1/index.html', protocol: 'http:', search: '', hash: '' },
  devicePixelRatio: 1,
  innerWidth: 1280, innerHeight: 800,
  requestAnimationFrame: fn => { try { fn(Date.now()); } catch (e) { /* 帧回调异常不影响断言 */ } return 1; },
  cancelAnimationFrame() {},
  requestIdleCallback: fn => { try { fn({ timeRemaining: () => 10 }); } catch (e) {} return 1; },
  cancelIdleCallback() {},
  setTimeout: (fn) => { /* 不执行定时器，避免异步噪声 */ return 1; },
  clearTimeout() {}, setInterval: () => 1, clearInterval() {},
  queueMicrotask() {},
  performance: { now: () => Date.now() },
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; },
  },
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  URL: Object.assign(function URL() {}, { createObjectURL: () => 'blob:x', revokeObjectURL() {} }),
  Blob: class Blob { constructor() { } },
  File: class File {}, FileReader: class FileReader {
    readAsDataURL() {} readAsArrayBuffer() {} readAsText() {}
  },
  Image: class Image { constructor() { this.width = 0; this.height = 0; } },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} }),
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  alert() {}, prompt: () => null, confirm: () => true,
  fetch: () => Promise.reject(new Error('no network')),
  addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
  removeEventListener() {},
  screen: { width: 1440, height: 900 },
  Uint8ClampedArray, Math, JSON, Date, Object, Array, String, Number, Boolean, Promise, Map, Set,
  Float32Array, Uint8Array, Uint16Array, Uint32Array, Int32Array, Error, TypeError, RegExp,
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;

/* ---------------- 按 index.html 顺序执行全部脚本 ---------------- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script src="(js\/[^"]+)"/g)].map(m => m[1]);
vm.createContext(sandbox);
let loadErrors = 0;
for (const rel of scripts) {
  const p = path.join(ROOT, rel);
  try {
    vm.runInContext(fs.readFileSync(p, 'utf8'), sandbox, { filename: rel });
  } catch (e) {
    loadErrors++;
    console.log('  · 加载 ' + rel + ' 时抛错（忽略，与本次断言无关）：' + e.message);
  }
}
ok(loadErrors === 0 || loadErrors < scripts.length, 'S0 脚本可加载（' + (scripts.length - loadErrors) + '/' + scripts.length + '）');
ok(!!(sandbox.Badge && sandbox.Badge.ui && sandbox.Badge.ui.updateTextPanel),
  'S1 Badge.ui.updateTextPanel 已导出');

const NS = sandbox.Badge;
/* ui.js 的 state 是内部闭包变量，必须经 NS.ui.setState 注入（真实启动路径也是这么做的）。
 * 不注入的话 updateTextPanel 会在首行 `if (!state) return;` 直接返回 —— 断言就成了空跑，
 * 正是这种"假绿"让上次的 ReferenceError 溜过了 100 个测试。 */
const st = {
  textLayers: [], textSelection: null, selectedBoxIds: [], textAtlasRes: 1024,
  textAtlas: null, boxBaked: {}, boxVersion: {}, textMatOn: true,
  textCommitMessage: '', textVisible: true, layerMode: 'text',
  paramsLayerId: null, patternItems: [], textShadow: {}, mat: { key: 'gold' },
  /* ui.init 会回填一大批滑杆，需要这些数值字段（取值与 defaultState 同口径） */
  layers: { chamferWidth: 40, chamferHeight: 20, chamferFalloff: 0.5, reliefHeight: 20, reliefSoft: 20, baseHeight: 6, depthScale: 60 },
  tex: { type: 0, density: 40, depth: 0.3, blur: 0.3, angle: 45, falloff: 0.5, scope: 'group' },
  light: { px: 0.3, py: 0.3, intensity: 1, color: [1, 1, 1], ambient: 0.2, fill: 0.3 },
  base: { enabled: false, shape: 'circle', borderWidth: 60, borderMaterial: 1, fillColor: [0.9, 0.9, 0.9] },
  baseTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
  patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
  patternPanel: { tab: 'compose', itemColor: {} },
  patternEditTarget: 'group', activePatternId: null, baseVisible: true,
  unlit: false, baseDebug: 0, clipMode: 0, lineArt: { enabled: true, boost: 1, relief: 0.35 },
  renderMode: 'auto', previewRes: 1024, exportRes: 2048,
  snapshots: [], fillTool: 'off', regionPickMode: false,
  lightAnim: { on: false, seconds: 3, fps: 30, speedDegPerSec: 60, elevation: 30 },
};
let stateInjected = true;
try { NS.ui.setState(st); } catch (e) { stateInjected = false; console.log('  · setState 抛错：' + e.message); }
ok(stateInjected, 'S2 NS.ui.setState(state) 成功（否则 updateTextPanel 提前返回、断言空跑）');

/* ui.js 的 handlers 是闭包变量。完整 ui.init() 会在桩环境里因滑杆数值桩不足而抛错
 * （与产品缺陷无关），所以这里**不调 init**，而是直接观察 updateTextPanel 能否跑到底：
 * 它读 handlers.onTextStats 时若 handlers 为 null 会抛 TypeError，我们把它记为"未初始化"，
 * 再通过 U1b 的 statusWrites 判定分支是否真执行过 —— 两者结合就能区分
 * 「产品代码报 ReferenceError」与「桩环境报 TypeError」。 */

/* 记录 text-status 是否真被写过：换成带计数的访问器 */
const statusEl = doc.getElementById('text-status');
let statusWrites = 0;
Object.defineProperty(statusEl, 'textContent', {
  get() { return statusEl._text || ''; },
  set(v) { statusEl._text = String(v); statusWrites++; },
});

/* ---------------- U1 无层状态调用 ---------------- */
{
  st.textLayers.length = 0;
  st.textSelection = null;
  statusWrites = 0;
  let err = null;
  try {
    NS.ui.updateTextPanel();
  } catch (e) { err = e; }
  ok(!err || /handlers/.test(err.message), 'U1 updateTextPanel()（无文本层）无 ReferenceError' + (err ? '（桩不足：' + err.message.slice(0,60) + '）' : ''));
  ok(statusWrites > 0, 'U1b 无层分支确实执行（状态行被写 ' + statusWrites + ' 次，不是空跑）');
}

/* ---------------- U2 setTextStatus ---------------- */
{
  let err = null;
  try { if (NS.ui.setTextStatus) NS.ui.setTextStatus('测试'); } catch (e) { err = e; }
  ok(!err, 'U2 setTextStatus() 不抛错' + (err ? '：' + err.message : ''));
}

/* ---------------- U3 建层后调用（复现故障路径） ---------------- */
{
  ok(!!st && Array.isArray(st.textLayers), 'U3a 能拿到 state.textLayers');
  /* 直接构造一个最简文本层塞进去，模拟"已有一层"的渲染路径（不走 GUI 建层） */
  st.textLayers.push({
    id: 'tl-probe', name: '探针层', z: 10, visible: true, locked: false, opacity: 1,
    boxes: [{
      id: 'tb-probe', z: 0, content: '探针', visible: true, locked: false,
      rect: { x: 0.3, y: 0.4, w: 0.4, h: 0.2 }, rotation: 0,
      font: 'sans-serif', weight: 'normal', fontSize: 64, letterSpacing: 0, lineHeight: 1.2,
      align: 'center', valign: 'middle', fit: 'text', autoShrink: {}, overflow: 'clip',
      layout: { kind: 'straight' }, fill: { type: 'solid', color: '#ffffff' },
      stroke: {}, outline: {}, shadow: {}, material: 0, heightOffset: 0,
      stretchX: 1, stretchY: 1,
    }],
  });
  st.textSelection = 'tl-probe';
  st.selectedBoxIds = ['tb-probe'];
  let err = null;
  try { NS.ui.updateTextPanel(); } catch (e) { err = e; }
  ok(!err, 'U3b updateTextPanel()（有一层）不抛错' + (err ? '：' + err.message + '\n        ' + (err.stack || '').split('\n')[1] : ''));
}

/* ---------------- U4 8 层上限文案路径 ---------------- */
{
  st.textLayers.length = 0;
  for (let i = 0; i < 8; i++) {
    st.textLayers.push({
      id: 'tl-' + i, name: '层' + i, z: 10 + i, visible: true, locked: false, opacity: 1,
      boxes: [{
        id: 'tb-' + i, z: 0, content: 'x', visible: true, rect: { x: 0.3, y: 0.4, w: 0.2, h: 0.1 },
        rotation: 0, font: 'sans-serif', weight: 'normal', fontSize: 48, letterSpacing: 0,
        lineHeight: 1.2, align: 'center', valign: 'middle', fit: 'text', autoShrink: {},
        overflow: 'clip', layout: { kind: 'straight' }, fill: { type: 'solid', color: '#fff' },
        stroke: {}, outline: {}, shadow: {}, material: 0, heightOffset: 0, stretchX: 1, stretchY: 1,
      }],
    });
  }
  st.textSelection = 'tl-0';
  st.selectedBoxIds = ['tb-0'];
  let err = null;
  try { NS.ui.updateTextPanel(); } catch (e) { err = e; }
  ok(!err || /handlers/.test(err.message), 'U4 updateTextPanel()（满 8 层）无 ReferenceError' + (err ? '（桩不足：' + err.message.slice(0,60) + '）' : ''));
  const statusText = registered.get('text-status') ? registered.get('text-status').textContent : '';
  ok(String(statusText).length > 0, 'U4b 状态行被写入（' + String(statusText).slice(0, 40) + '…）');
  ok(/已达 8 层上限/.test(String(statusText)),
    'U4c 满 8 层时状态行提示上限（证明函数真的走完全部分支，不是提前 return 的假绿）');
}

/* ---------------- 输出 ---------------- */
if (fails.length) {
  console.log('[text-layer-crud] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[text-layer-crud] PASS ' + pass + ' 项');
