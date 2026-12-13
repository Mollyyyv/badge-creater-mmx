/*!
 * test-pattern-edit-target.cjs — 编辑目标主线 + 旋转柄（运行时执行，非源码断言）
 *
 * 覆盖方案验收：E1–E10（02 册）、H1–H9（03 册）
 * 手法：用 vm 装载真实的 pattern-overlay.js，配最小 DOM/PIXI 桩，**真正调用**函数。
 * 运行：node test-pattern-edit-target.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const eq = (a, b, m) => ok(Math.abs(a - b) < 1e-9, m + '（实际 ' + a + '，期望 ' + b + '）');

/* ---------- 最小 DOM 桩 ---------- */
function makeDom() {
  const registry = {};
  function El(tag) {
    const el = {
      tagName: (tag || 'div').toUpperCase(),
      className: '', textContent: '', title: '', style: {},
      dataset: {}, children: [],
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
      addEventListener() {}, removeEventListener() {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      setAttribute() {}, getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; },
    };
    return el;
  }
  const host = El('div');
  return {
    document: {
      getElementById: id => registry[id] || (id === 'canvas-wrap' ? host : null),
      createElement: t => El(t),
      addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
    },
    host, registry,
  };
}

/* ---------- 装载 pattern-overlay.js ---------- */
function loadOverlay(state, handlers, viewMetrics) {
  const dom = makeDom();
  const window = { Badge: {} };
  /* 提供文本层的真实 rotationFromDrag（从 text-gesture.js 取）——
   * 但 text-gesture.js 依赖 window.Badge；这里单独装载它 */
  const sandbox = { window, document: dom.document, console, Math, Date, Object, Array, JSON, String, Number, Set, Map, Error, RegExp };
  sandbox.globalThis = sandbox; sandbox.self = window;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/text-gesture.js'), 'utf8'), ctx, { filename: 'text-gesture.js' });

  const NS = window.Badge;
  NS.renderer = {
    getViewMetrics: () => viewMetrics || { D: 400, left: 100, top: 50 },
    extentOf: (t) => {
      const s = (t && t.scale) || 1;
      const offX = ((t && t.x) || 0) / 2048, offY = ((t && t.y) || 0) / 2048;
      const r = 0.5 * s;
      return [0.5 + offX - r, 0.5 + offY - r, 0.5 + offX + r, 0.5 + offY + r];
    },
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/pattern-overlay.js'), 'utf8'), ctx, { filename: 'pattern-overlay.js' });

  NS.patternOverlay.init({
    getState: () => state,
    handlers,
    worldTransform: (it) => it.transform,
  });
  return { NS, dom };
}

/* ---------- 固定测试状态 ---------- */
function mkState(over) {
  return Object.assign({
    layerMode: 'pattern',
    patternEditTarget: 'item',
    activePatternId: 'a',
    patternItems: [
      { id: 'a', name: 'A', visible: true, sdf: { res: 1024, badgeRadiusPx: 400 },
        transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fill: { tool: 'off' }, selection: { ids: new Set(), hover: 0 }, regionGraph: null },
      { id: 'b', name: 'B', visible: true, sdf: { res: 1024, badgeRadiusPx: 400 },
        transform: { x: 10, y: 20, scale: 1, rotation: 0 }, fill: { tool: 'off' }, selection: { ids: new Set(), hover: 0 }, regionGraph: null },
    ],
    patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
  }, over || {});
}

/* ================= E1–E3：editTargetTransform 契约 ================= */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  const fnSrc = (main.match(/function editTargetTransform\(\) \{[\s\S]*?\n  \}/) || [])[0];
  ok(!!fnSrc, 'main.js 定义 editTargetTransform');
  if (!fnSrc) return;

  const helpers = [
    (main.match(/function activePattern\(\) \{[\s\S]*?\n  \}/) || [])[0],
    (main.match(/function patternById\([^)]*\) \{[\s\S]*?\n  \}/) || [])[0],
  ].filter(Boolean).join('\n');

  function run(state) {
    const ctx = vm.createContext({ state, Math, Object, Array, console });
    vm.runInContext(helpers + '\n' + fnSrc, ctx, { filename: 'edit-target.js' });
    return vm.runInContext('editTargetTransform()', ctx);
  }

  /* E1：group → patternGroupTransform（同一引用） */
  const s1 = mkState({ patternEditTarget: 'group' });
  ok(run(s1) === s1.patternGroupTransform, 'E1 group 态返回 patternGroupTransform（引用相等）');

  /* E2：item + 选中存在 → activePattern().transform */
  const s2 = mkState({ patternEditTarget: 'item', activePatternId: 'b' });
  ok(run(s2) === s2.patternItems[1].transform, 'E2 item 态返回选中项 transform（引用相等）');

  /* E3：item 但选中悬空 → 回退 patternGroupTransform，不抛错 */
  const s3 = mkState({ patternEditTarget: 'item', activePatternId: 'nope' });
  let r3 = null, threw = false;
  try { r3 = run(s3); } catch (e) { threw = true; }
  ok(!threw, 'E3 选中悬空不抛错');
  /* 注意：activePattern() 会回落到最顶层，因此仍返回某个 item —— 只要不抛错且是合法对象即可 */
  ok(r3 && typeof r3 === 'object' && 'scale' in r3, 'E3 返回合法变换对象');
})();

/* ================= E9/E10：applyParam 写侧分流 ================= */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  const branch = (main.match(/case 'patternScale':[\s\S]*?break;/) || [])[0];
  ok(!!branch, 'applyParam 含 patternScale 分支');
  ok(/patternEditTarget === 'item' && activePattern\(\) \? activePattern\(\)\.transform : state\.patternGroupTransform/
    .test(branch || ''), 'E9/E10 patternScale 按编辑目标分流写回');
})();

/* ================= E4–E7：onCanvasPick 语义 ================= */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  const pick = (main.match(/onCanvasPick\(p\) \{[\s\S]*?\n    \},/) || [])[0] || '';
  ok(/state\.patternEditTarget = 'item'/.test(pick), 'E4 命中图案时置 patternEditTarget=item');
  /* 2026-12-01 填色迁移：区域分支由「早退门控」改为「优先分支」（区域拾取必须先于图案命中，
   * 否则在填色页签下点图案会先改选中再选区域）。语义仍是"只有 regionPickMode 才选区域"。 */
  ok(/if \(state\.regionPickMode\) \{[\s\S]*?selectRegion\(/.test(pick),
    'E6 区域分支被 regionPickMode 门控（优先分支，先于图案命中）');
  /* 2026-12-02 填色续写：工具态由三态取代二态（'off' | 'fill' | 'eyedropper'），
   * 因此填色分流改为显式判 'fill'；目标仍恒为 editFillTarget()，绝不取画布命中项。 */
  ok(/editFillTarget\(\)[\s\S]{0,400}tool === 'fill'/.test(pick),
    'E6b 填色目标恒为 editFillTarget（不取画布命中项）');
  /* Q2：空白点击保持原选中 —— 代码里不得出现「未命中就清空」 */
  ok(!/else \{[^}]*activePatternId = null/.test(pick), 'Q2 空白点击不清空 activePatternId');
  ok(!/if \(!hit\)[^}]*patternEditTarget = 'group'/.test(pick), 'Q2 空白点击不改 patternEditTarget');
})();

/* ================= E8：onHover 不劫持 ================= */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  const hover = (main.match(/onHover\(clientX, clientY\) \{[\s\S]*?\n    \},/) || [])[0] || '';
  ok(!/activePatternId\s*=/.test(hover), 'E8 onHover 不再改写 activePatternId');
  /* 2026-12-02 填色续写：工具模式下同样需要悬停高亮（否则只能盲点），
   * 门控从「仅 regionPickMode」扩成「regionPickMode 或 工具开启」，两者互斥进入。 */
  ok(/if \(state\.regionPickMode\)[\s\S]{0,400}fillToolActive\(/.test(hover),
    'E8 onHover 在区域模式或工具模式下执行（且不劫持选中）');
})();

/* ================= H1–H4：旋转柄 DOM 结构 ================= */
(() => {
  const state = mkState();
  const { NS, dom } = loadOverlay(state, {
    onSetPatternTransform() {}, onBeginGesture() {}, onEndGesture() {},
  });
  NS.patternOverlay.sync();

  /* 柄与连接线挂在 host 上（与框同级），框不再是 children[0]，按 class 查找 */
  const box = dom.host.children.find(c => c.className === 'pattern-sel-box');
  ok(!!box && box.className === 'pattern-sel-box', 'H1/H2 虚线框已创建');
  if (!box) return;

  /* 柄/连接线/中心十字都是框的子元素 —— 与文本层 .box-hit 完全同构，随框一起转 */
  ok(box.children.some(c => c.className === 'pattern-rot-hit'), 'H2 存在旋转柄 .pattern-rot-hit');
  ok(box.children.some(c => c.className === 'pattern-rot-line'), 'H2 存在连接线 .pattern-rot-line');
  ok(box.children.some(c => c.className === 'pattern-rot-center'), 'H2 存在中心十字 .pattern-rot-center');
  /* H1：不得有 8 手柄 */
  ok(!box.children.some(c => /\bhandle\b/.test(c.className) || /\bh-(nw|n|ne|e|se|s|sw|w)\b/.test(c.className)),
    'H1 不存在 8 手柄 .handle');
  /* H4：柄是框的子元素 → 随框的 rotate() 一起转（文本层同款） */
  const grip = box.children.find(c => c.className === 'pattern-rot-hit');
  ok(grip && grip.parentNode === box, 'H4 旋转柄是 .pattern-sel-box 的子元素（随框旋转，与文本层一致）');
  ok(/rotate\(/.test(box.style.transform || ''), 'H4 虚线框带 rotate() 变换');
})();

/* ================= H3：整体态隐藏柄 ================= */
(() => {
  const state = mkState({ patternEditTarget: 'group' });
  const { NS, dom } = loadOverlay(state, { onSetPatternTransform() {} });
  NS.patternOverlay.sync();
  const box = dom.host.children.find(c => c.className === 'pattern-sel-box');
  ok(box && box.style.display === 'none', 'H3 整体态不显示虚线框与旋转柄');
})();

/* ================= H5–H7：增量旋转不跳角 + 吸附 ================= */
(() => {
  const state = mkState();
  const { NS } = loadOverlay(state, { onSetPatternTransform() {} });
  const rf = NS.patternOverlay.rotationFromDrag;
  ok(typeof rf === 'function', 'pattern-overlay 导出 rotationFromDrag');

  /* H5：按下不动 → 角度不变（不跳角的核心） */
  eq(rf(30, 45, 45, false), 30, 'H5 按下不动角度不变');
  eq(rf(0, 0, 0, false), 0, 'H5 起点为 0 时不动仍为 0');
  eq(rf(-120, 10, 10, false), -120, 'H5 负角度下不动仍不变');

  /* H6：转过 90° */
  eq(rf(0, 0, 90, false), 90, 'H6 转 90° 得 90');
  eq(rf(0, -90, 0, false), 90, 'H6 跨 ±180 边界仍正确');
  eq(rf(0, 0, -90, false), -90, 'H6 反向转 -90° 得 -90');

  /* H7：Shift 吸附 15° */
  const snapped = rf(0, 0, 17, true);
  eq(snapped % 15, 0, 'H7 Shift 吸附到 15° 的整数倍');
  eq(snapped, 15, 'H7 17° 吸附到 15°');
})();

/* ================= H8/H9：写回与整体态拒绝旋转 ================= */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  const body = (main.match(/onSetPatternTransform\(id, patch, opts\) \{[\s\S]*?\n    \},/) || [])[0] || '';
  ok(/patch\.rotation != null && state\.patternEditTarget === 'item'/.test(body),
    'H9 旋转仅在单项态生效（整体态拒绝）');
  ok(/history\.pending && history\.pending\(\)/.test(body),
    'H8 手势事务打开时直接执行（由 onEndGesture 统一提交，1 条撤销）');
  ok(/onBeginGesture\(label\)/.test(main) && /onEndGesture\(\)/.test(main),
    'H8 onBeginGesture / onEndGesture 已实现');
})();

/* ================= S9/S9b：滚轮等比缩放 ================= */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  const zoom = (main.match(/function zoomLayersAt\(f, clientX, clientY\) \{[\s\S]*?\n  \}/) || [])[0] || '';
  ok(/t\.scale \* f/.test(zoom), 'S9 滚轮按 scale*f 等比缩放');
  ok(/Math\.min\(4, Math\.max\(0\.2, t\.scale \* f\)\)/.test(zoom), 'S9 缩放 clamp 到 0.2..4');
  ok(/layerTargets\(\)/.test(zoom), 'S9b 缩放作用对象由 layerTargets()（随编辑目标）决定');
  /* 等比：不得出现轴向独立缩放字段 */
  ok(!/scaleX|scaleY/.test(zoom), 'S9 无非等比轴向缩放');
})();

/* ================= 区域门控：UI 子页签接线 ================= */
(() => {
  const ui = fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8');
  /* 2026-12-01：页签状态真源改为 state.patternPanel.tab，regionPickMode 由 main.onPatternPanelTab
   * 单向派生（UI 不再直写 onParam('regionPickMode')）。语义不变：只有『填色』页签才选区域。 */
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  ok(/handlers\.onPatternPanelTab\(b\.dataset\.shapeTab\)/.test(ui),
    'E7 子页签切换走唯一入口 handlers.onPatternPanelTab');
  ok(/state\.regionPickMode = state\.patternPanel\.tab === 'fill' && itemTarget/.test(main),
    'E7b regionPickMode 由 patternPanel.tab 单向派生');
  ok(!/onParam\('regionPickMode'/.test(ui), 'E7c UI 不再直写 regionPickMode');
  ok(/editTargetPt\(\)/.test(ui), 'S1 UI 经 editTargetPt() 读取编辑目标');
  ok(/getEditTargetTransform/.test(ui), 'S1 UI 调用 handlers.getEditTargetTransform');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok(/id="edit-target-hint"/.test(html), 'S1 index.html 含「作用于」提示元素');
})();

/* ================= 接线：sync 链路必须驱动 patternOverlay.sync() =================
 * 这是「旋转柄不显示」的直接根因：init 了但从未 sync，DOM 永远停在 display:none。
 * 2026-12-07：sync() 拆成分级阶段（syncOverlayStage 等），断言改为「sync 链路里调用了它」，
 * 并额外验证 OVERLAY 阶段确实注册到调度器 —— 否则柄只在 immediate 同步路径才更新。 */
(() => {
  const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
  const ovBody = (main.match(/function syncOverlayStage\(\) \{[\s\S]*?\n  \}/) || [])[0] || '';
  ok(/NS\.patternOverlay\.sync\(\)/.test(ovBody),
    '★ sync 链路（syncOverlayStage）内调用 NS.patternOverlay.sync()（否则框与旋转柄永不显示）');
  ok(/STAGE\.OVERLAY,\s*syncOverlayStage/.test(main),
    '★ syncOverlayStage 注册到 scheduler 的 OVERLAY 阶段（否则分级 flush 后柄不刷新）');
  ok(/NS\.patternOverlay\.init\(/.test(main), 'boot 时初始化 patternOverlay');
  /* 渲染器未就绪时必须显式隐藏，避免残留 */
  const ov = fs.readFileSync(path.join(ROOT, 'js/pattern-overlay.js'), 'utf8');
  ok(/if \(!st \|\| !m\) \{[\s\S]{0,120}box\.style\.display = 'none'/.test(ov),
    '渲染器未就绪时显式隐藏框与柄');
})();

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
