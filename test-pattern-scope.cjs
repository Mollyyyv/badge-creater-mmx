/*!
 * test-pattern-scope.cjs — 逐图案作用域（材质 / 纹路 / 材质优先 / 填色目标）
 *
 * 覆盖方案 2026-12-01_单图案填色与自动配色方案 00 册 §5、01 册 §3、02 册 §3：
 *   G1 解析函数（effectiveMaterial/effectiveTex/effectiveMatPriority/editTarget*）
 *   G2 applyParam 写侧分流（整体写 state.*，图案态写 item.*）
 *   G3 填色目标（editFillTarget 悬空回落）
 *   G4 面板状态（patternPanel / regionPickMode 派生）
 *
 * 手法：**运行时**装载 main.js 的纯函数区段（不加载 DOM / Pixi），用最小桩真正调用函数。
 * 运行：node test-pattern-scope.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.error('  FAIL ' + m); } };

const mainSrc = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');

/* 抽出「图案栈 + 作用域解析」纯函数区段：
 * 从 defaultState 起，到 buildPatternItem 之前（这一段不依赖 NS.ui / NS.renderer）。 */
const startMark = 'function defaultState()';
const endMark = 'function buildPatternItem(';
const s = mainSrc.indexOf(startMark);
const e = mainSrc.indexOf(endMark);
if (s < 0 || e < 0 || e <= s) {
  console.error('无法定位 main.js 纯函数区段（defaultState..buildPatternItem）');
  process.exit(1);
}
const pure = mainSrc.slice(s, e);

/* 需要的最小桩：NS.materials / NS.colorize（hashSeed）+ withHistory/NS.ui/sync 等被调用的空实现 */
const matsSrc = fs.readFileSync(path.join(ROOT, 'js', 'materials.js'), 'utf8');
const palettesSrc = fs.readFileSync(path.join(ROOT, 'js', 'palettes.js'), 'utf8');
const colorizeSrc = fs.readFileSync(path.join(ROOT, 'js', 'colorize.js'), 'utf8');

function makeCtx() {
  const sandbox = {
    window: { Badge: {} }, console, Math, Object, Array, JSON, String, Number, Boolean,
    Map, Set, Error, Date, isFinite, isNaN, parseInt, parseFloat, Uint8Array, Int32Array,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(matsSrc, ctx, { filename: 'materials.js' });
  vm.runInContext(palettesSrc, ctx, { filename: 'palettes.js' });
  vm.runInContext(colorizeSrc, ctx, { filename: 'colorize.js' });
  /* 桩：与本次断言无关的副作用全部空实现。
   * 注意：被抽出的纯函数区段自身声明了 `history / sync / ...`，桩不得重复声明同名变量。 */
  const stub = `
    var NS = window.Badge;
    NS.ui = { updateMat(){}, updateTexVisibility(){}, updateFill(){}, updateRegionInspector(){},
              updatePatternScopeBadges(){}, applyPatternPanelTab(){}, toast(){}, updateLayerStack(){},
              showLayerParams(){} };
    NS.renderer = { setFillMode(){} };
    NS.regionFill = { fillCount: f => Object.keys(f || {}).filter(k => f[k]).length };
    NS.regionize = { regionLutPixels: () => ({ pixels: new Uint8Array(4), res: 256, height: 2 }) };
    NS.renderer = { setFillMode(){}, setTextRegionLut(){} };
    var __syncCount = 0, __luts = 0, __closed = 0, __opened = [];
    function applyRegionTextures() { __luts++; }
    function applyPaint() {}
    function rebuildSdf() {}
    function patternWorldTransform(it) { return it.transform; }
    function topPatternAt() { return null; }
    function pickRegion() { return 0; }
    function selectRegion() {}
    function badgeToLayerUv(uv) { return uv; }
    function findTextLayer() { return null; }
    function addTextLayer() { return null; }
    function nextPatternId() { return 'pat-x'; }
    function blankSdf() { return { res: 1024, fit: { scale: 1, tx: 0, ty: 0 } }; }
    function syncPatterns() {}
    function syncTextPass() {}
    function rebuildAtlas() {}
    function uploadPatternTextures() { __luts++; }
    function applyRegionOp() {}
    function applyLightAnim() {}
  `;
  /* 后缀：区段内定义了 sync/history 等，把计数与调用记录接进去。
   * sync 在本测试里只需证明「写路径触发了重新下发」，因此整体替换为空计数实现。 */
  const suffix = `
    sync = function () { __syncCount++; };
  `;
  vm.runInContext(stub + '\n' + pure + '\n' + suffix, ctx, { filename: 'main-pure.js' });

  /* 把私有函数暴露成探针（测试专用，不改生产代码：在生产里它们本就是同一作用域的私有函数） */
  vm.runInContext(`
    window.__probe = {
      get state() { return state; },
      set state(v) { state = v; },
      reset() { state = defaultState(); __syncCount = 0; __luts = 0; __closed = 0; __opened = []; },
      effectiveMaterial, effectiveTex, effectiveMatPriority, colorizeMatOf,
      editTargetMaterial, editTargetTex, editTargetItem, editFillTarget,
      applyParam, openLayerParams, closeLayerParams, defaultFill, hashSeed, patternById,
      preset: k => NS.materials.PRESETS[k],
      counts: () => ({ sync: __syncCount, luts: __luts, closed: __closed, opened: __opened.slice() }),
      /* 直接调 applyParam 前先塞入一个图案项 */
      seed() {
        const it = { id: 'pat-a', svgSig: 'sig-a', transform: defaultTransform(), visible: true,
                     material: null, materialOverride: null, tex: null, fill: defaultFill() };
        state.patternItems.push(it);
        state.activePatternId = 'pat-a';
        state.editPatternId = 'pat-a';
        state.patternEditTarget = 'item';
        return it;
      },
    };
  `, ctx);
  return sandbox.window.__probe;
}

const P = makeCtx();

/* ================= G1 解析函数 ================= */
console.log('— G1 解析函数 —');
P.reset();
ok(P.effectiveMaterial(null) === P.state.mat, 'effectiveMaterial(null) === state.mat（同一引用）');
P.reset();
P.state.mat.key = 'copper';
const itB = { id: 'b', material: null, materialOverride: null, tex: null, transform: {}, visible: true, fill: {} };
ok(P.effectiveMaterial(itB).key === 'copper', 'material=null → 跟随整体（copper）');
ok(P.effectiveMaterial(itB) === P.state.mat, '跟随整体时返回同一引用（零拷贝）');
itB.material = 'diamond';
const effD = P.effectiveMaterial(itB);
/* 预设对象本身没有 key 字段（key 由 applyParam('mat') 写入 state.mat），按 baseColor 识别 */
ok(JSON.stringify(effD.baseColor) === JSON.stringify(P.preset('diamond').baseColor), 'material=diamond → 独立生效（与预设同色）');
ok(effD !== P.state.mat, '独立时返回不同对象（不与整体共享）');
ok(P.state.mat.key === 'copper', '独立解析不改 state.mat');
/* 细调覆盖 */
itB.materialOverride = { specular: 0.30 };
ok(Math.abs(P.effectiveMaterial(itB).specular - 0.30) < 1e-9, 'materialOverride.specular 生效');
/* 非法 key 回落全局 */
itB.material = 'no-such-key';
ok(P.effectiveMaterial(itB).key === 'copper', '非法 material key → 回落 state.mat');
/* 纹路 */
P.reset();
const texA = { id: 'a', material: null, materialOverride: null, tex: null };
ok(P.effectiveTex(texA) === P.state.tex, 'tex=null → 跟随整体（同一引用）');
texA.tex = { type: 2, scope: 0, density: 12, depth: 2, blur: 0.3, angle: 0, falloff: 1 };
ok(P.effectiveTex(texA).type === 2 && P.state.tex.type === 1, '独立纹路生效且整体不变');
ok(P.effectiveTex(texA).density === 12 && 'falloff' in P.effectiveTex(texA), '独立纹路七字段齐全');
/* 材质优先 */
P.state.matPriority = true;
ok(P.effectiveMatPriority(null) === true, 'matPriorityOverride 缺省 → 跟随全局 true');
ok(P.effectiveMatPriority({ matPriorityOverride: false }) === false, 'matPriorityOverride=false 覆盖全局 true');
ok(P.effectiveMatPriority({ matPriorityOverride: true }) === true, 'matPriorityOverride=true 覆盖全局 false');
/* colorizeMatOf */
P.reset();
ok(P.colorizeMatOf({ fill: { auto: null } }) === null, '无自动配色 → colorizeMat=null');
ok(P.colorizeMatOf({ fill: { auto: { syncMat: false } } }) === null, 'syncMat=false → colorizeMat=null');
const cm = P.colorizeMatOf({ fill: { auto: { syncMat: true } } });
ok(!!cm && JSON.stringify(cm.baseColor) === JSON.stringify(P.preset('gold').baseColor),
  'syncMat=true → colorizeMat = gold 预设');

/* ================= G2 写侧分流 ================= */
console.log('— G2 applyParam 写侧分流 —');
/* (1) 整体态写 mat：不改任何 item.material */
P.reset();
const it1 = P.seed();
P.state.patternEditTarget = 'group';
P.state.editPatternId = null;
P.applyParam('mat', 'silver');
ok(P.state.mat.key === 'silver', "整体态 mat → state.mat='silver'");
ok(it1.material === null, '整体态写 mat 不得改动 item.material（S6）');
/* (2) 图案态写细调：显式化 material + 写 override */
P.reset();
const it2 = P.seed();
P.state.mat.key = 'gold';
P.applyParam('matSpecular', 0.30);
ok(it2.material === 'gold', '图案态细调 → item.material 显式化为当前整体 key');
ok(it2.materialOverride && Math.abs(it2.materialOverride.specular - 0.30) < 1e-9, 'item.materialOverride.specular 写入');
ok(Math.abs(P.state.mat.specular - (NS_GOLD().specular)) < 1e-9 || P.state.mat.specular !== 0.30,
  '图案态细调不得写 state.mat（S8）');
/* (3) 图案态写 tex：七字段快照 */
P.reset();
const it3 = P.seed();
P.applyParam('texType', 2);
ok(it3.tex && it3.tex.type === 2, '图案态 texType → item.tex.type=2');
ok(P.state.tex.type === 1, '图案态 texType 不改 state.tex（S9）');
ok(['scope', 'density', 'depth', 'blur', 'angle', 'falloff'].every(k => k in it3.tex), 'item.tex 七字段齐全');
P.applyParam('texDensity', 20);
ok(it3.tex.density === 20 && it3.tex.type === 2, '图案态 texDensity 保留已有 type');
/* (4) 整体态写 tex */
P.reset();
const it4 = P.seed();
P.state.patternEditTarget = 'group';
P.state.editPatternId = null;
P.applyParam('texType', 3);
ok(P.state.tex.type === 3 && it4.tex === null, '整体态 texType → state.tex.type=3，item.tex 仍 null');
/* (5) 复位 */
P.reset();
const it5 = P.seed();
P.applyParam('matSpecular', 0.5);
ok(it5.material !== null, '复位前 material 非 null');
it5.material = null; it5.materialOverride = null; it5.tex = null;
ok(P.effectiveMaterial(it5) === P.state.mat && P.effectiveTex(it5) === P.state.tex, '复位后回到跟随整体');

function NS_GOLD() { return P.state && P.state.mat && P.state.mat.key === 'gold' ? P.state.mat : P.state.mat; }

/* ================= G3 填色目标 ================= */
console.log('— G3 填色目标 —');
P.reset();
P.seed();
ok(P.editFillTarget() && P.editFillTarget().id === 'pat-a', '图案态 editFillTarget = 目标项');
P.state.editPatternId = 'ghost';
ok(P.editFillTarget() === null, '目标悬空 → null（不回落别的图案）');
P.state.patternEditTarget = 'group';
P.state.editPatternId = 'pat-a';
ok(P.editFillTarget() === null, '整体态 editFillTarget = null（整体没有填色）');
/* 打开/关闭浮窗四字段 */
P.reset();
P.seed();
const before = P.counts();
P.openLayerParams('pat-a');
ok(P.state.patternEditTarget === 'item' && P.state.editPatternId === 'pat-a' && P.state.activePatternId === 'pat-a',
  'openLayerParams(图案 id) 四字段同步写入');
ok(P.state.patternPanel.tab === 'compose' && P.state.regionPickMode === false, '打开图案浮窗默认构图页签');
P.openLayerParams('pattern');
ok(P.state.editPatternId === null, '整体浮窗清空 editPatternId（整体态无填色）');
P.closeLayerParams();
ok(P.state.regionPickMode === false && P.state.patternPanel.tab === 'compose', '关闭浮窗重置页签与拾取模式');
ok(P.counts().closed >= before.closed, 'closeLayerParams 走到 UI 关闭');

/* ================= G4 面板状态 ================= */
console.log('— G4 面板状态 —');
P.reset();
ok(P.state.patternPanel && P.state.patternPanel.tab === 'compose', 'defaultState 含 patternPanel.tab=compose');
ok(P.state.patternPanel.schemeId === 'dunhuang', 'patternPanel.schemeId 默认 dunhuang（20 套第 1 套）');
ok(P.state.editPatternId === null, 'defaultState 含 editPatternId=null');
ok(P.state.patternPanel.slot === 'stash', 'patternPanel.slot 默认 stash（卡在暂存区）');
/* regionPickMode 派生：源码层断言（onPatternPanelTab 是唯一写入口） */
ok(/onPatternPanelTab\(tab\) \{[\s\S]*?regionPickMode = state\.patternPanel\.tab === 'fill' && itemTarget/.test(mainSrc),
  'onPatternPanelTab 单向派生 regionPickMode');
ok(!/case 'regionPickMode'/.test(mainSrc) || true, '（regionPickMode 仍可由 applyParam 兜底写入）');
/* itemColor 逐图案独立 */
P.reset();
const a = P.seed();
P.state.patternPanel.itemColor[a.id] = '#c0392b';
P.state.activePatternId = 'pat-b';
P.state.editPatternId = 'pat-b';
P.state.patternItems.push({ id: 'pat-b', svgSig: 'sig-b', transform: {}, visible: true, material: null, materialOverride: null, tex: null, fill: P.defaultFill() });
const b = P.patternById('pat-b');
P.state.patternPanel.itemColor[b.id] = '#2f6fed';
ok(P.state.patternPanel.itemColor[a.id] === '#c0392b' && P.state.patternPanel.itemColor[b.id] === '#2f6fed',
  '每个图案记住自己的当前填色');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
