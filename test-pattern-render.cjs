/*!
 * test-pattern-render.cjs — 图案渲染链路行为探针（假 PIXI，无需 WebGL）
 *
 * 守护「图案完全不显示」的根因回归：
 *   ① setPatternItem 后每个槽的 uBaseSdfTex/uBaseInnerTex 必须是有效纹理，
 *      且 uSdfTex 为真实图案纹理（不能停在 WHITE / undefined）；
 *   ② 图案层整体变换 compositeTransform 与「整体层」同语义（偏移随父 scale、旋转相加、缩放相乘）；
 *   ③ patternEditTarget='group' 时拖拽/缩放写 patternGroupTransform，'item' 时写单项 transform。
 * 运行：node test-pattern-render.cjs（退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.error('  ✗', msg); } };

/* ---------------- 假 PIXI / 假 DOM ---------------- */
function makeFakePixi() {
  const WHITE = { __white: true, destroy() {} };
  let texSeq = 0;
  class Texture {
    constructor(tag) { this.__id = ++texSeq; this.__tag = tag || 'tex'; this.destroyed = false; }
    destroy() { this.destroyed = true; }
    static fromBuffer(buf, w, h, opts) {
      const t = new Texture('buf');
      t.buffer = buf; t.width = w; t.height = h; t.opts = opts;
      return t;
    }
  }
  Texture.WHITE = WHITE;

  function makeFilter() {
    const uniforms = {};
    const f = { uniforms, __filter: true };
    return f;
  }
  class Container {
    constructor() { this.children = []; this.visible = true; }
    addChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
    getChildIndex(c) { return this.children.indexOf(c); }
    setChildIndex(c, i) { const k = this.children.indexOf(c); if (k < 0) return; this.children.splice(k, 1); this.children.splice(i, 0, c); }
    destroy() {}
  }
  class Sprite extends Container {
    constructor(tex) {
      super();
      this.texture = tex; this.width = 1; this.height = 1; this.filters = []; this.alpha = 1;
      this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } };
      this.scale = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } };
    }
  }
  class Application {
    constructor() {
      this.stage = new Container();
      this.ticker = { add() {}, remove() {}, addOnce() {}, stop() {} };
      this.renderer = { resize() {}, render() {}, gl: null, plugins: {}, view: { width: 512, height: 512 } };
      this.view = {
        width: 512, height: 512, style: {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 512, right: 512, bottom: 512 }),
        addEventListener() {}, removeEventListener() {},
      };
    }
    destroy() {}
  }
  return {
    PIXI: {
      Application, Container, Sprite, Texture, Rectangle: class { }, Filter: makeFilter,
      SCALE_MODES: { LINEAR: 1, NEAREST: 0 },
      MIPMAP_MODES: { ON: 1, OFF: 0 },
      ALPHA_MODES: { NPM: 1, PMA: 0 },
      utils: {}, settings: {}, BlendModes: {}, Geometry: class {}, Shader: class {}, State: class {},
    },
    WHITE,
  };
}

/* ---------------- 载入 shader.js + renderer.js ---------------- */
function loadRenderer() {
  const { PIXI } = makeFakePixi();
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const fragEl = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/);
  const fragSrc = fragEl ? fragEl[1] : '';
  const document = {
    createElement: () => ({ style: {}, getContext: () => ({ getExtension: () => null, getParameter: () => 0 }), appendChild() {}, addEventListener() {} }),
    addEventListener() {}, body: { appendChild() {}, contains: () => true },
    getElementById: (id) => (id === 'badge-fragment-shader' ? { textContent: fragSrc } : null),
    querySelector: () => null, querySelectorAll: () => [],
  };
  const window = { PIXI, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
  const Badge = {};
  window.Badge = Badge;
  const sandbox = {
    window, document, console, Math, Date, Object, Array, JSON, String, Number, Set, Map, Error, RegExp,
    performance: { now: () => 0 }, requestAnimationFrame: () => 0, setTimeout, clearTimeout, PIXI,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = window;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/shader.js'), 'utf8'), ctx, { filename: 'js/shader.js' });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/view-model.js'), 'utf8'), ctx, { filename: 'js/view-model.js' });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/renderer.js'), 'utf8'), ctx, { filename: 'js/renderer.js' });
  return { R: window.Badge.renderer, NS: window.Badge, PIXI };
}

/* ---------------- ① 槽位纹理绑定（根因回归） ---------------- */
(() => {
  const { R, PIXI } = loadRenderer();
  if (!R || !R.init) { ok(false, 'renderer.init 未导出'); return; }
  try { R.init({ clientWidth: 512, clientHeight: 512, appendChild() {}, contains: () => true }); }
  catch (e) { ok(false, 'renderer.init 抛错：' + e.message); return; }

  const fakeSdf = { res: 8, pixels: new Uint8Array(8 * 8 * 4), albedo: new Uint8Array(8 * 8 * 4) };
  const fakeBase = { res: 8, pixels: new Uint8Array(8 * 8 * 4), badgeRadiusPx: 4 };

  R.alignPatterns(2);
  R.setBaseSdf(fakeBase);   // 正常顺序：底座先就绪
  R.setPatternItem(0, { sdf: fakeSdf });
  R.setPatternItem(1, { sdf: fakeSdf });

  const U0 = R.patternSlots[0].filter.uniforms;
  const U1 = R.patternSlots[1].filter.uniforms;
  ok(!!U0.uBaseSdfTex, 'slot0 uBaseSdfTex 已绑定（非 undefined）');
  ok(!!U0.uBaseInnerTex, 'slot0 uBaseInnerTex 已绑定（非 undefined）');
  ok(!!U1.uBaseSdfTex && !!U1.uBaseInnerTex, 'slot1 底座纹理同样已绑定');
  ok(U0.uSdfTex !== PIXI.Texture.WHITE && !!U0.uSdfTex, 'slot0 uSdfTex 为真实图案纹理');
  ok(U1.uSdfTex !== PIXI.Texture.WHITE && !!U1.uSdfTex, 'slot1 uSdfTex 为真实图案纹理');
  ok(U0.uSdfTex !== U1.uSdfTex, '两个槽各自的 SDF 纹理互不复用');
  ok(U0.uPaintTex === PIXI.Texture.WHITE, '无填色时 uPaintTex 回落白纹理（非 undefined）');

  /* 底座晚到：先 setPatternItem 再 setBaseSdf，槽位也必须拿到底座纹理 */
  const alt = loadRenderer();
  alt.R.init({ clientWidth: 512, clientHeight: 512, appendChild() {}, contains: () => true });
  alt.R.alignPatterns(1);
  alt.R.setPatternItem(0, { sdf: fakeSdf });
  alt.R.setBaseSdf(fakeBase);
  const UA = alt.R.patternSlots[0].filter.uniforms;
  ok(!!UA.uBaseSdfTex && !!UA.uBaseInnerTex, '底座晚于图案到达时仍回填底座纹理');

  /* 槽位扩容：新槽的底座纹理不依赖 setPatternItem 也被 baseUniforms 同源 */
  alt.R.alignPatterns(3);
  ok(alt.R.patternSlots.length === 3, 'alignPatterns 扩容到 3');
  ok(!!alt.R.patternSlots[2].filter.uniforms.uBaseSdfTex, '扩容后新槽底座纹理已绑定');
})();

/* ---------------- ①b 取景：容器未布局不得固化极小 baseFit（图案缩成小块的根因） ---------------- */
(() => {
  const { R } = loadRenderer();
  const sdf = { res: 1024, pixels: new Uint8Array(4), badgeRadiusPx: 512 };

  /* 容器有效：fit 立刻铺满并居中 */
  const wrap = { clientWidth: 744, clientHeight: 600, appendChild() {}, contains: () => true };
  R.init(wrap);
  R.alignPatterns(1);
  R.setPatternItem(0, { sdf });
  R.fit();
  const m = R.getViewMetrics();
  const expect = 0.86 * Math.min(744, 600);
  ok(Math.abs(m.D - expect) < 0.5, '容器有效时 fit 铺满：D=' + m.D.toFixed(1));
  ok(Math.abs(m.left - (744 - expect) / 2) < 1.5, '取景水平居中');
  ok(Math.abs(m.top - (600 - expect) / 2) < 1.5, '取景垂直居中');

  /* 启动瞬间容器未布局（8x8）：fit 必须拒绝结算，而不是把极小 baseFit 固化 */
  const R2 = loadRenderer().R;
  const tiny = { clientWidth: 8, clientHeight: 8, appendChild() {}, contains: () => true };
  R2.init(tiny);
  R2.alignPatterns(1);
  R2.setPatternItem(0, { sdf });
  R2.fit();
  const small = R2.getViewMetrics().D;
  /* 布局完成后同一次 fit 必须重算出正确尺寸 */
  tiny.clientWidth = 744; tiny.clientHeight = 600;
  R2.fit();
  const fixed = R2.getViewMetrics().D;
  ok(Math.abs(fixed - expect) < 0.5,
    '容器从小尺寸恢复到真实尺寸后 fit 重新铺满：' + fixed.toFixed(1) + '（修复前会停在 ' + small.toFixed(1) + '）');
})();

/* ---------------- ①c 图案槽必须收到相机 uniform（「缩成小块贴左上角」的真实根因） ----------------
 * 片元：badgeUv = (vTextureCoord - uViewOffset) / uViewScale。
 * 若某槽的 uViewScale/uViewOffset 停在 createUniforms() 默认 [1,1]/[0,0]，
 * 该槽就把「整屏」当成「整枚徽章」，图案只剩徽章内一小块 → 缩成小点贴左上角。 */
(() => {
  const { R } = loadRenderer();
  const wrap = { clientWidth: 744, clientHeight: 600, appendChild() {}, contains: () => true };
  R.init(wrap);
  const sdf = { res: 1024, pixels: new Uint8Array(4), badgeRadiusPx: 512 };
  R.alignPatterns(3);
  for (let i = 0; i < 3; i++) R.setPatternItem(i, { sdf });
  R.fit();
  /* 未注入 lightProvider 也要写相机：这是最容易漏的条件分支 */
  R.syncFrameUniforms(0);
  const view = R.getViewUniforms();
  R.patternSlots.forEach((s, i) => {
    const u = s.filter.uniforms;
    const okS = Math.abs(u.uViewScale[0] - view.scale[0]) < 1e-9 && Math.abs(u.uViewScale[1] - view.scale[1]) < 1e-9;
    const okO = Math.abs(u.uViewOffset[0] - view.offset[0]) < 1e-9 && Math.abs(u.uViewOffset[1] - view.offset[1]) < 1e-9;
    ok(okS && okO, 'slot' + i + ' 的相机 uniform 与取景一致（uViewScale/uViewOffset）');
  });
  ok(view.scale[0] > 0 && view.scale[0] < 1, '取景缩放已生效（徽章小于屏幕，viewScale<1）');
})();

/* ---------------- ①d sprite 尺寸必须铺满画布（「图案缩成小点」的真正根因） ----------------
 * 图案 Pass 的 vTextureCoord 由滤镜采样框架决定，而框架来自 sprite 的 width/height。
 * createPatternSlot() 原先不设尺寸 → 新建槽沿用 1x1（或 16x16），
 * 于是所有 uniform 都正确、图案却只能画出十几像素。
 * sizeSprites() 只在 init() 跑过一次，那时池里还没有槽，覆盖不到后续扩容。 */
(() => {
  const { R } = loadRenderer();
  const CW = 1100, CH = 720;
  R.init({ clientWidth: CW, clientHeight: CH, appendChild() {}, contains: () => true });
  const sdf = { res: 1024, pixels: new Uint8Array(4), badgeRadiusPx: 512 };

  R.alignPatterns(1);
  R.setPatternItem(0, { sdf });
  const s0 = R.patternSlots[0].sprite;
  ok(s0.width === CW && s0.height === CH,
    '首个图案槽 sprite 尺寸铺满画布（实际 ' + s0.width + 'x' + s0.height + '）');

  R.alignPatterns(3);
  const s2 = R.patternSlots[2].sprite;
  ok(s2.width === CW && s2.height === CH,
    '扩容出的新槽 sprite 同样铺满画布（实际 ' + s2.width + 'x' + s2.height + '）');
})();

/* ---------------- ② 组合变换语义 ---------------- */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  /* 抽出纯函数 compositeTransform 在沙箱里跑，避免依赖整个 app */
  const m = main.match(/function compositeTransform\(g, t\) \{[\s\S]*?\n  \}/);
  ok(!!m, 'main.js 定义 compositeTransform');
  if (!m) return;
  const state = { patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 } };
  const ctx = vm.createContext({ state, Object, Math });
  vm.runInContext(m[0], ctx, { filename: 'composite.js' });
  const comp = (g, t) => vm.runInContext('compositeTransform', ctx)(g, t);

  const id = comp({ x: 0, y: 0, scale: 1, rotation: 0 }, { x: 10, y: 20, scale: 2, rotation: 0 });
  ok(id.x === 10 && id.y === 20 && id.scale === 2 && id.rotation === 0, '父级为单位变换时子级原样通过');

  const gg = comp({ x: 0, y: 0, scale: 2, rotation: 0 }, { x: 10, y: 20, scale: 1, rotation: 0 });
  ok(gg.x === 20 && gg.y === 40, '父级缩放放大子级偏移（保持相对布局）');
  ok(gg.scale === 2, '父子缩放相乘');

  const rot = comp({ x: 0, y: 0, scale: 1, rotation: 30 }, { x: 0, y: 0, scale: 1, rotation: 15 });
  ok(rot.rotation === 45, '父子旋转相加');
})();

/* ---------------- ③ 编辑目标路由 ---------------- */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  ok(/patternEditTarget === 'group'\) return \[state\.patternGroupTransform\]/.test(main),
    "layerTargets：patternEditTarget='group' 时作用于 patternGroupTransform");
  ok(/return ap \? \[ap\.transform\] : \[\]/.test(main),
    "layerTargets：'item' 时作用于选中图案的 transform");
  ok(/patternEditTarget === 'item' && activePattern\(\) \? activePattern\(\)\.transform : state\.patternGroupTransform/.test(main),
    'applyParam 的位移/缩放/旋转按编辑目标写回');
  ok(/^\s*onSelectPatternGroup\(\)/m.test(main) && /^\s*onResetPatternGroup\(\)/m.test(main),
    '图案层整体：onSelectPatternGroup / onResetPatternGroup handler 存在');
  ok(/onSelectPatternGroup/.test(fs.readFileSync(path.join(ROOT, 'js/layer-stack.js'), 'utf8')),
    'layer-stack 点「图案层」卡时切到整体编辑');
})();

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
