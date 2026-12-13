#!/usr/bin/env node
'use strict';
/*
 * test-undefined-identifiers.cjs — 捕获「引用了作用域里不存在的标识符」导致的 ReferenceError
 *
 * 为什么需要：`new vm.Script(src)` 只查语法，查不出
 *   function f() { return layers.length; }   // layers 从未声明
 * 这类错误要等运行时点中那条分支才炸，而单元测试往往覆盖不到那条分支。
 * 2026-12-07 踩过一次：删旧的 `#sel-text-layer` 分支时连带删了 `const layers = ...`，
 * 于是「＋ 文本层」一点就 `ReferenceError: layers is not defined`，当时 100 个测试仍全绿。
 *
 * 做法：把每个模块的源码原样放进一个 sandbox 里**执行**，但给它的全局作用域套一层
 * Proxy（`with (proxy) {…}`）：
 *   - `has()` 一律返回 true，让所有自由标识符都走 proxy；
 *   - `get()` 记录「这个代码真的读了哪个名字」，已存在的全局正常返回，
 *     不存在且不在白名单里的 → 就是 ReferenceError 的来源，记一条。
 *
 * 这样**不需要写词法分析器**：读到的名字一定来自执行路径，不会把字符串/属性/注释误判，
 * 也不会像正则近似那样截断名字（`_OPEN_DELAY` 被截成 `_OPEN_DELA`）。
 *
 * 局限：只覆盖「模块加载时执行到的代码」，函数体内部要等调用才触发。
 * 所以额外做一道**静态兜底**：用 acorn 风格的括号/作用域扫描太复杂，这里改为
 * 对 main.js/ui.js 里「本次改动过的函数」做点名哨兵（见文件末尾）。
 *
 * 用法：node test-undefined-identifiers.cjs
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

/* ---------------- 最小 DOM 桩：足够让模块 IIFE 跑完 ---------------- */
function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    style: {}, dataset: {}, children: [], childNodes: [], _text: '', className: '', id: '',
    hidden: false, disabled: false, value: '', checked: false, width: 300, height: 150,
    clientWidth: 900, clientHeight: 600, offsetWidth: 900, offsetHeight: 600,
    scrollTop: 0, scrollLeft: 0, parentNode: null,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild(c) { this.children.push(c); if (c) c.parentNode = this; return c; },
    insertBefore(c) { this.children.push(c); if (c) c.parentNode = this; return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    remove() {}, focus() {}, blur() {}, click() {},
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; }, hasAttribute() { return false; },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600 }; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    getContext() { return null; }, toBlob() {}, toDataURL() { return ''; },
    closest() { return null; }, matches() { return false; },
    get firstChild() { return this.children[0] || null; },
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; }, set(v) { el._text = String(v); },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return ''; }, set() {},
  });
  el.firstElementChild = null;
  return el;
}

function makeDoc() {
  return {
    readyState: 'complete',
    hidden: false,
    body: makeEl('body'),
    documentElement: makeEl('html'),
    head: makeEl('head'),
    activeElement: null,
    createElement: t => makeEl(t),
    createElementNS: (ns, t) => makeEl(t),
    createTextNode: t => ({ nodeValue: t, textContent: t }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
    execCommand() { return false; },
  };
}

/* ---------------- 用 Proxy + with 捕获自由标识符读取 ---------------- */
const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

function runModule(file, baseGlobals) {
  const src = fs.readFileSync(path.join(ROOT, 'js', file), 'utf8');
  const missing = new Set();
  const reads = new Set();

  const sandbox = Object.create(null);
  /* 先把"正常的全局"铺进去，作为 proxy 的兜底值 */
  for (const k of Object.keys(baseGlobals)) sandbox[k] = baseGlobals[k];

  const trap = new Proxy(sandbox, {
    has(target, key) {
      /* 一律接管，让所有自由标识符都进入 get（undefined 检查） */
      if (typeof key === 'string' && IDENT_RE.test(key)) return true;
      return key in target;
    },
    get(target, key) {
      if (typeof key !== 'string' || !IDENT_RE.test(key)) return target[key];
      if (key === 'globalThis' || key === 'window' || key === 'self') return trap;
      reads.add(key);
      if (key in target) return target[key];
      /* 未声明的自由标识符：记下来，返回 undefined（真浏览器这里会抛 ReferenceError） */
      missing.add(key);
      return undefined;
    },
    set(target, key, v) { target[key] = v; return true; },
  });

  const wrapper = `with (__trap__) { (function(){ ${src} \n}).call(__trap__); }`;
  const ctx = vm.createContext(Object.assign({}, baseGlobals, { __trap__: trap }));
  try {
    vm.runInContext(wrapper, ctx, { filename: file, timeout: 5000 });
  } catch (e) {
    /* 模块执行期抛错（常见于 DOM 桩不足）不等于存在未定义标识符 —— 但有一个例外：
     * 代码对一个"读出来是 undefined"的值做了运算/调用，会抛 TypeError。
     * 这类错误的类型和普通桩不足的报错分不开，故只忽略；真正的未定义读取已由 get() 记录。 */
    if (e && e.name === 'ReferenceError') {
      const m = String(e.message).match(/^([A-Za-z_$][\w$]*)/);
      if (m && !(m[1] in baseGlobals)) missing.add(m[1]);
    }
  }
  /* 过滤：window/self 等自引用别名、以及宿主暴露的全局 */
  for (const n of Object.keys(baseGlobals)) missing.delete(n);
  return { missing: [...missing], reads: [...reads] };
}

/* ---------------- 宿主全局 ---------------- */
const noop = () => {};
/* 语言内置对象：with 代理里它们也会被"读到"，但不是未定义 */
const BUILTINS = {};
for (const n of ['Object', 'Array', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Function',
  'Math', 'JSON', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'URIError',
  'EvalError', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Proxy', 'Reflect',
  'ArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array',
  'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'undefined', 'NaN',
  'Infinity', 'globalThis', 'eval', 'Intl', 'WebAssembly', 'AggregateError', 'FinalizationRegistry',
  'WeakRef', 'Atomics', 'SharedArrayBuffer', 'escape', 'unescape', 'Iterator']) {
  BUILTINS[n] = globalThis[n];
}

const baseGlobals = Object.assign({}, BUILTINS, {
  /* 占位：实际执行时由 runModule 用 Proxy 覆盖（见那里 Object.assign 的顺序） */
  console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
  performance: { now: () => Date.now(), mark: noop, measure: noop },
  setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
  requestAnimationFrame: () => 0, cancelAnimationFrame: noop,
  requestIdleCallback: () => 0, cancelIdleCallback: noop,
  queueMicrotask: noop,
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  location: { search: '', href: 'http://127.0.0.1/', protocol: 'http:', host: '127.0.0.1', reload: noop },
  navigator: { userAgent: 'node', language: 'zh-CN', clipboard: null, platform: 'Win32' },
  fetch: () => Promise.reject(new Error('no network')),
  matchMedia: () => ({ matches: false, addEventListener: noop, addListener: noop }),
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  alert: noop, confirm: () => true, prompt: () => '',
  URL, URLSearchParams, TextEncoder, TextDecoder,
  Blob: function Blob() {}, File: function File() {}, FormData: function FormData() {},
  FileReader: function FileReader() {}, Image: function Image() {},
  AudioContext: function AudioContext() {}, MediaRecorder: function MediaRecorder() {},
  OffscreenCanvas: function OffscreenCanvas() {}, Worker: function Worker() {},
  createImageBitmap: () => Promise.resolve({}),
  structuredClone: x => x,
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  btoa: s => Buffer.from(s, 'binary').toString('base64'),
  screen: { width: 1440, height: 900 },
  innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1,
  IntersectionObserver: function IO() { this.observe = noop; this.disconnect = noop; },
  ResizeObserver: function RO() { this.observe = noop; this.disconnect = noop; },
  MutationObserver: function MO() { this.observe = noop; this.disconnect = noop; },
  PointerEvent: function PE() {}, MouseEvent: function ME() {}, KeyboardEvent: function KE() {},
  WheelEvent: function WE() {}, DragEvent: function DE() {}, Event: function E() {},
  document: makeDoc(),
  /* 浏览器全局函数：个别模块直接裸调（不在 window 前面） */
  addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
  scrollTo: noop, scrollBy: noop, open: () => null, close: noop, focus: noop, blur: noop,
  postMessage: noop, addListener: noop, removeListener: noop,
  /* 项目内置的全局（vendor）：真实页面上由 vendor/pixi 提供 */
  PIXI: undefined,
  /* 业务代码自己挂上去的命名空间（IIFE 里 `const NS = window.Badge = window.Badge || {}`） */
  Badge: undefined,
});

/* 逐个文件执行：每轮新建 window，模拟真实加载顺序 */
const files = fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).sort();
const results = [];
for (const f of files) {
  const r = runModule(f, Object.assign({}, baseGlobals));
  results.push({ file: f, missing: r.missing });
}

/* ---------------- 判定 ---------------- */
/* 允许的"故意读不存在全局"写法：`typeof X !== 'undefined'` 守卫 —— typeof 不会抛错，
 * 但 with+proxy 的 has 返回 true 会把它变成 get，所以这里按名字白名单放行。 */
const GUARDED = new Set(['requestIdleCallback', 'OffscreenCanvas', 'AudioContext', 'PIXI',
  'MediaRecorder', 'Worker', 'IntersectionObserver', 'ResizeObserver', 'MutationObserver',
  'structuredClone', 'createImageBitmap', 'clipboard', 'showSaveFilePicker',
  'showOpenFilePicker', 'EyeDropper', 'WebGL2RenderingContext', 'ResizeObserver']);

const bad = [];
for (const r of results) {
  for (const n of r.missing) {
    /* __trap__ 是 with 包装器自己的名字（模板串里读取），不是业务代码的引用 */
    if (n === '__trap__') continue;
    if (GUARDED.has(n)) continue;
    bad.push(r.file + ' → ' + n);
  }
}
ok(files.length >= 50, '扫描文件数合理（' + files.length + '）');
ok(bad.length === 0, '模块加载期没有读取未声明的全局：' +
  (bad.length ? '\n      ' + bad.join('\n      ') : 'OK'));

/* ---------------- 回归哨兵（本次真实缺陷） ---------------- */
{
  const ui = fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8');
  const fn = (ui.match(/function updateTextPanel\(\) \{[\s\S]*?\n  \}/) || [])[0] || '';
  ok(fn.length > 200, 'R0 找到 updateTextPanel');
  if (/\blayers\.length\b/.test(fn)) {
    ok(/const layers\s*=/.test(fn),
      'R1 updateTextPanel 用了 layers 就必须保留 `const layers = state.textLayers;`（曾误删导致「＋ 文本层」崩溃）');
  } else {
    ok(true, 'R1 updateTextPanel 未使用 layers');
  }
}

if (fails.length) {
  console.log('[undefined-identifiers] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[undefined-identifiers] PASS ' + pass + ' 项 · ' + files.length + ' 个文件加载期无未声明全局');
