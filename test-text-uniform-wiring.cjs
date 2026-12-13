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
/* 文本 filter 的颜色图字段：v2 由 uAlbedoTex 改为 uTextColorTex */
const setText = rendSrc.slice(rendSrc.indexOf('function setTextTexture'), rendSrc.indexOf('function setTextTexture') + 3000);
ok(/textFilter\.uniforms\.uTextColorTex/.test(setText), 'setTextTexture 把颜色子图接到 textFilter.uTextColorTex');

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
  /* 片元原文来自真实 index.html：shader.js 的 readFragmentSrc / readTextFragmentSrc
   * 会按 id 去找这两个 <script>。v2 文本 Pass 用独立片元（#text-fragment-shader），
   * 假 document 两个都返回；少了文本那个，textFilter 建不出来，下面的纹理断言会
   * 全部对着永远为 null 的基线 uniforms 空转。 */
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const fragTags = html.match(/<script type="x-shader\/x-fragment"[^>]*>/g) || [];
  const srcById = {};
  fragTags.forEach(open => {
    const idm = open.match(/id="([^"]+)"/);
    if (!idm) return;
    const start = html.indexOf(open) + open.length;
    srcById[idm[1]] = html.slice(start, html.indexOf('</script>', start));
  });
  const fragText = srcById['badge-fragment-shader'] || '';
  const textFragText = srcById['text-fragment-shader'] || '';
  if (!textFragText) throw new Error('index.html 缺少 #text-fragment-shader');
  const getById = id => (srcById[id] ? { textContent: srcById[id], id } : null);
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    document: {
      querySelector(sel) {
        if (typeof sel === 'string') {
          const m = sel.match(/#([\w-]+)/);
          if (m) return getById(m[1]);
        }
        return null;
      },
      createElement() {
        return { style: {}, getContext() { return { getExtension: () => null }; }, addEventListener() {}, removeEventListener() {} };
      },
      getElementById(id) { return getById(id); },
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
  ['js/shader.js', 'js/view-model.js', 'js/renderer.js', 'js/text-shadow.js', 'js/text-materials.js'].forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
  });
  void fragText;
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
/* 2026-12-03 v2：文本 Pass 不再接 uRegionLut（材质 LUT 只属于图案层），
 * 改为接 uColorLut（特征色表）。图案 Pass 仍必须拿到 LUT。 */
['uRegionLut'].forEach(k => {
  [['图案', Badge.renderer.patternSlots[0].filter.uniforms]].forEach(([label, u]) => {
    const t = u[k];
    ok(!!t && t !== PIXIWhite(u), 'setRegionTextures 后 ' + label + ' Pass 的 ' + k + ' 不再是 WHITE 占位');
    ok(!!t && t.pixels === lutPixels, label + ' Pass 的 ' + k + ' 指向刚上传的 LUT 纹理');
  });
});
function PIXIWhite(u) { return u.uRegionLut && u.uRegionLut.__id === 'WHITE' ? u.uRegionLut : null; }

/* ---------- v2：文本 Pass 的四张纹理必须真正接上（不得是 WHITE 占位） ---------- */
/* 这是 v1「文本变白」故障的同型防线：任一纹理没接上，对应功能就会静默失效。 */
if (Badge.renderer.setTextColorLut) {
  Badge.renderer.setTextColorLut(Badge.textMaterials.colorLutPixels());
}
if (Badge.renderer.setTextMatIdTexture) {
  Badge.renderer.setTextMatIdTexture({ pixels: new Uint8Array(8 * 8 * 4), res: 8 });
}
const geo = { pixels: new Uint8Array(8 * 8 * 4), res: 8 };
const col = { pixels: new Uint8Array(8 * 8 * 4), w: 8, h: 8 };
Badge.renderer.setTextTexture(Object.assign({}, geo, { color: col }));

ok(/textFilter\.uniforms\.uTextColorTex\s*=/.test(rendSrc), 'setTextTexture 把颜色子图接到 textFilter.uTextColorTex');
ok(/uTextMatIdTex/.test(rendSrc), 'renderer 绑定 uTextMatIdTex（每像素材质索引）');
ok(/uColorLut/.test(rendSrc), 'renderer 绑定 uColorLut（特征色表）');
['uTextTex', 'uTextColorTex', 'uTextMatIdTex', 'uColorLut'].forEach(k => {
  const t = tu[k];
  ok(!!t && t.__id !== 'WHITE', '文本 Pass 的 ' + k + ' 已接真实纹理（不是 WHITE 占位）');
});

/* ---------- 光照方向：文本用 uLightDir2（阴影方向），且跟随 provider ---------- */
Badge.renderer.setLightProvider && Badge.renderer.setLightProvider(() => ({ lightDir: [0, 0.4, 0.9], fillDir: [0, -0.4, 0.5] }));
Badge.renderer.syncFrameUniforms && Badge.renderer.syncFrameUniforms(1);
const L2 = tu.uLightDir2;
ok(Array.isArray(L2) && Math.abs(L2[0] - 0) < 1e-6 && Math.abs(L2[1] - 0.4) < 1e-6,
  '文本 uLightDir2 跟随注入的光向（[0, 0.4]）');

/* ---------- 导出侧同样必须下发 LUT 到文本 Pass ---------- */
const expSrc = fs.readFileSync(path.join(ROOT, 'js/exporter.js'), 'utf8');
ok(/exportTextFilter\.uniforms\.uRegionLut\s*=\s*exportRegionLutTexture/.test(expSrc),
  '导出侧 exportTextFilter 也拿到 uRegionLut');

/* ---------- 单框预览 Pass 的颜色图 ---------- */
/* v2：预览 Pass 也换成了文本独立片元（#text-fragment-shader），颜色图字段随之是
 * uTextColorTex；旧字段 uAlbedoTex 属于图案层片元，预览不再采样它。 */
ok(/previewFilter\.uniforms\.uTextColorTex\s*=\s*textColorTexture/.test(rendSrc),
  '单框预览 Pass 也接颜色子图（拖拽中不丢色）');
ok(!/previewFilter\.uniforms\.uAlbedoTex\s*=/.test(rendSrc),
  '单框预览 Pass 不再写图案层的 uAlbedoTex（v2 已解耦）');

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
