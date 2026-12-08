#!/usr/bin/env node
'use strict';
/*
 * test-boot-smoke.cjs — 用最小 DOM 桩在 Node 里真实执行 index.html 的全部脚本
 *
 * 目的：静态断言查不出「某个模块执行到一半抛错」「NS.x 被覆盖」「boot 在 DOM 桩下崩」。
 * 这里按 index.html 里的顺序 load 每个 js 文件（只执行，不渲染），然后：
 *   1. Badge.boot.checkModules() 必须 ok（证明 40 个脚本都真的定义了各自的 NS.*）；
 *   2. 缺失任意一个模块时，checkModules 必须点名该文件；
 *   3. DOMContentLoaded 触发的 boot() 在无 WebGL 的桩里必须走「WebGL 不可用」分支而不是抛 TypeError。
 *
 * 这不是浏览器替代品（不覆盖 GLSL 编译与像素），只覆盖「脚本加载 → 导出 → 启动前检查」这一段。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

function srcList() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  return (html.match(/<script src="([^"]+)"/g) || []).map(s => s.match(/src="([^"]+)"/)[1]);
}

/* ---------- 最小 DOM 桩 ---------- */
function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    style: {}, dataset: {}, children: [], childNodes: [], _text: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    hidden: false, disabled: false, value: '', checked: false, textContent: '', innerHTML: '',
    clientWidth: 900, clientHeight: 600, offsetWidth: 900, offsetHeight: 600, width: 300, height: 150,
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    remove() {}, focus() {}, blur() {}, click() {}, setAttribute() {}, removeAttribute() {},
    getAttribute() { return null; }, hasAttribute() { return false; },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600 }; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    getContext() { return null; },   /* 关键：无 WebGL 上下文 */
    toBlob() {}, toDataURL() { return ''; },
  };
  return el;
}

function makeSandbox() {
  const listeners = {};
  const doc = {
    readyState: 'loading',
    createElement: t => makeEl(t),
    createElementNS: (ns, t) => makeEl(t),
    createTextNode: t => ({ nodeValue: t, textContent: t }),
    getElementById: () => null,     /* 页面骨架缺失：只验证脚本能否执行完 */
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: makeEl('html'),
    body: makeEl('body'),
    head: makeEl('head'),
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    fonts: { ready: Promise.resolve(), add() {}, check: () => true },
  };
  const store = {};
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    document: doc,
    navigator: { userAgent: 'node-boot-smoke', language: 'zh-CN', platform: 'node', clipboard: null },
    location: { href: 'file:///index.html', protocol: 'file:', search: '', hash: '' },
    devicePixelRatio: 1,
    innerWidth: 1280, innerHeight: 800,
    requestAnimationFrame: fn => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: id => clearTimeout(id),
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    performance: { now: () => Date.now() },
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; },
    },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    Blob: class Blob { constructor(parts, opts) { this.parts = parts; this.type = (opts || {}).type || ''; } },
    File: class File {}, FileReader: class FileReader {
      readAsDataURL() { setTimeout(() => this.onload && this.onload({ target: { result: 'data:,' } }), 0); }
      readAsArrayBuffer() { setTimeout(() => this.onload && this.onload({ target: { result: new ArrayBuffer(0) } }), 0); }
      readAsText() { setTimeout(() => this.onload && this.onload({ target: { result: '' } }), 0); }
    },
    Image: class Image { constructor() { this.width = 0; this.height = 0; } set src(v) { this._src = v; } get src() { return this._src; } },
    OffscreenCanvas: undefined,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    alert() {}, prompt: () => null, confirm: () => true,
    fetch: () => Promise.reject(new Error('no network in smoke')),
    MediaRecorder: undefined,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    _domListeners: listeners,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.parent = sandbox;
  sandbox.top = sandbox;
  return sandbox;
}

/* ---------- 执行 ---------- */
const files = srcList();
ok(files.length > 30, 'index.html 列出了全部脚本（' + files.length + ' 个）');

const sandbox = makeSandbox();
const ctx = vm.createContext(sandbox);
const execErrors = [];
const executed = [];
files.forEach(rel => {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) { execErrors.push({ rel, err: new Error('文件不存在') }); return; }
  const code = fs.readFileSync(abs, 'utf8');
  try {
    vm.runInContext(code, ctx, { filename: rel, displayErrors: true });
    executed.push(rel);
  } catch (err) {
    execErrors.push({ rel, err });
  }
});

ok(execErrors.length === 0, '全部脚本可在最小 DOM 桩下执行完（失败：'
  + execErrors.map(e => e.rel + ': ' + e.err.message).join(' | ') + '）');
ok(executed.length === files.length, '实际执行脚本数 = 声明数（' + executed.length + '/' + files.length + '）');

const Badge = sandbox.Badge;
ok(!!Badge, 'window.Badge 命名空间存在');
ok(!!Badge && !!Badge.boot, 'Badge.boot 已暴露');
ok(!!Badge && typeof Badge.boot.checkModules === 'function', 'Badge.boot.checkModules 是函数');

/* ---------- 1. 全量加载后自检应为 ok ---------- */
let rep = null;
try { rep = Badge.boot.checkModules(); } catch (e) { console.error(e); }
ok(!!rep, 'checkModules() 可调用');
if (rep) {
  ok(rep.pixi === true, 'vendor/pixi 在桩里成功执行（PIXI 全局存在）');
  ok(rep.missing.length === 0, '无缺失模块（missing: ' + JSON.stringify(rep.missing) + '）');
  ok(rep.broken.length === 0, '无导出不完整的模块（broken: ' + JSON.stringify(rep.broken) + '）');
  ok(rep.ok === true, 'checkModules().ok === true');
}

/* ---------- 2. 缺失模块必须被点名 ---------- */
['renderer', 'ui', 'shader', 'textLayers', 'sha256', 'snapshotDoc', 'dbClient'].forEach(k => {
  const backup = Badge[k];
  delete Badge[k];
  let r2 = null;
  try { r2 = Badge.boot.checkModules(); } catch (e) { r2 = null; }
  Badge[k] = backup;
  ok(!!r2 && r2.ok === false, '删掉 NS.' + k + ' 后 checkModules().ok === false');
  ok(!!r2 && r2.missing.some(m => m.name === k), '删掉 NS.' + k + ' 后 missing 里点名 ' + k);
});

/* ---------- 3. 导出名齐备 ---------- */
const expect = ['ui', 'ai', 'renderer', 'shader', 'materials', 'lighting', 'textLayers', 'textBake',
  'exporter', 'help', 'palettes', 'history', 'layerStack', 'selectionOverlay', 'fonts', 'sdf',
  'contours', 'sampleSvg', 'matrix', 'textExtent', 'textShadow', 'animExport',
  /* P0-4 数据库/快照数据层：moduleSpec 从此 18 → 21 项（04 册 §2.5 契约升级） */
  'sha256', 'snapshotDoc', 'dbClient'];
const absent = expect.filter(k => !Badge[k]);
ok(absent.length === 0, '关键命名空间齐备（缺：' + absent.join(',') + '）');

/* ---------- 4. DOMContentLoaded → boot() 不得抛 TypeError ---------- */
const bootListeners = (sandbox._domListeners['DOMContentLoaded'] || []);
ok(bootListeners.length > 0, 'main.js 注册了 DOMContentLoaded 启动钩子');
let bootThrew = null;
try { bootListeners.forEach(fn => fn()); } catch (e) { bootThrew = e; }
ok(!bootThrew, 'boot() 在无 WebGL 的桩里不抛异常（实际：' + (bootThrew && bootThrew.message) + '）');
ok(!(bootThrew && /reading 'init'/.test(bootThrew.message)), 'boot() 不再产生 reading \'init\' 类 TypeError');

/* ---------- 5. renderer.init 的错误分类 ---------- */
let coded = null;
try { Badge.renderer.init(makeEl('div')); } catch (e) { coded = e; }
ok(!!coded, 'renderer.init 在 WebGL 不可用时抛错');
ok(!!coded && coded.code === 'NO_WEBGL', 'renderer.init 抛 code=NO_WEBGL（实际 ' + (coded && coded.code) + '）');
ok(!!coded && /WebGL/.test(coded.message), 'NO_WEBGL 文案提到 WebGL');

/* PixiJS 缺失分支。注意：vendor/pixi 用 `var PIXI=` 建立全局绑定，
 * vm 上下文里的 var 绑定 delete 不掉（delete 只作用于 configurable 属性），
 * 因此这里把 PIXI 显式遮蔽成 null —— 与「<script src="vendor/pixi..."> 根本没加载」等价。 */
vm.runInContext('this.__realPixi = window.PIXI;', ctx);
Object.defineProperty(sandbox, 'PIXI', { value: null, writable: true, configurable: true, enumerable: true });
let coded2 = null;
try { Badge.renderer.init(makeEl('div')); } catch (e) { coded2 = e; }
Object.defineProperty(sandbox, 'PIXI', {
  value: vm.runInContext('this.__realPixi', ctx), writable: true, configurable: true, enumerable: true,
});
ok(!!coded2 && coded2.code === 'NO_PIXI', 'PIXI 缺失时 renderer.init 抛 code=NO_PIXI（实际 ' + (coded2 && coded2.code) + '）');
ok(!!coded2 && /PixiJS 未加载/.test(coded2.message), 'NO_PIXI 文案明确写「PixiJS 未加载」');
ok(!!coded2 && !/reading 'init'/.test(coded2.message), 'NO_PIXI 不再是含糊的 reading \'init\' TypeError');

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
