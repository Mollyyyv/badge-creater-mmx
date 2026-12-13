/*!
 * test-pattern-framing.cjs — 图案取景端到端模拟（假 PIXI + 真实 shader/renderer/main 纯函数）
 *
 * 守护「图案缩成小点贴左上角」的完整链路：
 *   layerExtent() → fit() → computeView() → syncFrameUniforms() → 每个图案槽的 uViewScale/uViewOffset
 * 最终断言：按片元公式反推的图案覆盖范围必须接近画布 86%（而非几个像素）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };

const W = 1100, H = 728;

function makeFakePixi() {
  let seq = 0;
  class Texture {
    constructor() { this.__id = ++seq; }
    destroy() {}
    static fromBuffer(b, w, h, o) { const t = new Texture(); t.width = w; t.height = h; t.opts = o; return t; }
  }
  Texture.WHITE = new Texture();
  class Container {
    constructor() { this.children = []; this.visible = true; }
    addChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
    getChildIndex(c) { return this.children.indexOf(c); }
    setChildIndex(c, i) { const k = this.children.indexOf(c); if (k < 0) return; this.children.splice(k, 1); this.children.splice(i, 0, c); }
    destroy() {}
  }
  class Sprite extends Container {
    constructor(t) { super(); this.texture = t; this.width = 1; this.height = 1; this.filters = []; this.alpha = 1;
      this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; }
  }
  let tickFn = null;
  return {
    get tickFn() { return tickFn; },
    Application: class {
      constructor() {
        this.stage = new Container();
        this.ticker = { add(f) { tickFn = f; }, remove() {}, addOnce() {}, stop() {} };
        this.renderer = { resize() {}, render() {}, gl: null, plugins: {}, view: { width: W, height: H } };
        this.view = { width: W, height: H, style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }),
          addEventListener() {}, removeEventListener() {} };
      }
      destroy() {}
    },
    Container, Sprite, Texture, Filter: function (a, b, u) { this.uniforms = u || {}; },
    Rectangle: class {}, SCALE_MODES: { LINEAR: 1, NEAREST: 0 }, MIPMAP_MODES: { ON: 1, OFF: 0 },
    ALPHA_MODES: { NPM: 1 }, utils: {}, settings: {},
  };
}

const PIXI = makeFakePixi();
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const frag = (html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/) || [])[1] || '';
const document = {
  createElement: () => ({ style: {}, getContext: () => ({ getExtension: () => null, getParameter: () => 0 }), appendChild() {}, addEventListener() {} }),
  addEventListener() {}, body: { appendChild() {} },
  getElementById: id => (id === 'badge-fragment-shader' ? { textContent: frag } : null),
  querySelector: () => null, querySelectorAll: () => [],
};
const window = { PIXI, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
window.Badge = {};
const sandbox = { window, document, console, Math, Date, Object, Array, JSON, String, Number, Set, Map, Error, RegExp,
  performance: { now: () => 1000 }, requestAnimationFrame: () => 0, setTimeout, clearTimeout, PIXI };
sandbox.globalThis = sandbox; sandbox.self = window;
const ctx = vm.createContext(sandbox);
for (const f of ['materials', 'lighting', 'region-fill', 'shader', 'view-model', 'renderer']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8'), ctx, { filename: f + '.js' });
}
const NS = window.Badge;
const R = NS.renderer;

/* main.js 的取景纯函数 */
const mainSrc = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
function grab(name) {
  const re = new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}');
  const m = mainSrc.match(re);
  if (!m) throw new Error('抽取失败: ' + name);
  return m[0];
}
const mstate = {
  patternItems: [], patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
  base: { enabled: false }, baseSdf: null, baseTransform: { x: 0, y: 0, scale: 1.2, rotation: 0 },
  textFitExtent: true, textLayers: [],
};
const ctx2 = vm.createContext({ state: mstate, NS, Math, Object, console });
/* EXTENT_ALL 是 main 里的 const 常量，先注入，再注入依赖它的函数；
 * clampExtentSpan 依赖 EXTENT_MAX_SPAN_UV（2026-12-13 补齐：取景上限 1.2） */
vm.runInContext('var EXTENT_ALL = { patterns: true, base: true, text: true };', ctx2);
vm.runInContext('var EXTENT_MAX_SPAN_UV = 1.2;', ctx2);
/* patternShown 依赖 state.patternItems[i].sdf —— 取景只算「可见 + 已生成 SDF」的项 */
vm.runInContext('function patternShown(i) { const p = state.patternItems[i]; return !!(p && p.visible !== false && p.sdf); }', ctx2);
for (const n of ['clampExtentSpan', 'compositeTransform', 'patternWorldTransform', 'patternStackExtent', 'textExtentRect', 'layerExtentFrom', 'layerExtent']) {
  vm.runInContext(grab(n), ctx2, { filename: n });
}

/* ---- 完整启动链路 ---- */
const wrap = { clientWidth: W, clientHeight: H, appendChild() {} };
R.init(wrap);
R.extentProvider = () => vm.runInContext('layerExtent()', ctx2);

mstate.patternItems = [{ id: 'a', visible: true, transform: { x: 0, y: 0, scale: 1, rotation: 0 } }];
const sdf = { res: 1024, pixels: new Uint8Array(4), albedo: new Uint8Array(4), maskRange: 100,
  outerRange: 100, badgeRadiusPx: 400, centerUv: [0.5, 0.5], fit: { scale: 1, offset: [0, 0] } };

R.alignPatterns(1);
R.setBaseSdf(null);
R.setPatternItem(0, { sdf });

const ext = vm.runInContext('layerExtent()', ctx2);
ok(Array.isArray(ext) && ext[2] > ext[0] && ext[3] > ext[1], 'layerExtent() 返回有效包围盒');
ok(Math.abs(ext[2] - ext[0] - 1) < 1e-9 && Math.abs(ext[3] - ext[1] - 1) < 1e-9, '默认变换下包围盒为整枚徽章 [0,0,1,1]');

R.fit();
R.syncFrameUniforms(0.5);

const v = R.getViewUniforms();
const u = R.patternSlots[0].filter.uniforms;

ok(Math.abs(u.uViewScale[0] - v.scale[0]) < 1e-9 && Math.abs(u.uViewScale[1] - v.scale[1]) < 1e-9,
  '图案槽 uViewScale 与相机一致');
ok(Math.abs(u.uViewOffset[0] - v.offset[0]) < 1e-9 && Math.abs(u.uViewOffset[1] - v.offset[1]) < 1e-9,
  '图案槽 uViewOffset 与相机一致');
ok(u.uPatternUvScale === 1 && u.uPatternUvOff[0] === 0 && u.uPatternUvOff[1] === 0,
  '默认图案变换为单位变换');

/* 片元公式反推：puv∈[0,1] 的屏幕范围 */
const vs = u.uViewScale, vo = u.uViewOffset;
const covW = vs[0] * W, covH = vs[1] * H;
const cx = (vo[0] + vs[0] / 2) * W, cy = (vo[1] + vs[1] / 2) * H;

ok(Math.abs(covH - 0.86 * H) < 1, '图案覆盖高度 = 画布 86%（实际 ' + covH.toFixed(1) + 'px）');
ok(Math.min(covW, covH) > 0.5 * Math.min(W, H), '图案覆盖不小于画布一半（修复前只有约 19px）');
ok(Math.abs(cx - W / 2) < 1.5 && Math.abs(cy - H / 2) < 1.5,
  '图案中心与画布中心重合（实际 ' + cx.toFixed(1) + ',' + cy.toFixed(1) + '）');

/* tick 后必须稳定不变 */
PIXI.tickFn && PIXI.tickFn();
const u2 = R.patternSlots[0].filter.uniforms;
ok(Math.abs(u2.uViewScale[0] - v.scale[0]) < 1e-9, 'tick 后相机 uniform 不被覆盖回默认值');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
