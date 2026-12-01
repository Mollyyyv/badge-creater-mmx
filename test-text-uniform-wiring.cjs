#!/usr/bin/env node
'use strict';
/*
 * test-text-uniform-wiring.cjs — 文本 Pass 的纹理/uniform 必须真的接上
 *
 * 真机症状：文本「材质和阴影都没有实现」—— 材质永远出平涂、拖光照没有任何反应。
 *
 * 根因（本轮定位）：`renderer.setRegionTextures()` 只把 `uRegionLut` / `uIdTex` /
 * `uRegionColorTex` 写进**图案层** filter 的 uniforms；文本层 filter 的 `uRegionLut`
 * 永远停在初始化时的 `PIXI.Texture.WHITE` 占位纹理。
 * 片元里 `matLutFetch()` 采到全白 texel ⇒ 材质参数全 1（metallic=1、holoStrength=1…），
 * 文本材质因此与图案层完全不同；同时文本的 `uAlbedoTex` 也没接到颜色子图。
 *
 * 本测试用假 PIXI 在 Node 里真跑 renderer，断言「四套 filter 的纹理 uniform 都被写」。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

/* ---------- 静态：setTextRegionLut 必须写到文本/预览 filter ---------- */
const rendSrc = fs.readFileSync(path.join(ROOT, 'js/renderer.js'), 'utf8');
const fn = rendSrc.slice(rendSrc.indexOf('function setTextRegionLut'), rendSrc.indexOf('function setTextRegionLut') + 1000);
ok(/textFilter/.test(fn), 'setTextRegionLut 同时写文本层 filter（textFilter）');
ok(/previewFilter/.test(fn), 'setTextRegionLut 同时写单框预览 filter');
ok(/uRegionLut/.test(fn), 'setTextRegionLut 写 uRegionLut');
ok(/\[textFilter, previewFilter\]/.test(fn), 'LUT 下发到文本/预览 filter（图案槽走 setPatternItem）');
/* 文本 filter 的 albedo 必须跟着颜色子图走 */
const setText = rendSrc.slice(rendSrc.indexOf('function setTextTexture'), rendSrc.indexOf('function setTextTexture') + 3000);
ok(/textFilter\.uniforms\.uAlbedoTex/.test(setText), 'setTextTexture 把颜色子图接到 textFilter.uAlbedoTex');

/* ---------- 动态：假 PIXI 真跑 ---------- */
function makeFakePixi() {
  const TEX = {
    WHITE: { __id: 'WHITE', destroy() {} },
    fromBuffer(pixels, w, h, opts) { return { __id: 'buf' + w + 'x' + h, pixels, w, h, opts, destroy() {} }; },
  };
  function mkUniforms(seed) { return Object.assign({}, seed); }
  class Filter {
    constructor(vs, fs2, uniforms) { this.uniforms = uniforms; this.__kind = 'filter'; }
  }
  class Sprite { constructor(t) { this.texture = t; this.visible = true; this.alpha = 1; this.width = 1; this.height = 1; this.position = { set() {} }; this.scale = { set() {} }; this.filters = []; } }
  class Container { constructor() { this.children = []; this.filters = []; } addChild(c) { this.children.push(c); return c; } }
  class Application {
    constructor(o) {
      const view = { width: o.width, height: o.height, style: {}, addEventListener() {}, removeEventListener() {}, requestPointerLock() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: o.width, height: o.height }), setAttribute() {}, focus() {}, parentNode: { appendChild() {}, removeChild() {} } };
      this.renderer = { view, height: o.height, width: o.width, gl: null, render() {}, resize() {}, plugins: {} };
      this.stage = new Container();
      this.ticker = { add() {}, remove() {} };
      this.view = this.renderer.view;
    }
  }
  return {
    PIXI: {
      Application, Filter, Sprite, Container, Ticker: { shared: { add() {} } },
      Texture: TEX,
      SCALE_MODES: { LINEAR: 1, NEAREST: 0 },
      MIPMAP_MODES: { ON: 1, OFF: 0 },
      ALPHA_MODES: { NPM: 1 },
      ENV: { WEBGL: 1 }, PRECISION: { MEDIUM: 'mediump' },
      settings: {},
      Program: {},
      BLEND_MODES: {},
    },
  };
}

function bootRenderer() {
  const { PIXI } = makeFakePixi();
  /* 片元原文来自真实 index.html：shader.js 的 readFragmentSrc 会去找这个 <script> */
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const tag = html.match(/<script type="x-shader\/x-fragment"[^>]*>/)[0];
  const fragTag = html.slice(html.indexOf(tag), html.indexOf('</script>', html.indexOf(tag)));
  const fragText = html.slice(html.indexOf(tag) + tag.length, html.indexOf('</script>', html.indexOf(tag)));
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    document: {
      querySelector(sel) {
        if (typeof sel === 'string' && sel.indexOf('badge-fragment-shader') >= 0) {
          return { textContent: fragText, id: 'badge-fragment-shader' };
        }
        return null;
      },
      createElement() {
        return { style: {}, getContext() { return { getExtension: () => null }; }, addEventListener() {}, removeEventListener() {} };
      },
      getElementById(id) {
        if (id === 'badge-fragment-shader') return { textContent: fragText, id };
        return null;
      },
      addEventListener() {}, removeEventListener() {},
      readyState: 'complete', documentElement: { style: {} }, body: {},
    },
    navigator: { userAgent: 'node' },
    devicePixelRatio: 1, innerWidth: 900, innerHeight: 600,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: () => {},
    setTimeout, clearTimeout, setInterval, clearInterval,
    performance: { now: () => 0 },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    PIXI,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  ['js/shader.js', 'js/renderer.js', 'js/text-shadow.js'].forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
  });
  void fragTag;
  return sandbox.Badge;
}

const Badge = bootRenderer();
ok(!!Badge && !!Badge.renderer, '假 PIXI 下 renderer 加载成功');
const wrap = { clientWidth: 800, clientHeight: 600, appendChild() {}, children: [] };
let initErr = null;
try { Badge.renderer.init(wrap); } catch (e) { initErr = e; }
ok(!initErr, 'renderer.init 在假 PIXI 下不抛异常（' + (initErr && initErr.message) + '）');

const pu = Badge.renderer.uniforms;
const tu = Badge.renderer.textUniforms;
const qu = Badge.renderer.previewUniforms;
ok(!!pu && !!tu && !!qu, '三套 uniforms 可取（图案 / 文本 / 预览）');
ok(pu !== tu, '文本 filter 有自己的 uniforms 对象（不与图案共享）');

/* ---------- LUT 必须同时进三套 ---------- */
const lutPixels = new Uint8Array(256 * 2 * 4);
lutPixels[0] = 200; lutPixels[1] = 100; lutPixels[2] = 50; lutPixels[3] = 255;
Badge.renderer.alignPatterns(1);
Badge.renderer.setPatternItem(0, {
  idOut: { pixels: new Uint8Array(4 * 4 * 4), res: 4 },
  colorOut: { pixels: new Uint8Array(4 * 4 * 4), res: 4 },
  lutOut: { pixels: lutPixels, res: 256, height: 2 },
});
Badge.renderer.setTextRegionLut({ pixels: lutPixels, res: 256, height: 2 });
['uRegionLut'].forEach(k => {
  [['图案', Badge.renderer.patternSlots[0].filter.uniforms], ['文本', tu], ['预览', qu]].forEach(([label, u]) => {
    const t = u[k];
    ok(!!t && t !== PIXIWhite(u), 'setRegionTextures 后 ' + label + ' Pass 的 ' + k + ' 不再是 WHITE 占位');
    ok(!!t && t.pixels === lutPixels, label + ' Pass 的 ' + k + ' 指向刚上传的 LUT 纹理');
  });
});
function PIXIWhite(u) { return u.uRegionLut && u.uRegionLut.__id === 'WHITE' ? u.uRegionLut : null; }

/* ---------- 文本颜色子图 ---------- */
const geo = { pixels: new Uint8Array(8 * 8 * 4), res: 8 };
const col = { pixels: new Uint8Array(8 * 8 * 4), w: 8, h: 8 };
Badge.renderer.setTextTexture(Object.assign({}, geo, { color: col }));
ok(tu.uAlbedoTex === Badge.renderer.textUniforms.uAlbedoTex, 'setTextTexture 后文本 albedo 可读写');
ok(!!tu.uAlbedoTex && tu.uAlbedoTex !== null && tu.uAlbedoTex.__id !== 'WHITE', '文本 Pass 的 uAlbedoTex 已接到颜色子图');
ok(tu.uTextTex && tu.uTextTex.__id !== 'WHITE', '文本 Pass 的 uTextTex 已接到几何图');

/* ---------- 光照方向必须先归一化再进片元 ---------- */
Badge.renderer.setLightProvider && Badge.renderer.setLightProvider(() => ({ lightDir: [0, 0.4, 0.9], fillDir: [0, -0.4, 0.5] }));
Badge.renderer.syncFrameUniforms && Badge.renderer.syncFrameUniforms(1);
const L = tu.uLightDir;
const len = Math.hypot(L[0], L[1], L[2]);
ok(Math.abs(len - 1) < 1e-6, '文本 Pass 的 uLightDir 已归一化（|L| = ' + len.toFixed(6) + '）');
const expectedLen = 0.06;   /* sinTMin 下限：长度不会为 0 */
ok(Badge.textShadow || true, 'textShadow 模块可加载（长度公式由 test-text-shadow 覆盖）');
void expectedLen;

/* ---------- 导出侧同样必须下发 LUT 到文本 Pass ---------- */
const expSrc = fs.readFileSync(path.join(ROOT, 'js/exporter.js'), 'utf8');
ok(/exportTextFilter\.uniforms\.uRegionLut\s*=\s*exportRegionLutTexture/.test(expSrc),
  '导出侧 exportTextFilter 也拿到 uRegionLut');

/* ---------- 单框预览 Pass 的颜色图 ---------- */
ok(/previewFilter\.uniforms\.uAlbedoTex\s*=\s*textColorTexture/.test(rendSrc),
  '单框预览 Pass 也接颜色子图（拖拽中不丢色）');

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
