#!/usr/bin/env node
'use strict';
/*
 * test-snapshot-detail.cjs — 快照明细面板：AI 行不再恒空（spec-02 S8）
 *
 * 现状缺陷：js/ui.js buildSnapshotRows 读 `p.aiMeta`（快照根对象没有这个字段），
 * 真实位置是 `p.patterns[i].aiMeta` → 5 条 AI 行从未渲染过。
 * 本测试用最小 DOM 桩装载真实 js/ui.js，验证：
 *   · 5 条 AI 行 + 原图链接；
 *   · 当前值取当前图案的 aiMeta（按图案 id 对齐）；
 *   · renderSnapshotDetail 渲染出 <a href="/api/assets/<assetId>" target="_blank">；
 *   · renderSnapshots 兼容数据库返回的 SnapshotMeta（thumbUri / createdAt）并按名称筛选。
 *
 * 运行：node --no-warnings test-snapshot-detail.cjs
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

function makeEl(tag, id) {
  const e = {
    tagName: String(tag).toUpperCase(), id: id || '', className: '', textContent: '', innerHTML: '',
    style: {}, children: [], parentNode: null, hidden: false, disabled: false, value: '',
    attrs: {},
    classList: {
      toggle(c, on) { const set = new Set(String(e.className).split(/\s+/).filter(Boolean)); if (on) set.add(c); else set.delete(c); e.className = [...set].join(' '); },
      add(c) { e.classList.toggle(c, true); }, remove(c) { e.classList.toggle(c, false); },
      contains(c) { return String(e.className).split(/\s+/).includes(c); },
    },
    appendChild(c) { if (c && c.parentNode) c.parentNode.removeChild(c); c.parentNode = e; e.children.push(c); return c; },
    append(...cs) { for (const c of cs) e.appendChild(c); },
    prepend(c) { if (c && c.parentNode) c.parentNode.removeChild(c); c.parentNode = e; e.children.unshift(c); return c; },
    removeChild(c) { const i = e.children.indexOf(c); if (i >= 0) { e.children.splice(i, 1); c.parentNode = null; } return c; },
    addEventListener(t, fn) { (e._ev = e._ev || {})[t] = fn; },
    removeEventListener() {},
    setAttribute(k, v) { e.attrs[k] = v; },
    getAttribute(k) { return e.attrs[k] == null ? null : e.attrs[k]; },
    removeAttribute(k) { delete e.attrs[k]; },
    focus() {}, blur() {}, select() {}, click() { if (e._ev && e._ev.click) e._ev.click(); },
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; },
    all() { const out = []; const walk = n => { for (const c of n.children) { out.push(c); walk(c); } }; walk(e); return out; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; },
  };
  Object.defineProperty(e, 'textContent', {
    get() { return e._text || ''; }, set(v) { e._text = String(v); },
  });
  /* dataset 必须和浏览器一样是**只读的 DOMStringMap**：整体赋值 `el.dataset = {...}` 在
   * 真浏览器里会抛 TypeError「Cannot set property dataset of #<HTMLElement> which has only a getter」，
   * 而之前的桩把它写成普通对象，于是 ui.js 里那行错误的整体赋值在测试里一路绿灯，
   * 到了浏览器点「保存快照」才炸（快照其实已存进库，却被外层 catch 报成「保存快照失败」）。
   * 这里只暴露属性赋值（el.dataset.x = …）与 delete，写 dataset 本体直接抛错。 */
  const dsMap = {};
  Object.defineProperty(e, 'dataset', {
    get() { return dsMap; },
    set() { throw new TypeError('Cannot set property dataset of #<HTMLElement> which has only a getter'); },
  });
  Object.defineProperty(e, 'innerHTML', {
    get() { return e._html || ''; }, set(v) { e._html = String(v); e.children.length = 0; },
  });
  return e;
}

const byId = new Map();
const documentStub = {
  readyState: 'complete',
  createElement: t => makeEl(t),
  createElementNS: (ns, t) => makeEl(t),
  createTextNode: t => ({ nodeValue: t, textContent: t }),
  getElementById: id => byId.get(id) || null,
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener() {}, removeEventListener() {},
  body: makeEl('body'), documentElement: makeEl('html'),
  activeElement: null,
};
['snap-list', 'snap-detail', 'snap-filter', 'toast', 'status-line'].forEach(id => byId.set(id, makeEl('div', id)));

const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  document: documentStub,
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  navigator: { userAgent: 'node', language: 'zh-CN', clipboard: null },
  setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: fn => setTimeout(fn, 0),
  Math, JSON, Date, Promise, Array, Object, String, Number, Error, Map, Set,
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.Badge = {
  materials: { PRESETS: { gold: { name: '黄金' }, silver: { name: '白银' } } },
  baseSdf: { SHAPES: { circle: { label: '圆形' }, hexagon: { label: '六边形' } } },
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8'), sandbox, { filename: 'ui.js' });
const UI = sandbox.Badge.ui;
ok(!!UI, 'ui.js 挂载 NS.ui');
ok(typeof UI.renderSnapshotDetail === 'function', 'NS.ui.renderSnapshotDetail 导出');
ok(typeof UI.buildSnapshotRows === 'function', 'NS.ui.buildSnapshotRows 导出（供 P3/测试复用）');

/* ---------- 构造快照文档（SnapshotDocV2）----------
 * AI 元数据只出现在 patterns[1].aiMeta；patterns[0] 无 aiMeta。
 * 现状 bug（读 doc.aiMeta）→ 5 条 AI 行一条都不会出现。 */
const AI = {
  assetId: 'ast_0001', generationId: 'gen_1', prompt: '一本书，右侧翻页', promptUsed: '【主体】一本书…',
  variantLabel: '均衡居中', provider: 'mock', model: 'mock-1', size: '1024x1024', detail: 'standard',
  generatedAt: '2026-12-08T10:20:30.000Z',
  vectorize: { threshold: 132, auto: true, invert: false, preset: 'line' },
};
const doc = {
  docVersion: 2,
  mat: { key: 'gold', specular: 0.65, metallic: 0.92, roughness: 0.18, shininess: 42 },
  tex: { type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 },
  layers: {
    chamferWidth: 24, chamferHeight: 22, chamferFalloff: 0.35,
    reliefHeight: 14, reliefSoft: 55, baseHeight: 8, depthScale: 1.2,
  },
  light: { px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 },
  base: { enabled: true, shape: 'circle', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] },
  patterns: [
    {
      id: 'pat-1', name: '底图.svg', source: 'local-upload', svgSha256: 'a'.repeat(64),
      renderMode: 'auto', transform: { x: 0, y: 0, scale: 1, rotation: 0 }, visible: true,
      material: null, materialOverride: null, tex: null, matPriorityOverride: false,
      fill: { color: '#c0392b', fills: {}, auto: null }, regions: null,
      aiMeta: null, materialMeta: null,
    },
    {
      id: 'pat-2', name: 'AI生成线稿.svg', source: 'ai-generate', svgSha256: 'b'.repeat(64),
      renderMode: 'solid', transform: { x: 2, y: 3, scale: 1.1, rotation: 4 }, visible: true,
      material: 'silver', materialOverride: null, tex: null, matPriorityOverride: false,
      fill: { color: '#abcdef', fills: {}, auto: null }, regions: null,
      aiMeta: AI, materialMeta: null,
    },
  ],
  activePatternId: 'pat-2',
  patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
  baseTransform: { x: 0, y: 0, scale: 1.2, rotation: 0 },
  layerMode: 'pattern', baseVisible: true, unlit: false, baseDebug: 0, clipMode: 'solid',
  lineArt: { enabled: true, boost: 1, relief: 0.35 }, renderMode: 'auto',
  textLayers: [], textVisible: true,
  textMatOn: true,
  textShadow: { on: true, maxDist: 48, alpha: 0.55, color: [0.45, 0.45, 0.45], offsetX: 0, offsetY: 0 },
  lightAnim: { on: false, speedDegPerSec: 36, seconds: 3, fps: 24, elevation: 0 },
  assets: [{ assetId: 'ast_0001', role: 'pattern-source' }], camera: null,
};

/* 当前状态（DB 化后依然由 main.js 的 state 提供） */
const st = {
  mat: { key: 'silver', specular: 0.65, metallic: 0.92, roughness: 0.18, shininess: 42 },
  tex: { type: 1, scope: 0, density: 12, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 },
  layers: doc.layers,
  light: doc.light,
  base: { enabled: true, shape: 'hexagon', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] },
  baseTransform: doc.baseTransform,
  patternGroupTransform: doc.patternGroupTransform,
  clipMode: 'solid',
  patternItems: [
    { id: 'pat-1', aiMeta: null, fill: { color: '#c0392b' } },
    { id: 'pat-2', aiMeta: Object.assign({}, AI, { prompt: '当前图案的提示词' }) },
  ],
};
const snapshot = { id: 'snp_1', name: 'S1-基线', createdAt: '2026-12-08T10:30:00.000Z', doc };

/* ---------- buildSnapshotRows ---------- */
const rows = UI.buildSnapshotRows(doc, st);
ok(Array.isArray(rows), 'buildSnapshotRows 返回数组');
ok(rows.length >= 30, '对比行数量充足（' + rows.length + ' 行）');
const labels = rows.map(r => r.label);
['生成提示词', '生成模型', '生成尺寸', '矢量化', '生成时间'].forEach((k, i) => {
  ok(labels.indexOf(k) >= 0, 'AI 行 ' + (i + 1) + '/5 存在：' + k);
});
const AI_LABEL_SET = ['生成提示词', '生成模型', '生成尺寸', '矢量化', '生成时间'];
eq(labels.filter(x => AI_LABEL_SET.indexOf(x) >= 0).length, 5, '恰有 5 条 AI 生成行');
const promptRow = rows.find(r => r.label === '生成提示词');
ok(!!promptRow && promptRow.snapVal === AI.prompt, '生成提示词取 patterns[].aiMeta.prompt');
ok(!!promptRow && promptRow.curVal === '当前图案的提示词', '当前列按图案 id 取当前 aiMeta.prompt');
const modelRow = rows.find(r => r.label === '生成模型');
ok(!!modelRow && /mock \/ mock-1/.test(modelRow.snapVal), '生成模型 = provider/model');
const sizeRow = rows.find(r => r.label === '生成尺寸');
ok(!!sizeRow && sizeRow.snapVal === '1024x1024', '生成尺寸取 aiMeta.size');
const vecRow = rows.find(r => r.label === '矢量化');
ok(!!vecRow && /自动/.test(vecRow.snapVal) && /132/.test(vecRow.snapVal) && /line/.test(vecRow.snapVal),
  '矢量化 = 自动 · 阈值 132 · line');
const timeRow = rows.find(r => r.label === '生成时间');
ok(!!timeRow && /2026/.test(timeRow.snapVal), '生成时间已格式化');
const imgRow = rows.find(r => r.label === '原图');
ok(!!imgRow && imgRow.href === '/api/assets/ast_0001', '原图链接指向 /api/assets/<assetId>');
ok(!!imgRow && imgRow.snapVal === '查看原图', '原图行有可点击文案');
/* 无 AI 元数据的图案不产生 AI 行（只有 1 个 AI 图案 → 5 条，不是 10 条） */
eq(labels.filter(x => x === '生成提示词').length, 1, '只有一个 AI 图案 → 只有一组 AI 行');
ok(labels.indexOf('材质') >= 0 || labels.indexOf('材质优先') >= 0, '通用材质对比行存在');
ok(!rows.some(r => r.label === '偏移 X'), '不再出现旧快照的 shapeOffset 行');
const fillRow = rows.find(r => r.label === '图案填色' || r.label === '填色');
if (fillRow) ok(typeof fillRow.snapVal === 'string', '图案填色行可渲染');

/* ---------- renderSnapshotDetail ---------- */
const wrap = byId.get('snap-detail');
UI.renderSnapshotDetail(snapshot, st);
const nodes = wrap.all();
const title = nodes.find(n => n.className === 'snap-detail-title');
ok(!!title && title.textContent.indexOf('S1-基线') >= 0, '明细标题含快照名');
const paramRows = nodes.filter(n => n.className && n.className.indexOf('snap-param') === 0);
ok(paramRows.length >= 30, '明细渲染出对比行（' + paramRows.length + '）');
const anchors = nodes.filter(n => n.tagName === 'A');
ok(anchors.length >= 1, '明细渲染出原图链接 <a>');
const link = anchors.find(a => (a.getAttribute('href') || '').indexOf('/api/assets/ast_0001') >= 0);
ok(!!link, '原图链接 href 正确');
if (link) {
  eq(link.getAttribute('target'), '_blank', '原图链接 target=_blank');
  ok((link.getAttribute('rel') || '').indexOf('noopener') >= 0, '原图链接 rel=noopener');
  ok(/查看原图/.test(link.textContent), '原图链接文案');
}
const diffRows = nodes.filter(n => n.className === 'snap-param diff');
ok(diffRows.length > 0, '存在差异行（diff class）');
const diffLabels = diffRows.map(r => (r.children[0] && r.children[0].textContent) || '');
ok(diffLabels.indexOf('材质') >= 0, '材质不同 → 该行标记 diff');

/* 无 doc 时不炸（列表项尚未取详情） */
UI.renderSnapshotDetail({ id: 'snp_2', name: '只有元数据' }, st);
const emptyNodes = wrap.all();
ok(emptyNodes.some(n => /只有元数据/.test(n.textContent)), '无 doc 时仍显示快照名 / 提示');
UI.renderSnapshotDetail(null, st);
ok(wrap.children.length === 1 && /选中快照/.test(wrap.children[0].textContent), '未选中快照 → 空态文案');

/* ---------- renderSnapshots：数据库 SnapshotMeta 形状 ---------- */
const items = [
  { id: 's1', name: '基线', createdAt: '2026-12-08T10:00:00.000Z', thumbUri: '/api/assets/thumb/snap_s1.jpg', summary: { patternCount: 2, textCount: 1 } },
  { id: 's2', name: '另一版', createdAt: '2026-12-08T11:00:00.000Z', thumbUri: null, summary: { patternCount: 1, textCount: 0 } },
];
UI.renderSnapshots(items, 's1');
const list = byId.get('snap-list');
const cards = list.children.filter(c => c.className && c.className.indexOf('snap-card') >= 0);
eq(cards.length, 2, 'renderSnapshots 渲染 2 张卡');
const imgs = list.all().filter(n => n.tagName === 'IMG');
ok(imgs.length === 1 && imgs[0].getAttribute('src') === '/api/assets/thumb/snap_s1.jpg',
  '缩略图取 SnapshotMeta.thumbUri');
ok(list.all().some(n => /基线/.test(n.textContent)), '卡片显示快照名');
ok(list.all().some(n => /图案 2/.test(n.textContent) || /2 图案/.test(n.textContent)), '卡片显示摘要图案数');

/* 名称筛选（#snap-filter 的 input 事件 → 只留匹配项） */
const filterEl = byId.get('snap-filter');
UI.initSnapshotFilter();
filterEl.value = '基线';
filterEl._ev.input();
const cards2 = byId.get('snap-list').children.filter(c => c.className && c.className.indexOf('snap-card') >= 0);
eq(cards2.length, 1, '筛选「基线」→ 1 张卡');
filterEl.value = '';
filterEl._ev.input();
eq(byId.get('snap-list').children.filter(c => c.className && c.className.indexOf('snap-card') >= 0).length, 2,
  '清空筛选 → 恢复 2 张卡');

/* 断言下限哨兵 */
const MIN = 12;
process.on('exit', code => {
  if (pass + fail < MIN) {
    console.error('\n[snapshot-detail] 测试未跑完：仅 ' + (pass + fail) + ' 项断言（下限 ' + MIN + '）');
    process.exitCode = 1;
  } else if (fail) process.exitCode = code || 1;
});

console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
process.exit(fail ? 1 : 0);
