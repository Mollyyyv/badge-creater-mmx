#!/usr/bin/env node
'use strict';
/*
 * test-doc-umd.cjs — 双端同源快照文档（js/snapshot-doc.js）+ 纯 JS SHA-256（js/sha256.js）
 *
 * 为什么需要这个测试：snapshot-doc.js 被浏览器（IIFE 挂 NS.snapshotDoc）与 Node
 * （server/ai/db/doc.js require）**共用同一份源码**。两份运行时任何一处行为漂移（默认值、
 * 白名单、升级规则、摘要算法）都会让「浏览器存下的快照在服务端复算不出同一个 hash」，
 * 表现为快照被静默判成"另一个样子"。所以这里在同一进程里同时装载两个运行时：
 *   · Node 侧：node:crypto 真实 sha256 + require 真实文件（走 module.exports 分支）
 *   · 浏览器侧：vm 注入假 window（走 root.Badge 分支）
 * 并断言两边输出逐字节相同。
 *
 * 运行：node test-doc-umd.cjs
 * 依据：spec-00 §3.1/§3.3/§3.4、spec-02 §2.1–§2.4、spec-04 §2.4
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.error('  \u2717 ' + name);
}

/* ---------- 1. 文件存在（双端共享文件，路径不得挪动） ---------- */
['js/sha256.js', 'js/snapshot-doc.js', 'server/ai/db/doc.js'].forEach(f => {
  ok(fs.existsSync(path.join(ROOT, f)), '双端共享文件存在：' + f);
});

/* ---------- 2. 浏览器桩：vm + 假 window ----------
 * 桩里**故意不提供** require / module / Buffer / TextEncoder / crypto：
 * 这样若 snapshot-doc.js 在浏览器分支偷偷用了 Node 专有能力，两个文件都会直接炸。 */
/* 两个文件必须装进**同一个** window：真实页面里 sha256.js 先挂 NS.sha256，
 * snapshot-doc.js 后挂 NS.snapshotDoc，共用同一个 window.Badge。 */
function loadInBrowser(files) {
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout, clearTimeout,
    Uint8Array, ArrayBuffer, DataView, Math, JSON, Date,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.Badge = {};
  const ctx = vm.createContext(sandbox);
  for (const file of files) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    vm.runInContext(src, ctx, { filename: file, displayErrors: true });
  }
  return sandbox.Badge;
}

let browserBadge = null;
let browserErr = null;
try { browserBadge = loadInBrowser(['js/sha256.js']); } catch (e) { browserErr = e; }
ok(!browserErr, 'js/sha256.js 可在无 require/module 的浏览器桩下执行（' + (browserErr && browserErr.message) + '）');
ok(!!(browserBadge && browserBadge.sha256 && typeof browserBadge.sha256.hex === 'function'),
  '浏览器桩里得到 NS.sha256.hex 函数');
let snapErr = null;
try { browserBadge = loadInBrowser(['js/sha256.js', 'js/snapshot-doc.js']); } catch (e) { snapErr = e; }
ok(!snapErr, 'js/snapshot-doc.js 可在浏览器桩下执行（' + (snapErr && snapErr.message) + '）');

const browserSnap = browserBadge && browserBadge.snapshotDoc;
ok(!!browserSnap && typeof browserSnap.upgradeDoc === 'function', '浏览器桩里得到 NS.snapshotDoc.upgradeDoc');
ok(!!browserSnap && !!browserSnap.VOID, 'NS.snapshotDoc 暴露 VOID');

/* ---------- 3. Node 侧装载（真实 require） ---------- */
let nodeSnap = null;
let nodeErr = null;
try { nodeSnap = require('./server/ai/db/doc.js'); } catch (e) { nodeErr = e; }
ok(!nodeErr, 'server/ai/db/doc.js 可被 Node require（' + (nodeErr && nodeErr.message) + '）');
ok(!!nodeSnap && typeof nodeSnap.upgradeDoc === 'function', 'server/ai/db/doc.js 导出 upgradeDoc（同源唯一实现）');
ok(!!nodeSnap && typeof nodeSnap.docHash === 'function', 'server/ai/db/doc.js 导出 docHash（仓储层依赖）');
ok(!!nodeSnap && nodeSnap.VOID === 2, '两端口径 VOID === 2');

/* ================================================================
 * 4. SHA-256：纯 JS 实现 vs node:crypto（逐字节一致）
 * ================================================================ */
function shaNode(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

/* 200KB SVG 原文：真实图案规模，覆盖多字节字符 + 大量 ASCII 混合 */
function bigSvg() {
  const parts = ['<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2048 2048">\n'];
  let i = 0;
  while (parts.join('').length < 200 * 1024) {
    parts.push(`<path id="p${i}" d="M ${i % 2048} ${(i * 7) % 2048} C ${i % 97} 12.5 ${i % 31} 44.25 88 99 Z" fill="#${((i * 2654435761) >>> 8 & 0xffffff).toString(16).padStart(6, '0')}" stroke-width="1.5"/>\n`);
    if (i % 500 === 0) parts.push('<!-- 线稿素材 · AI 生成 · 龙纹 -->\n');
    i++;
  }
  parts.push('</svg>\n');
  return parts.join('');
}

const CASES = [
  ['空串', ''],
  ['ASCII', 'The quick brown fox jumps over the lazy dog'],
  ['中文', '徽章生成器 · 快照文档 · 图案原文'],
  ['emoji（代理对）', '🎖️徽章✨👉🏽🎉𝄞'],
  ['CRLF', 'a\r\nb\r\n\r\nc\n\\r\\n'],
  ['200KB SVG', bigSvg()],
];

CASES.forEach(([label, input]) => {
  const want = shaNode(input);
  const got = browserBadge && browserBadge.sha256 ? browserBadge.sha256.hex(input) : '<缺失>';
  ok(got === want, 'sha256.hex(' + label + ') 与 node:crypto 逐字节一致（want ' + want.slice(0, 12) + '… got ' + String(got).slice(0, 12) + '…）');
});

/* 中文/emoji 走 UTF-8 而不是 UTF-16：拿 node 的 Buffer 字节数再确认一次系数 */
{
  const s = '中文🎖';
  const wantBytes = Buffer.byteLength(s, 'utf8');
  ok(wantBytes === 10, '测试用例本身的 UTF-8 字节数符合预期（实际 ' + wantBytes + '）');
  ok(browserBadge.sha256.hex(s) === shaNode(s), '多字节混合串（3 中文 + 1 emoji）sha 一致');
}

/* ================================================================
 * 5. createEmptyDoc() 与 defaultState() 逐键对齐
 *
 *    defaultState() 在 js/main.js 的 IIFE 内部，不导出；这里**硬编码**期望值，
 *    每个字段都注明来源行号。js/main.js 改动默认值时本测试会失败 —— 这是有意为之：
 *    默认值漂移必须同步改快照骨架，否则新建空白快照与"首启状态"不是同一份。
 * ================================================================ */
/* gold 预设的四个材质细调字段来自 js/materials.js PRESETS.gold（main.js:14 展开）。 */
const GOLD_SPECULAR = 0.65;      // js/materials.js PRESETS.gold.specular
const GOLD_METALLIC = 0.92;      // js/materials.js PRESETS.gold.metallic
const GOLD_ROUGHNESS = 0.18;     // js/materials.js PRESETS.gold.roughness
const GOLD_SHININESS = 42;       // js/materials.js PRESETS.gold.shininess

const EXPECTED_EMPTY_DOC = {
  docVersion: 2,                                                       // spec-00 §3.1
  mat: { key: 'gold', specular: GOLD_SPECULAR, metallic: GOLD_METALLIC, roughness: GOLD_ROUGHNESS, shininess: GOLD_SHININESS }, // main.js:14
  tex: { type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 },   // main.js:18
  layers: { chamferWidth: 24, chamferHeight: 22, chamferFalloff: 0.35, reliefHeight: 14, reliefSoft: 55, baseHeight: 8, depthScale: 1.2 }, // main.js:19-22
  light: { px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 },  // main.js:23
  base: { enabled: false, shape: 'circle', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] }, // main.js:66-72
  patterns: [],                                                        // main.js:40
  activePatternId: null,                                               // main.js:42
  patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },        // main.js:45
  baseTransform: { x: 0, y: 0, scale: 1.2, rotation: 0 },              // main.js:78
  layerMode: 'pattern',                                                // main.js:80
  baseVisible: true,                                                   // main.js:83
  unlit: false,                                                        // main.js:85
  baseDebug: 0,                                                        // main.js:89
  clipMode: 'solid',                                                   // main.js:76
  lineArt: { enabled: true, boost: 1, relief: 0.35 },                  // main.js:92
  renderMode: 'auto',                                                  // main.js:38
  textLayers: [],                                                      // main.js:96（NS.textLayers.serialize([]) === []）
  textVisible: true,                                                   // main.js:87
  textMatOn: true,                                                     // main.js:108
  textShadow: { on: true, maxDist: 48, alpha: 0.55, color: [0.45, 0.45, 0.45], offsetX: 0, offsetY: 0 }, // main.js:25-33
  lightAnim: { on: false, speedDegPerSec: 36, seconds: 3, fps: 24, elevation: 0 }, // main.js:110
  assets: [],                                                          // spec-02 §2.2
  camera: null,                                                        // spec-02 §2.2
};

/* 顶层键集合必须完全等于 spec-00 §3.1 的 SnapshotDocV2（多一个 = 白名单失守） */
const ALLOWED_TOP_KEYS = ['docVersion', 'mat', 'tex', 'layers', 'light', 'base', 'patterns', 'activePatternId',
  'patternGroupTransform', 'baseTransform', 'layerMode', 'baseVisible', 'unlit', 'baseDebug', 'clipMode',
  'lineArt', 'renderMode', 'textLayers', 'textVisible', 'textMatOn', 'textShadow', 'lightAnim', 'assets', 'camera'];

[['浏览器桩', browserSnap], ['Node', nodeSnap]].forEach(([who, api]) => {
  let doc = null;
  let cErr = null;
  try { doc = api && api.createEmptyDoc ? api.createEmptyDoc() : null; } catch (e) { cErr = e; }
  ok(!!doc && !cErr, who + ' createEmptyDoc() 可调用（' + (cErr && cErr.message) + '）');
  if (!doc) return;
  ok(JSON.stringify(doc) === JSON.stringify(EXPECTED_EMPTY_DOC),
    who + ' createEmptyDoc() 与 defaultState() 投影逐字段相等');
  ok(JSON.stringify(Object.keys(doc).sort()) === JSON.stringify(ALLOWED_TOP_KEYS.slice().sort()),
    who + ' createEmptyDoc() 顶层键集合 = SnapshotDocV2 白名单（实际：' + Object.keys(doc).join(',') + '）');
  ok(JSON.stringify(Object.keys(doc.mat)) === JSON.stringify(['key', 'specular', 'metallic', 'roughness', 'shininess']),
    who + ' doc.mat 只含 5 个白名单字段（不含 PRESETS 的 name/desc/flatStops 等）');
});

/* 必须是深拷贝：连调两次互不影响，否则调用方改 doc 会污染下一次的"默认值" */
{
  const a = nodeSnap && nodeSnap.createEmptyDoc ? nodeSnap.createEmptyDoc() : null;
  if (a) {
    a.tex.density = 99;
    a.light.color[0] = 9;
    a.textShadow.color[1] = 9;
    const b = nodeSnap.createEmptyDoc();
    ok(b.tex.density === 10 && b.light.color[0] === 1 && b.textShadow.color[1] !== 9,
      'createEmptyDoc() 返回深拷贝（修改一份不污染默认值）');
  } else ok(false, 'createEmptyDoc 缺失，无法验证深拷贝');
}

/* ================================================================
 * 6. 双端同输出：同一输入 JSON.stringify 相同
 * ================================================================ */
function sameBoth(label, fn) {
  let a = null, b = null, e1 = null, e2 = null;
  try { a = JSON.stringify(fn(browserSnap)); } catch (e) { e1 = e; }
  try { b = JSON.stringify(fn(nodeSnap)); } catch (e) { e2 = e; }
  ok(!e1 && !e2, label + '：两端都不抛（' + (e1 || e2 || {}).message + '）');
  ok(a === b && a != null, label + '：两端 JSON.stringify 完全相同');
}

const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L10 10Z"/></svg>';
const SVG_B = '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="4"/></svg>';

/* 旧版 captureParams() 的产物（v1）：没有 docVersion、没有三个新字段、fill.color 是状态对象 */
function v1Params() {
  return {
    mat: { key: 'silver', specular: 0.75, metallic: 0.95, roughness: 0.14, shininess: 60 },
    tex: { type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 },
    layers: { chamferWidth: 24, chamferHeight: 22, chamferFalloff: 0.35, reliefHeight: 14, reliefSoft: 55, baseHeight: 8, depthScale: 1.2 },
    light: { px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 },
    base: { enabled: true, shape: 'star', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] },
    patternItems: [{
      id: 'pat-a', name: '龙纹', source: 'ai-generate', svgText: SVG_A, svgSig: 'sig-a',
      renderMode: 'auto', transform: { x: 3, y: 4, scale: 1, rotation: 0 }, visible: true,
      material: 'gold', materialOverride: null, tex: null,
      fill: { color: { mode: 'auto', colors: [[0.1, 0.2, 0.3]] }, fills: { r1: '#AABBCC' }, auto: { sig: 'x' } },
      regions: [{ id: 'r1', v: 1 }],
      aiMeta: { assetId: 'ast_1', generationId: 'gen_1', prompt: '龙', promptUsed: '龙', variantLabel: 'A', provider: 'mock', model: 'mock', size: '1024x1024', detail: 'simple', vectorize: { threshold: 128, auto: true, invert: false, preset: 'line' }, generatedAt: '2026-12-08T00:00:00.000Z' },
      materialMeta: null,
    }, {
      id: 'pat-b', name: '无原文', source: 'local-upload', renderMode: 'auto',
      transform: { x: 0, y: 0, scale: 1, rotation: 0 }, visible: false,
      fill: { color: 'none', fills: {}, auto: null },
    }],
    activePatternId: 'pat-a',
    patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
    baseTransform: { x: 0, y: 0, scale: 1.2, rotation: 0 },
    layerMode: 'pattern', baseVisible: true, unlit: false, baseDebug: 0,
    clipMode: 'inner', lineArt: { enabled: true, boost: 1, relief: 0.35 }, renderMode: 'auto',
    textLayers: [{ id: 'L1', boxes: [{ id: 'b1' }, { id: 'b2' }] }],
    textVisible: true,
    /* 旧版遗留的未知字段：白名单必须把它们丢进 dropped */
    unknownTopLevel: 1,
  };
}

sameBoth('upgradeDoc(v1 快照)', sd => sd.upgradeDoc(v1Params()));
sameBoth('upgradeDoc(createEmptyDoc())', sd => sd.upgradeDoc(sd.createEmptyDoc()));

/* ================================================================
 * 7. upgradeDoc → v1 升级：三个漏采字段按默认值补齐
 * ================================================================ */
{
  const r = nodeSnap ? nodeSnap.upgradeDoc(v1Params()) : null;
  ok(!!r && !!r.doc, 'upgradeDoc(v1) 返回 {doc, warnings, dropped}（实际：' + (r && Object.keys(r).join(',')) + '）');
  if (r && r.doc) {
    const d = r.doc;
    ok(d.docVersion === 2, 'v1 → docVersion 升到 2');
    ok(d.textMatOn === true, 'v1 缺 textMatOn → 补默认值 true');
    ok(JSON.stringify(d.textShadow) === JSON.stringify(EXPECTED_EMPTY_DOC.textShadow),
      'v1 缺 textShadow → 补 defaultState 默认值');
    ok(JSON.stringify(d.lightAnim) === JSON.stringify(EXPECTED_EMPTY_DOC.lightAnim),
      'v1 缺 lightAnim → 补 defaultState 默认值');
    ok(d.mat.key === 'silver' && d.mat.specular === 0.75, 'v1 已有的材质字段原样保留');
    ok(d.clipMode === 'inner', 'v1 已有的 clipMode 原样保留');
    ok(d.base.enabled === true && d.base.shape === 'star', 'v1 base 保留');
    ok(d.patterns.length === 1, 'v1 patternItems → patterns，缺原文的那项被丢弃（' + (d.patterns && d.patterns.length) + ' 项）');
    if (d.patterns.length === 1) {
      const p = d.patterns[0];
      ok(p.id === 'pat-a' && p.name === '龙纹', 'pattern 的 id/name 保留');
      ok(p.svgSha256 === shaNode(SVG_A), 'pattern 缺 svgSha256 → 按 svgText 现算，且等于 node:crypto');
      ok(p.fill.color === null, 'fill.color 状态对象无颜色 → null（不把状态对象塞进 doc）');
      ok(p.fill.fills.r1 === '#aabbcc', 'fill.fills 颜色小写归一');
      ok(p.aiMeta && p.aiMeta.assetId === 'ast_1', 'aiMeta 原样保留（AI 来源追溯）');
      ok(typeof p.matPriorityOverride === 'boolean',
        'matPriorityOverride 归一为布尔（main.js:565 可能写 undefined，JSON 往返会丢键）');
      ok(Array.isArray(p.regions) && p.regions[0].id === 'r1', 'regions 原样保留');
      ok(!('svgText' in p), 'svgText 不进 doc（图案原文另走 patterns 表）');
      ok(!('svgSig' in p), 'svgSig 不搬（由 sha256 取代）');
    }
    ok(r.warnings.length >= 1, '丢弃图案时必须有 warning（实际 ' + r.warnings.length + ' 条）');
    /* 未写 svgSig 等字段名可以不同，但 warning 文案要能定位到图案（spec-00 §3.4 规则③） */
    ok(r.warnings.some(w => /pat-b/.test(w)), '缺原文图案的 warning 点名其 id（实际：' + r.warnings.join(' | ') + '）');
    ok(Array.isArray(r.dropped) && r.dropped.includes('unknownTopLevel'), '未知顶层字段进 dropped（实际：' + JSON.stringify(r.dropped) + '）');
    ok(r.warnings.some(w => /unknownTopLevel/.test(w)), '未知顶层字段同时给 warning');
    ok(Array.isArray(r.dropped), 'dropped 是数组');
    ok(!('patternItems' in d), 'doc 里不残留 patternItems');
    ok(!('unknownTopLevel' in d), 'doc 里不残留未知字段');
  }
}

/* docVersion > 2 → 抛中文错误 */
{
  let threw = null;
  try { nodeSnap.upgradeDoc(Object.assign(v1Params(), { docVersion: 3 })); } catch (e) { threw = e; }
  ok(!!threw, 'docVersion > 2 抛错');
  ok(!!threw && /版本/.test(threw.message) && /[\u4e00-\u9fa5]/.test(threw.message),
    'docVersion > 2 的报错是清晰中文（实际："' + (threw && threw.message) + '"）');
}

/* 材质 key 白名单：不在表内回落 gold + warning */
{
  const p = v1Params();
  p.mat.key = 'unobtanium';
  const r = nodeSnap.upgradeDoc(p);
  ok(r.doc.mat.key === 'gold', '非法材质 key → 回落 gold');
  ok(r.warnings.some(w => /unobtanium/.test(w)), '非法材质 key 有 warning 点名原值');
}

/* v2 直通：docVersion=2 的合法 doc 升级后与原 doc 深比较相等（往返稳定） */
{
  const empty = nodeSnap.createEmptyDoc();
  const r1 = nodeSnap.upgradeDoc(empty);
  ok(JSON.stringify(r1.doc) === JSON.stringify(empty), 'v2 doc 过 upgradeDoc 后往返深比较相等');
  ok(r1.warnings.length === 0, '合法 v2 doc 无 warning（实际：' + r1.warnings.join(' | ') + '）');
  const r2 = nodeSnap.upgradeDoc(r1.doc);
  ok(nodeSnap.docHash(JSON.stringify(r1.doc)) === nodeSnap.docHash(JSON.stringify(r2.doc)),
    '二次 upgradeDoc 不改 doc_hash（幂等）');
}

/* 非法输入不能炸（服务端会把用户导入的任意 JSON 喂进来） */
[null, undefined, 42, 'xx', [], {}].forEach((bad, i) => {
  let threw = null, r = null;
  try { r = nodeSnap.upgradeDoc(bad); } catch (e) { threw = e; }
  ok(!threw && r && r.doc && r.doc.docVersion === 2, 'upgradeDoc(非法输入 #' + i + ') 不抛且回落到空 doc');
});

/* ================================================================
 * 8. normalizeFillColor 6 类输入（spec-02 §2.3）
 * ================================================================ */
{
  const n = v => nodeSnap.normalizeFillColor(v);
  ok(n('none') === 'none', 'fill.color 类1："none" → "none"');
  ok(n('#AABBCC') === '#aabbcc', 'fill.color 类2："#AABBCC" → 小写');
  ok(n('#abc') === null, 'fill.color：#abc 三位简写不合法 → null');
  ok(n({ color: '#00FF88' }) === '#00ff88', 'fill.color 类3：对象有字符串 color → 递归归一');
  ok(n({ color: { color: '#112233' } }) === '#112233', 'fill.color 类3：递归两层仍可取');
  ok(n({ mode: 'none' }) === 'none', 'fill.color 类4：对象 mode="none" → "none"');
  ok(n({ mode: 'solid', rgb: [0.5, 0.38, 0.84] }) === '#8061d6',
    'fill.color 类5：状态对象取 RGB → rgbToHex 同算法（实际 ' + n({ mode: 'solid', rgb: [0.5, 0.38, 0.84] }) + '）');
  ok(n({ rgb: [1, 1, 1] }) === '#ffffff', 'fill.color 类5：纯白 RGB → #ffffff');
  ok(n(null) === null, 'fill.color 类6：null → null');
  ok(n(undefined) === null, 'fill.color 类6：undefined → null');
  ok(n({}) === null, 'fill.color 类6：空对象取不到颜色 → null');
  ok(n({ mode: 'auto' }) === null, 'fill.color 类6：mode=auto 无颜色 → null（跟随自动配色）');
  ok(n(123) === null, 'fill.color 类6：数字 → null');
  /* 与 NS.ui.rgbToHex 同算法（ui.js:138） */
  const rgbToHex = rgb => '#' + [0, 1, 2].map(k => Math.round(rgb[k] * 255).toString(16).padStart(2, '0')).join('');
  let agree = true;
  for (let k = 0; k < 64; k++) {
    const rgb = [Math.random(), Math.random(), Math.random()];
    if (n({ rgb }) !== rgbToHex(rgb)) { agree = false; break; }
  }
  ok(agree, 'fill.color RGB 分支与 ui.rgbToHex 算法一致（随机 64 组）');
}

/* ================================================================
 * 9. collectAssets 去重 + role
 * ================================================================ */
{
  const doc = nodeSnap.createEmptyDoc();
  doc.patterns = [
    { id: 'p1', aiMeta: { assetId: 'ast_1' } },
    { id: 'p2', aiMeta: { assetId: 'ast_1' } },
    { id: 'p3', aiMeta: null },
    { id: 'p4' },
  ];
  doc.textLayers = [
    { id: 'L1', boxes: [{ id: 'b1', content: '你好 <img src="blob:x" data-asset="ast_2"> 世界' }] },
    { id: 'L2', boxes: [{ id: 'b2', content: '<img data-asset=\'ast_2\'><img data-asset="ast_3">' }] },
  ];
  const list = nodeSnap.collectAssets(doc);
  const key = a => a.assetId + '|' + a.role;
  const sorted = list.map(key).sort();
  ok(JSON.stringify(sorted) === JSON.stringify(['ast_1|pattern-source', 'ast_2|text-image', 'ast_3|text-image']),
    'collectAssets 去重并标 role（实际：' + sorted.join(',') + '）');
  ok(list.length === new Set(list.map(key)).size, 'collectAssets 无重复项');

  /* 同一个 asset 同时出现在图案与文本里 → 两条不同 role，不能被合成一条 */
  doc.textLayers = [{ id: 'L', boxes: [{ id: 'b', content: '<img data-asset="ast_1">' }] }];
  const both = nodeSnap.collectAssets(doc).map(key).sort();
  ok(both.includes('ast_1|pattern-source') && both.includes('ast_1|text-image'),
    '同一 assetId 在不同 role 下各保留一条');

  /* 形状容错：没有 patterns / textLayers 的 doc */
  ok(JSON.stringify(nodeSnap.collectAssets({})) === '[]', 'collectAssets(空对象) → []');
  ok(JSON.stringify(nodeSnap.collectAssets(null)) === '[]', 'collectAssets(null) → []');
  /* 非法 assetId（带引号/尖括号）不得被收进来 */
  const dirty = nodeSnap.createEmptyDoc();
  dirty.textLayers = [{ id: 'L', boxes: [{ id: 'b', content: '<img data-asset="">' }] }];
  ok(nodeSnap.collectAssets(dirty).length === 0, '空 data-asset 不收集');
}

/* ================================================================
 * 10. summarize（spec-02 §2.4）
 * ================================================================ */
{
  const doc = nodeSnap.createEmptyDoc();
  doc.mat.key = 'silver';
  doc.base.enabled = true;
  doc.base.shape = 'star';
  doc.clipMode = 'inner';
  doc.patterns = [{ id: 'p1', svgSha256: shaNode(SVG_A) }, { id: 'p2', svgSha256: shaNode(SVG_B) }];
  doc.textLayers = [{ id: 'L1', boxes: [{ id: 'a' }, { id: 'b' }] }, { id: 'L2', boxes: [{ id: 'c' }] }, { id: 'L3' }];
  const s = nodeSnap.summarize(doc);
  ok(s.materialKey === 'silver', 'summarize.materialKey = doc.mat.key');
  ok(s.baseShape === 'star', 'summarize.baseShape = base.shape（enabled 时）');
  ok(s.clipMode === 'inner', 'summarize.clipMode = doc.clipMode');
  ok(s.patternCount === 2, 'summarize.patternCount = patterns.length');
  ok(s.textCount === 3, 'summarize.textCount = textLayers.length');
  ok(s.boxCount === 3, 'summarize.boxCount = Σ textLayers[].boxes.length（实际 ' + s.boxCount + '）');
  ok(s.sizeBytes === Buffer.byteLength(JSON.stringify(doc), 'utf8'),
    'summarize.sizeBytes = UTF-8 字节数（中文按 3 字节，不是字符数）');

  doc.base.enabled = false;
  ok(nodeSnap.summarize(doc).baseShape === 'off', 'base 未启用 → baseShape = "off"');

  /* 与 P0-2 服务端旧实现口径一致（仓储层 summary_json 列不可变） */
  ok(JSON.stringify(Object.keys(s)) === JSON.stringify(['materialKey', 'baseShape', 'clipMode', 'patternCount', 'textCount', 'boxCount', 'sizeBytes']),
    'summarize 键集合 = SnapshotMeta.summary 七字段');
  ok(nodeSnap.summarize(null).patternCount === 0, 'summarize(null) 宽容返回零值');
}

/* ================================================================
 * 11. docHash：Node crypto 与浏览器 NS.sha256 一致
 * ================================================================ */
{
  const r = nodeSnap.upgradeDoc(v1Params());
  const json = JSON.stringify(r.doc);
  const nodeHash = nodeSnap.docHash(json);
  const browserHash = browserBadge.sha256.hex(json);
  ok(nodeHash === shaNode(json), 'docHash 与 node:crypto 一致');
  ok(nodeHash === browserHash, 'docHash（Node）=== NS.sha256.hex（浏览器）：同 doc_json 同 hash');
  ok(/^[0-9a-f]{64}$/.test(nodeHash), 'docHash 输出 64 位小写 hex');
  let threw = null;
  try { nodeSnap.docHash(123); } catch (e) { threw = e; }
  ok(!!threw && threw.code === 10002, 'docHash 非字符串抛 code=10002（仓储层 4xx 契约）');
  /* 大文档（200KB 级）也一致：模拟 20 图案满栈 */
  const bigDoc = nodeSnap.createEmptyDoc();
  bigDoc.patterns = Array.from({ length: 20 }, (_, i) => ({ id: 'p' + i, svgSha256: shaNode(SVG_A + i), name: '图案' + i }));
  const bigJson = JSON.stringify(bigDoc);
  ok(nodeSnap.docHash(bigJson) === browserBadge.sha256.hex(bigJson), '大 doc_json 的 docHash 双端一致');
}

/* ================================================================
 * 12. HISTORY_KEYS（spec-02 §2.1：进撤销栈的字段子集）
 * ================================================================ */
{
  const k = nodeSnap.HISTORY_KEYS;
  ok(Array.isArray(k) && k.length > 0, 'HISTORY_KEYS 是非空数组');
  ok(k.every(x => ALLOWED_TOP_KEYS.includes(x)), 'HISTORY_KEYS 每项都是 doc 顶层键（不得出现 patternItems 等旧名）');
  ok(!k.includes('docVersion') && !k.includes('camera') && !k.includes('assets'),
    'HISTORY_KEYS 不含非用户操作字段（docVersion/camera/assets）');
  ok(JSON.stringify(k) === JSON.stringify(browserSnap.HISTORY_KEYS), 'HISTORY_KEYS 双端相同');
}

/* ================================================================
 * 13. 源码风格哨兵
 * ================================================================ */
{
  const shaSrc = fs.readFileSync(path.join(ROOT, 'js/sha256.js'), 'utf8');
  /* 只查代码，不查注释（注释里会写"为什么不用 crypto.subtle"） */
  const shaCode = shaSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  ok(!/crypto\.subtle/.test(shaCode), 'js/sha256.js 不使用 crypto.subtle（file:// 下不可用）');
  ok(!/require\(/.test(shaSrc), 'js/sha256.js 不 require 任何东西（纯浏览器实现）');
  const docSrc = fs.readFileSync(path.join(ROOT, 'js/snapshot-doc.js'), 'utf8');
  ok(/双端共享文件/.test(docSrc), 'js/snapshot-doc.js 文件头注明「双端共享文件，不得移动」');
  /* UMD 形态与 js/ai-repeat.js 同款：往 root（window / globalThis）上挂，不碰 CommonJS module。
   * 导出语句接受 `NS.snapshotDoc = API`（= root.Badge.snapshotDoc，仓库统一的 NS.<name> 形态，
   * test-boot-diagnostics 靠它静态核对导出名）或历史写法 `Badge.snapshotDoc = API`。 */
  ok(/typeof window !== 'undefined' \? window :/.test(docSrc) && /(?:Badge|NS)\.snapshotDoc = API/.test(docSrc),
    'js/snapshot-doc.js 用 UMD 薄壳导出（浏览器挂 NS.snapshotDoc / Node 挂 globalThis.Badge）');
  ok(!/\bBuffer\b/.test(docSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')),
    'js/snapshot-doc.js 运行期不依赖 Buffer（浏览器没有）');
  const reexport = fs.readFileSync(path.join(ROOT, 'server/ai/db/doc.js'), 'utf8');
  /* 本文件在 server/ai/db/，共享文件在仓库根 js/ → 字面量相对路径必须上溯 3 层。
   * （brief 的 '../../js/snapshot-doc.js' 只到 server/js/，解析不到仓库根的 js/。） */
  ok(/const SHARED = path\.join\(REPO_ROOT,\s*'js',\s*'snapshot-doc\.js'\)/.test(reexport),
    'server/ai/db/doc.js 按仓库根定位共享文件 js/snapshot-doc.js（不依赖 cwd）');
  ok(/module\.exports\s*=\s*badge\.snapshotDoc\s*;/.test(reexport),
    'server/ai/db/doc.js 把共享实现的导出原样转出（module.exports = badge.snapshotDoc）');
  ok(/require\('crypto'\)|sha256/.test(reexport), 'server/ai/db/doc.js 装载前先注入 NS.sha256');
}

/* ---------- 结果 ---------- */
console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) {
  fails.forEach(f => console.error('  - ' + f));
  process.exit(1);
}
