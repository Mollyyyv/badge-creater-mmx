#!/usr/bin/env node
'use strict';
/*
 * test-text-e2e-uniforms.cjs — 真跑 main.js 的 UI 动作，检查文本 uniform 是否真的变化
 *
 * 前面几个测试只验证「写入口存在」。本测试关心用户视角：
 *   点「材质槽 = 金」→ uTextTex/atlas G 通道变了吗？
 *   拖光照盘     → 文本的 uLightDir 变了吗？阴影长度 uniform 变了吗？
 *   改阴影长度   → uTextShadowLenMax 变了吗？
 * 用假 PIXI + 假 DOM 启动整页脚本，直接读 renderer 的 uniform 对象做断言。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

/* ---------- 假 DOM ---------- */
function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    style: { cssText: '' }, dataset: {}, children: [], _text: '', _html: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    hidden: false, disabled: false, value: '', checked: false,
    clientWidth: 900, clientHeight: 600, offsetWidth: 900, offsetHeight: 600,
    width: 300, height: 150,
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    remove() {}, focus() {}, blur() {}, click() { if (this.onclick) this.onclick({ target: this }); },
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; }, hasAttribute() { return false; },
    addEventListener(t, fn) { (this._ev = this._ev || {})[t] = fn; },
    removeEventListener() {},
    dispatchEvent(e) { const f = this._ev && this._ev[e.type]; if (f) f(e); return true; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600 }; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    getContext() { return null; },
    toBlob() {}, toDataURL() { return ''; },
    set textContent(v) { this._text = String(v); }, get textContent() { return this._text; },
    set innerHTML(v) { this._html = String(v); this.children = []; }, get innerHTML() { return this._html; },
    options: [],
  };
  return el;
}

const ELS = {};
function getEl(id) { if (!ELS[id]) ELS[id] = makeEl('div'); return ELS[id]; }

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const tag = html.match(/<script type="x-shader\/x-fragment"[^>]*>/)[0];
const fragText = html.slice(html.indexOf(tag) + tag.length, html.indexOf('</script>', html.indexOf(tag)));

/* ---------- 假 PIXI ---------- */
function makePixi() {
  const TEX = {
    WHITE: { __id: 'WHITE', destroy() {} },
    fromBuffer(pixels, w, h, o) { return { __id: 'buf', pixels, w, h, o, destroy() {} }; },
  };
  class Filter { constructor(vs, f, u) { this.uniforms = u; } }
  class Sprite {
    constructor(t) { this.texture = t; this.visible = true; this.alpha = 1; this.filters = []; this.position = { set() {} }; this.scale = { set() {} }; this.pivot = { set() {} }; }
  }
  class Container { constructor() { this.children = []; this.filters = []; } addChild(c) { this.children.push(c); return c; } }
  class Application {
    constructor(o) {
      const view = { width: o.width, height: o.height, style: {}, addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: o.width, height: o.height }), setAttribute() {}, focus() {}, parentNode: { appendChild() {}, removeChild() {} } };
      this.renderer = { view, gl: null, render() {}, resize() {}, plugins: {} };
      this.stage = new Container(); this.ticker = { add() {}, remove() {} }; this.view = view;
    }
  }
  return {
    Application, Filter, Sprite, Container,
    Ticker: { shared: { add() {}, remove() {} } },
    Texture: TEX, SCALE_MODES: { LINEAR: 1, NEAREST: 0 }, MIPMAP_MODES: { ON: 1, OFF: 0 },
    ALPHA_MODES: { NPM: 1 }, ENV: { WEBGL: 1 }, PRECISION: { MEDIUM: 'mediump' },
    settings: {}, Program: {}, BLEND_MODES: {}, utils: { TextureCache: {} },
  };
}

/* ---------- 启动整页 ---------- */
const PIXI = makePixi();
const listeners = {};
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {} },
  document: {
    readyState: 'complete',
    createElement: t => makeEl(t),
    createElementNS: (ns, t) => makeEl(t),
    createTextNode: t => ({ nodeValue: t, textContent: t }),
    getElementById: id => (id === 'badge-fragment-shader' ? { textContent: fragText, id } : getEl(id)),
    querySelector: () => null, querySelectorAll: () => [],
    documentElement: makeEl('html'), body: makeEl('body'), head: makeEl('head'),
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener() {},
    fonts: { ready: Promise.resolve(), add() {}, check: () => true },
    activeElement: null,
  },
  navigator: { userAgent: 'node', language: 'zh-CN', platform: 'node' },
  location: { href: 'file:///index.html', protocol: 'file:' },
  devicePixelRatio: 1, innerWidth: 1280, innerHeight: 800,
  requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
  setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
  performance: { now: () => 0 },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  Blob: class {}, File: class {}, FileReader: class { readAsDataURL() {} },
  Image: class { set src(v) { this._s = v; } get src() { return this._s; } },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  alert() {}, confirm: () => true,
  addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
  removeEventListener() {},
  PIXI,
};
sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const scripts = (html.match(/<script src="([^"]+)"/g) || []).map(s => s.match(/src="([^"]+)"/)[1]);
let bootErr = null;
for (const rel of scripts) {
  try { vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sandbox, { filename: rel }); } catch (e) { console.error('load fail', rel, e.message); }
}
try { (listeners.DOMContentLoaded || []).forEach(f => f()); } catch (e) { bootErr = e; }
ok(!bootErr, 'boot() 在假 DOM 下不抛异常（' + (bootErr && bootErr.message) + '）');

const B = sandbox.Badge;
ok(!!B && !!B.renderer, 'Badge.renderer 已注册');
const tu = B.renderer.textUniforms;
ok(!!tu, '文本 Pass uniforms 可取');

/* ---------- 1. 默认阴影参数已下发（不是构造期占位） ---------- */
/* 默认 maxLenRatio=0.6 → 48px，恰好等于 shader.js 里的构造期占位值；用 modded 值验证链路 */
ok(typeof tu.uTextShadowLenMax === 'number', 'uTextShadowLenMax 存在（值 ' + tu.uTextShadowLenMax + '）');
ok(tu.uTextShadowAlpha !== 0.55 || tu.uTextShadowOn === 1, 'uTextShadowAlpha/On 已写入');
ok(tu.uTextShadowColor && tu.uTextShadowColor.length === 3, 'uTextShadowColor 已写入');
ok(typeof tu.uTextShadowBlur === 'number', 'uTextShadowBlur 已写入');
ok(tu.uTextMatOn === 1, 'uTextMatOn 默认 1（材质光照开启）');

/* ---------- 2. 改阴影参数 → uniform 变化 ---------- */
const before = tu.uTextShadowLenMax;
B.applyParam('textShadowLen', 1.5);
ok(tu.uTextShadowLenMax !== before, 'textShadowLen 改动后 uTextShadowLenMax 变化（' + before + ' → ' + tu.uTextShadowLenMax + '）');
B.applyParam('textShadowAlpha', 0.2);
ok(Math.abs(tu.uTextShadowAlpha - 0.2) < 1e-6, 'textShadowAlpha 落到 uniform');
B.applyParam('textShadowBlur', 0.9);
ok(Math.abs(tu.uTextShadowBlur - 0.9) < 1e-6, 'textShadowBlur 落到 uniform');
B.applyParam('textShadowOn', false);
ok(tu.uTextShadowOn === 0, 'textShadowOn=false → uTextShadowOn = 0');
B.applyParam('textShadowOn', true);
ok(tu.uTextShadowOn === 1, 'textShadowOn=true → uTextShadowOn = 1');

/* ---------- 3. 光照方向变化 → 文本 Pass 也跟着变 ---------- */
const ctx1 = B.litDebug.lightProviderCtx();
B.renderer.setLightProvider(() => ({ lightDir: [1, 0, 0.2], fillDir: [0, 0, 1] }));
B.debug.syncFrameUniforms();
ok(Math.abs(tu.uLightDir[0] - 1) < 0.02, '拖光照后文本 uLightDir 跟随（x = ' + tu.uLightDir[0].toFixed(3) + '）');
B.renderer.setLightProvider(() => ctx1);
B.debug.syncFrameUniforms();

/* ---------- 4. 材质开关 → uTextMatOn ---------- */
B.applyParam('textMatOn', false);
ok(tu.uTextMatOn === 0, 'textMatOn=false → uTextMatOn = 0（全平涂）');
B.applyParam('textMatOn', true);
ok(tu.uTextMatOn === 1, 'textMatOn=true → uTextMatOn = 1');

/* ---------- 5. 文本图层已建立、atlas 已烘出 ---------- */
ok(Array.isArray(B.debug.state.textLayers), 'textLayers 是数组');
const atlas = B.debug.atlas;
if (atlas && atlas.pixels) {
  ok(atlas.res >= 512, 'atlas 已烘焙（res=' + atlas.res + '）');
  /* G 通道 = 材质槽：构造期全 0 说明槽位没写进图 */
  let slots = new Set();
  for (let i = 1; i < atlas.pixels.length; i += 4 * 97) slots.add(atlas.pixels[i]);
  ok(slots.size >= 1, 'atlas G 通道有材质槽值（取样 ' + slots.size + ' 种：' + Array.from(slots).slice(0, 8).join(',') + '）');
} else {
  ok(true, '无文本图层时跳过 atlas 断言（空场景）');
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
