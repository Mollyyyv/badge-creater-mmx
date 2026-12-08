#!/usr/bin/env node
'use strict';
/*
 * test-snapshot-apply.cjs — 快照还原（restoreProjectDoc）在真实 main.js 上的行为
 *
 * 为什么需要：旧 applySnapshotParams 有一条「长度相等 && svgSig 相同」的快速路径，
 * 只要图案个数变了就走重建；重建不校验顺序，是「应用快照后图案顺序变了」的隐患
 * （spec-02 S3/S4/S6）。本测试用**真实 js/main.js**（DOM 桩 + 模块桩，沿用
 * test-ai-frontend.cjs 风格）验证唯一还原路径、原子替换、撤销栈与失败降级。
 *
 * 不覆盖：像素级一致（本机无无头浏览器，见 spec-00 §6.2）。替代验收 =
 * 本文件的 DOM 桩还原 + test-snapshot-doc.cjs 的 doc 往返逐字节相等。
 *
 * 运行：node --no-warnings test-snapshot-apply.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
let pass = 0;
let fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  \u2717 ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');
const deep = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');
const includes = (arr, s, m) => ok(Array.isArray(arr) && arr.some(x => String(x).indexOf(s) >= 0), m);

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

/* ---------- 最小 DOM ---------- */
function makeEl(tag, id) {
  const e = {
    tagName: String(tag).toUpperCase(), id: id || '', className: '', textContent: '', innerHTML: '',
    style: {}, dataset: {}, children: [], parentNode: null, hidden: false, disabled: false,
    value: '', checked: false,
    classList: {
      toggle(c, on) { const set = new Set(String(e.className).split(/\s+/).filter(Boolean)); if (on) set.add(c); else set.delete(c); e.className = [...set].join(' '); },
      add(c) { e.classList.toggle(c, true); }, remove(c) { e.classList.toggle(c, false); },
      contains(c) { return String(e.className).split(/\s+/).includes(c); },
    },
    appendChild(c) { if (c && c.parentNode) c.parentNode.removeChild(c); c.parentNode = e; e.children.push(c); return c; },
    append(...cs) { for (const c of cs) e.appendChild(c); },
    removeChild(c) { const i = e.children.indexOf(c); if (i >= 0) { e.children.splice(i, 1); c.parentNode = null; } return c; },
    addEventListener(t, fn) { (e._ev = e._ev || {})[t] = fn; },
    removeEventListener() {},
    setAttribute(k, v) { (e.attrs = e.attrs || {})[k] = v; },
    getAttribute(k) { return e.attrs ? e.attrs[k] : null; },
    removeAttribute() {}, focus() {}, blur() {}, select() {}, click() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, all() { const out = []; const walk = n => { for (const c of n.children) { out.push(c); walk(c); } }; walk(e); return out; },
  };
  return e;
}

const storage = new Map();
const toasts = [];
const documentStub = {
  readyState: 'complete',
  createElement: t => makeEl(t),
  createElementNS: (ns, t) => makeEl(t),
  createTextNode: t => ({ nodeValue: t, textContent: t }),
  getElementById: id => (id === 'canvas-wrap' ? makeEl('div', id) : null),
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener() {}, removeEventListener() {},
  body: makeEl('body'), documentElement: makeEl('html'),
};

const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  document: documentStub,
  localStorage: {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  },
  navigator: { userAgent: 'node', language: 'zh-CN', clipboard: null },
  location: { href: 'http://127.0.0.1/', protocol: 'http:', search: '', hash: '' },
  setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
  requestAnimationFrame: fn => setTimeout(() => fn(Date.now()), 0),
  cancelAnimationFrame: id => clearTimeout(id),
  performance: { now: () => Date.now() },
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  Blob: function Blob() {},
  FileReader: function FileReader() {},
  AbortController, AbortSignal,
  fetch: () => Promise.reject(new Error('no network in test')),
  addEventListener() {}, removeEventListener() {},
  innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
  Math, JSON, Date, Promise, Array, Object, String, Number, Error, Map, Set,
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.PIXI = { Application: function Application() {} };   // checkModules 要求 window.PIXI 存在
sandbox.Badge = {};
const ctx = vm.createContext(sandbox);
const run = rel => vm.runInContext(read(rel), ctx, { filename: rel, displayErrors: true });

/* 真实模块：摘要 / 文档 / 撤销栈 / 材质 / 文本模型 / 光照 */
['js/sha256.js', 'js/snapshot-doc.js', 'js/history.js', 'js/materials.js',
  'js/text-layers.js', 'js/lighting.js'].forEach(run);

const NS = sandbox.Badge;
const SD = NS.snapshotDoc;
const sha = s => NS.sha256.hex(s);

/* ---------- 模块桩（图案管线需要 DOMParser / WebGL，本测试只验证还原编排） ---------- */
const parsedStub = () => ({
  viewBox: { x: 0, y: 0, w: 100, h: 100 }, width: 100, height: 100,
  entries: [{ kind: 'path', fill: '#111', stroke: null, d: 'M0 0L9 9Z' }],
});
NS.svgParser = {
  parse(text) {
    if (String(text).indexOf('BAD') >= 0) throw new Error('解析失败（测试桩）');
    const p = parsedStub();
    p.__text = text;
    return p;
  },
  isMaskEntry: () => true,
  shapeToPath: () => '',
  fillLuminance: () => 0,
};
NS.contours = {
  extract: () => ({
    outers: [[]], holes: [], hasOuter: true,
    allBBox: [0, 0, 100, 100], outerBBox: [0, 0, 100, 100],
    center: [50, 50], radius: 50,
  }),
};
NS.regionFill = {
  build: () => ({ regions: [] }),
  rasterizePaint: () => null,
  uvTransform: () => ({ scale: [1, 1], offset: [0, 0] }),
};
NS.regionize = {
  build: () => ({ regions: [], count: 0 }),
  idPixels: () => null, colorOverridePixels: () => null, regionLutPixels: () => null,
  regionAt: () => 0,
};
NS.sdf = { generate: async () => ({ res: 1024, data: null }) };
NS.strokeSdf = { extractGeometry: () => ({ bbox: [0, 0, 100, 100], segCount: 1, maxHw: 1 }) };
NS.baseSdf = { SHAPES: { circle: { label: '圆形' } }, generate: async () => null, blankShape: () => ({}) };
NS.textShadow = { params: () => ({ on: false, maxDistPx: 0, alpha: 0, color: [0, 0, 0], offsetUv: [0, 0] }) };
NS.shader = {
  syncUniforms() {}, syncTextLayers() { return []; }, syncTextGradientUniforms() {},
  selfCheck() { return null; }, setHoverId() {}, createUniforms() { return {}; },
};
const rendererCalls = { setPatternItem: 0, alignPatterns: 0, fit: 0 };
NS.renderer = {
  init() {}, setSdf() {}, setBaseSdf() {}, setBaseInner() {}, clearSdf() {},
  fit() { rendererCalls.fit++; }, zoomBy() {},
  viewCenter: () => null, getViewUniforms: () => ({ scale: [1, 1], offset: [0, 0] }),
  alignPatterns() { rendererCalls.alignPatterns++; },
  setPatternItem() { rendererCalls.setPatternItem++; },
  setPatternVisible() {}, setTextRegionLut() {}, setTextTexture() {}, setTextColorLut() {},
  setTextMatIdTexture() {}, setTextVisible() {}, setPreviewAlpha() {},
  readStats: () => ({ visible: 1 }), diagnose: () => ({ caps: {} }),
  setFillMode() {}, setFillCursor() {}, screenToSdfUv: () => [0.5, 0.5],
  setLightProvider() {}, setTimeNeedsProvider() {}, setCameraChangeCallback() {},
  invalidateRender() {}, extentOf: () => [0, 0, 1, 1], currentLightDir: () => [0, 0, 1],
  updateAa() {}, updatePreviewRes() {},
};
NS.ui = {
  init() {}, resetAll() {}, setStatus() {}, setProgress() {}, setExporting() {}, setZoomLabel() {},
  toast(m, t) { toasts.push([m, t]); }, confirm: () => Promise.resolve(true),
  setFileInfo() {}, setFileInfoCleared() {}, setThumb() {}, updateMat() {}, updateTexVisibility() {},
  updateBase() {}, updateBaseMat() {}, updateBaseFill() {}, updateFill() {}, updateRegionInspector() {},
  updateLineArt() {}, updateTransforms() {}, updateLayerBar() {}, updateLayerStack() {},
  updateTextPanel() {}, setTextStatus() {}, setSideTab() {}, setTextLocateHint() {},
  updatePatternScopeBadges() {}, updateAutoColor() {}, applyPatternPanelTab() {}, renderSchemeSwatches() {},
  showLayerParams() {}, closeLayerParams() {}, focusTextEditor() {},
  renderSnapshots() {}, renderSnapshotDetail() {}, openSnapshotNameModal() {}, appendLog() {},
};
NS.ai = { init() {} };
NS.materialLibrary = { init() {} };
NS.patternOverlay = { init() {} };
NS.scheduler = {
  STAGE: { UNIFORM: 1, OVERLAY: 2, PANEL: 4, THUMB: 8, REBAKE: 16, FULL: 31 },
  register() {}, mark() {}, flushNow() {}, beginBusy() {}, endBusy() {},
};
NS.rebake = { schedule() {}, setImpl() {} };
NS.perf = { snapshot() {}, bump() {} };
NS.palettes = {};
NS.colorize = { colorize() {} };
NS.textBake = { compositeAtlas() {} };
NS.layerFrame = { frameRect() {} };
NS.viewModel = { forExport() {} };
NS.exporter = { exportPng() {} };
NS.help = { init() {} };
NS.helpContent = { MODULES: { x: {} }, get() { return null; } };
NS.sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M0 0L9 9Z" fill="#111"/></svg>';
NS.dbClient = {
  available: false,
  init: async () => ({ available: false }),
  get: async () => { throw new Error('offline'); },
  post: async () => { throw new Error('offline'); },
  patch: async () => { throw new Error('offline'); },
  del: async () => { throw new Error('offline'); },
  uploadAsset: async () => { throw new Error('offline'); },
  flushPending: async () => ({ sent: 0, failed: 0 }),
  pendingCount: () => 0,
  onChange: () => () => {},
};

run('js/history-store.js');
/* P3：moduleSpec 增加 imageCache（脚本完整加载后 boot 才继续），本测试也必须装载 */
run('js/image-cache.js');
run('js/main.js');

/* ---------- 工具 ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const st = () => NS.debug.state;
const undoSize = () => NS.debug.historyStacks().undo;

function mkDoc(defs, extra) {
  const doc = SD.createEmptyDoc();
  doc.patterns = defs.map((p, i) => ({
    id: p.id || ('pat-' + i),
    name: p.name || ('图案' + i + '.svg'),
    source: p.source || 'local-upload',
    svgSha256: p.noSha ? null : sha(p.text),
    renderMode: p.renderMode || 'auto',
    transform: p.transform || { x: 0, y: 0, scale: 1, rotation: 0 },
    visible: p.visible !== false,
    material: p.material || null,
    materialOverride: p.materialOverride || null,
    tex: p.tex || null,
    matPriorityOverride: !!p.matPriorityOverride,
    fill: { color: p.color === undefined ? '#C0392B' : p.color, fills: p.fills || {}, auto: p.auto || null },
    regions: p.regions || null,
    aiMeta: p.aiMeta || null,
    materialMeta: null,
  }));
  if (extra) Object.assign(doc, extra);
  doc.assets = SD.collectAssets(doc);
  return doc;
}
function sources(defs) {
  return defs.map(p => ({ id: p.id, name: p.name, source: p.source || 'local-upload', svgText: p.text, sha256: sha(p.text) }));
}
function restore(doc, defs, opts) {
  return NS.restoreProjectDoc(doc, Object.assign({ source: 'snapshot', patterns: sources(defs) }, opts || {}));
}

(async () => {
  await sleep(30);   // 等 boot 里的 addPattern 完成

  /* ================================================================
   * 0. 接口存在 + boot 后 rendererReady（addPattern 可用）
   * ================================================================ */
  ok(typeof NS.captureProjectDoc === 'function', '0-1 main.js 导出 captureProjectDoc');
  ok(typeof NS.restoreProjectDoc === 'function', '0-2 main.js 导出 restoreProjectDoc');
  eq(st().patternItems.length, 1, '0-3 boot 后示例图案已载入（rendererReady 已置位）');

  /* ================================================================
   * 1. captureProjectDoc：三项漏采字段 + svgSha256 + fill.color 归一
   * ================================================================ */
  st().textMatOn = false;
  st().textShadow.maxDist = 66;
  st().lightAnim.on = true;
  st().patternItems[0].fill.color = { mode: 'solid', color: '#AABBCC' };
  const cap = NS.captureProjectDoc();
  eq(cap.docVersion, 2, '1-1 capture docVersion=2');
  eq(cap.textMatOn, false, '1-2 capture textMatOn（S1）');
  eq(cap.textShadow.maxDist, 66, '1-3 capture textShadow（S1）');
  eq(cap.lightAnim.on, true, '1-4 capture lightAnim（S1）');
  eq(cap.patterns.length, 1, '1-5 capture patterns 数量');
  ok(/^[0-9a-f]{64}$/.test(cap.patterns[0].svgSha256 || ''), '1-6 capture patterns[].svgSha256 64 hex');
  eq(cap.patterns[0].fill.color, '#aabbcc', '1-7 capture fill.color 归一（S2）');
  deep(cap.textShadow.color, st().textShadow.color, '1-8 capture textShadow.color 拷贝');

  /* ================================================================
   * 2. 全量重建：顺序 = doc.patterns 顺序、字段逐项覆盖
   * ================================================================ */
  const A = { id: 'pat-a', name: 'A.svg', text: '<svg>A</svg>', color: '#ABCDEF', transform: { x: 10, y: -4, scale: 1.7, rotation: 33 } };
  const B = { id: 'pat-b', name: 'B.svg', text: '<svg>B</svg>', color: { mode: 'none' }, visible: false, material: 'silver', tex: { type: 3, scope: 1, density: 5, depth: 1.5, blur: 0.2, angle: 15, falloff: 0.9 } };
  const doc2 = mkDoc([A, B], {
    textShadow: { on: true, maxDist: 99, alpha: 0.4, color: [0.5, 0.1, 0.2], offsetX: 0.1, offsetY: -0.1 },
    textMatOn: false,
    lightAnim: { on: true, speedDegPerSec: 60, seconds: 5, fps: 30, elevation: 10 },
    layerMode: 'base', baseVisible: false, unlit: true, baseDebug: 2, clipMode: 'inner', renderMode: 'solid',
    patternGroupTransform: { x: 2, y: 3, scale: 1.1, rotation: 7 },
    baseTransform: { x: 1, y: 1, scale: 1.5, rotation: 12 },
    activePatternId: 'pat-b',
  });
  const r2 = restore(doc2, [A, B]);
  eq(r2.ok, true, '2-1 restore ok');
  eq(r2.patternsExpected, 2, '2-2 patternsExpected=2');
  eq(r2.patternsRestored, 2, '2-3 patternsRestored=2');
  deep(r2.warnings, [], '2-4 无 warning');
  eq(st().patternItems.length, 2, '2-5 图案数量与 doc 相等');
  eq(st().patternItems.map(p => p.id).join(','), 'pat-a,pat-b', '2-6 顺序 = doc.patterns 顺序（无快速路径）');
  eq(st().patternItems[0].fill.color, '#abcdef', '2-7 fill.color 归一后写入（applyPaint 取色入参）');
  eq(st().patternItems[1].fill.color, 'none', '2-8 fill.color none 保留');
  eq(st().patternItems[0].transform.scale, 1.7, '2-9 transform 逐项覆盖');
  eq(st().patternItems[0].transform.rotation, 33, '2-10 rotation 覆盖');
  eq(st().patternItems[1].visible, false, '2-11 visible 覆盖');
  eq(st().patternItems[1].material, 'silver', '2-12 material 覆盖');
  eq(st().patternItems[1].tex.density, 5, '2-13 逐图案 tex 覆盖');
  eq(st().activePatternId, 'pat-b', '2-14 activePatternId 合法保留');
  eq(st().textShadow.maxDist, 99, '2-15 textShadow 还原');
  eq(st().textMatOn, false, '2-16 textMatOn 还原');
  eq(st().lightAnim.speedDegPerSec, 60, '2-17 lightAnim 还原');
  eq(st().layerMode, 'base', '2-18 layerMode 还原');
  eq(st().clipMode, 'inner', '2-19 clipMode 还原');
  eq(st().baseVisible, false, '2-20 baseVisible 还原');
  eq(st().unlit, true, '2-21 unlit 还原');
  eq(st().baseDebug, 2, '2-22 baseDebug 还原');
  eq(st().patternGroupTransform.rotation, 7, '2-23 patternGroupTransform 还原');
  eq(st().baseTransform.scale, 1.5, '2-24 baseTransform 还原');

  /* 原子替换：应用后撤销栈清空（S6） */
  eq(undoSize(), 0, '2-25 应用快照后 history.clear()（撤销栈清空）');
  eq(NS.handlers.onUndo(), false, '2-26 应用后 Ctrl+Z 无操作可撤');

  /* ================================================================
   * 3. 缺字段：严格默认值 + warning，绝不保留当前值（S5）
   * ================================================================ */
  st().textShadow.maxDist = 999;
  st().textMatOn = false;
  st().lightAnim.on = true;
  const doc3 = mkDoc([A]);
  delete doc3.textShadow; delete doc3.textMatOn; delete doc3.lightAnim;
  const r3 = restore(doc3, [A]);
  eq(r3.ok, true, '3-1 缺字段仍可还原');
  eq(st().textShadow.maxDist, 48, '3-2 textShadow 缺失 → 默认 48（不保留当前 999）');
  eq(st().textMatOn, true, '3-3 textMatOn 缺失 → 默认 true（不保留当前 false）');
  eq(st().lightAnim.on, false, '3-4 lightAnim 缺失 → 默认 false（不保留当前 true）');
  includes(r3.warnings, 'textShadow', '3-5 warnings 点名 textShadow');
  includes(r3.warnings, 'lightAnim', '3-6 warnings 点名 lightAnim');
  includes(r3.warnings, '默认值', '3-7 warnings 说明已用默认值');

  /* ================================================================
   * 4. 失败降级：单图案解析失败 → 其余照常 + 数量核对
   * ================================================================ */
  const BAD = { id: 'pat-bad', name: '坏图案.svg', text: '<svg>BAD</svg>' };
  const r4 = restore(mkDoc([A, BAD]), [A, BAD]);
  eq(r4.ok, false, '4-1 有图案重建失败 → ok=false');
  eq(r4.patternsExpected, 2, '4-2 patternsExpected=2');
  eq(r4.patternsRestored, 1, '4-3 其余图案仍还原（1/2）');
  eq(st().patternItems.length, 1, '4-4 状态里只有成功的 1 个');
  eq(st().patternItems[0].id, 'pat-a', '4-5 成功的是 pat-a');
  includes(r4.warnings, '坏图案', '4-6 warning 点名失败图案');
  includes(r4.warnings, '数量', '4-7 warning 明示数量不一致');

  /* 缺原文（doc 有 hash，但调用方拿不到 svgText） */
  const C = { id: 'pat-c', name: 'C.svg', text: '<svg>C</svg>' };
  const r5 = restore(mkDoc([C]), []);
  eq(r5.patternsRestored, 0, '4-8 缺原文 → 0 个还原');
  includes(r5.warnings, '缺少原文', '4-9 warning 说明缺少原文');

  /* hashCode 不一致：仍还原但必须告警（绝不静默换图） */
  const D = { id: 'pat-d', name: 'D.svg', text: '<svg>D</svg>' };
  const doc5 = mkDoc([D]);
  doc5.patterns[0].svgSha256 = sha('<svg>DIFFERENT</svg>');
  const r6 = NS.restoreProjectDoc(doc5, { patterns: [{ id: 'pat-d', name: 'D.svg', svgText: D.text }] });
  eq(r6.patternsRestored, 1, '4-10 hash 不一致仍按可用原文还原');
  includes(r6.warnings, 'hash', '4-11 warning 指出 hash 不一致');

  /* activePatternId 指向不存在的图案 → 回落栈顶 */
  const doc6 = mkDoc([A, B], { activePatternId: 'missing' });
  restore(doc6, [A, B]);
  eq(st().activePatternId, 'pat-b', '4-12 activePatternId 不存在 → 回落栈顶');
  const doc7 = mkDoc([A], { activePatternId: null });
  restore(doc7, [A]);
  eq(st().activePatternId, 'pat-a', '4-13 无 activePatternId → 栈顶');

  /* ================================================================
   * 5. capture → restore → capture 往返逐字节相等（无渲染替代验收）
   * ================================================================ */
  const E = { id: 'pat-e', name: 'E.svg', text: '<svg>E</svg>', color: '#123456', transform: { x: 5, y: 6, scale: 0.8, rotation: 9 }, material: 'gold', tex: null, aiMeta: { assetId: 'ast_5', prompt: '书', provider: 'mock', model: 'm', size: '1024x1024', generatedAt: '2026-12-08T00:00:00.000Z' } };
  const docE = mkDoc([E], { activePatternId: 'pat-e' });
  restore(docE, [E]);
  const capE = NS.captureProjectDoc();
  const canon1 = JSON.stringify(SD.upgradeDoc(docE).doc);
  const canon2 = JSON.stringify(SD.upgradeDoc(capE).doc);
  ok(canon1 === canon2, '5-1 doc → restore → capture → upgradeDoc 逐字节相等');
  deep(SD.upgradeDoc(capE).doc.patterns[0].aiMeta, SD.upgradeDoc(docE).doc.patterns[0].aiMeta, '5-2 AI 元数据往返保留');
  ok(capE.patterns[0].fill.color === '#123456', '5-3 fill.color 往返保留');

  /* ================================================================
   * 5b. 保存前预校验（I3-M2）：regions 坏掉只是降级，不许冒充「缺原文」拒存；
   *     真缺原文（doc 里 svgSha256 不是合法摘要）仍然必须拒存。
   * 守护：把 snapshot-doc 里 regions 的 dropped 前缀改回 /^patterns\[/ 能命中的形态，
   *       或把 main.js 的判定放宽成任何 patterns[…] 都拒，下面的 5b-2/5b-4 立刻红。
   * ================================================================ */
  {
    const regDoc = mkDoc([A]);
    regDoc.patterns[0].regions = 'nope';
    regDoc.patterns[0].extraUnknownField = 1;   // 未知字段也会进 dropped（patterns[0].extraUnknownField）
    const issuesReg = NS.validateSnapshotDoc(regDoc);
    deep(issuesReg, [], '5b-1 regions 不是数组 + 未知字段：保存预校验不报「缺原文」（实际 ' + JSON.stringify(issuesReg) + '）');
    const regDoc2 = mkDoc([A]);
    regDoc2.patterns[0].regions = [null, 42, { id: 'r-ok' }];
    const issuesReg2 = NS.validateSnapshotDoc(regDoc2);
    deep(issuesReg2, [], '5b-2 regions 里有非对象项：仍然可保存（实际 ' + JSON.stringify(issuesReg2) + '）');
    const upReg = SD.upgradeDoc(regDoc2);
    ok(upReg.warnings.some(w => /regions\[0\] 不是对象/.test(w)), '5b-3 regions 降级仍然留痕 warning（不静默）');

    const noSha = mkDoc([A]);
    noSha.patterns[0].svgSha256 = null;
    const issuesNoSha = NS.validateSnapshotDoc(noSha);
    includes(issuesNoSha, '缺原文', '5b-4 真缺原文（svgSha256 为 null）仍然拒绝保存');
    includes(issuesNoSha, '拒绝保存', '5b-4b 拒绝文案点名「拒绝保存」');

    const badSha = mkDoc([A]);
    badSha.patterns[0].svgSha256 = 'not-a-hash';
    const issuesBadSha = NS.validateSnapshotDoc(badSha);
    includes(issuesBadSha, '缺原文', '5b-5 非法 svgSha256 仍拒绝保存');

    const upNoSrc = SD.upgradeDoc(noSha);
    ok(upNoSrc.dropped.indexOf('patterns[0]') >= 0, '5b-6 缺原文在 dropped 里留下 patterns[0]（拒存依据仍在）');
    ok(NS.validateSnapshotDoc(mkDoc([A])).length === 0, '5b-7 正常文档预校验无问题（回归）');
  }

  /* ================================================================
   * 6. addPattern / removePattern 可撤销（S7）
   * ================================================================ */
  restore(mkDoc([A]), [A]);
  eq(undoSize(), 0, '6-1 起始撤销栈为空');
  await NS.handlers.onFile('<svg>NEW</svg>', '新图案.svg', 'local-upload');
  eq(st().patternItems.length, 2, '6-2 onFile 新增图案');
  eq(undoSize(), 1, '6-3 新增图案入撤销栈');
  const peek = NS.debug.undoPeek ? NS.debug.undoPeek() : null;
  ok(!!peek, '6-4 可读取栈顶 entry');
  if (peek) eq(peek.label, '导入图案', '6-5 新增标签 = 导入图案');
  NS.handlers.onUndo();
  eq(st().patternItems.length, 1, '6-7 撤销新增 → 图案数回到 1');
  eq(undoSize(), 0, '6-8 撤销后栈空');

  restore(mkDoc([A, B]), [A, B]);
  NS.handlers.onRemovePattern('pat-a');
  eq(st().patternItems.length, 1, '6-9 删除图案生效');
  eq(undoSize(), 1, '6-10 删除图案入撤销栈');
  NS.handlers.onUndo();
  eq(st().patternItems.length, 2, '6-11 撤销删除 → 图案恢复');
  eq(st().patternItems.map(p => p.id).join(','), 'pat-a,pat-b', '6-12 恢复后顺序不变');
  NS.handlers.onRedo();
  eq(st().patternItems.length, 1, '6-13 重做删除');

  /* ================================================================
   * 7. 应用快照不得重置相机取景（否则画面「挤压/变形」）
   *
   * 真实故障（2026-12-08 用户报「应用回之前的快照会挤压变形」）：
   * 保存时把底座拖到 y=437、放大到 1.59；应用快照 → rebuildSdf()（未带 skipShape）
   * → 末尾 NS.renderer.fit() 按「含底座偏移的联合包围盒」重新取景，视野被拉偏，
   * 画面上就像整幅被压扁。应用快照只该恢复内容，不该动用户当前视角。
   * ================================================================ */
  {
    const before = rendererCalls.fit;
    /* 必须「有图案」：rebuildSdf 在「无图案且底座关闭」时会提前 return，走不到 fit()，
     * 那样根本复现不了故障。用户的真实快照正是「1 个图案 + 底座开启 + 底座被拖偏」。 */
    const docFit = mkDoc([A]);
    docFit.base = { enabled: true, shape: 'circle', borderWidth: 28, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] };
    docFit.baseTransform = { x: 0, y: 437, scale: 1.59, rotation: 0 };
    const rFit = restore(docFit, [A]);
    /* rebuildSdf 是 async：fit() 在其 await 之后才执行，必须等一拍再见断言，
     * 否则这条用例永远绿（测不到任何东西）。等满 2 帧 + 一个定时器周期。 */
    await sleep(60);
    eq(rendererCalls.fit - before, 0, '7-1 应用快照不调用 renderer.fit()（不重置取景）');
    eq(st().baseTransform.y, 437, '7-2 baseTransform 按 doc 还原（y=437）');
    eq(st().baseTransform.scale, 1.59, '7-3 baseTransform.scale 按 doc 还原');
    ok(rFit && rFit.ok !== false, '7-4 还原结果 ok');
  }

  /* 断言下限哨兵：不得“静默绿色退出” */
  const MIN = 15;
  process.on('exit', code => {
    if (pass + fail < MIN) {
      console.error('\n[snapshot-apply] 测试未跑完：仅 ' + (pass + fail) + ' 项断言（下限 ' + MIN + '）');
      process.exitCode = 1;
    } else if (fail) process.exitCode = code || 1;
  });

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('FAIL: ' + (e && e.stack));
  process.exit(1);
});
