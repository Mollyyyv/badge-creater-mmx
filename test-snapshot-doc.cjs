#!/usr/bin/env node
'use strict';
/*
 * test-snapshot-doc.cjs — SnapshotDocV2 完整性 / 归一 / 往返（P1 快照完善）
 *
 * 覆盖（spec-02 §2 / §3 / §7.1）：
 *   A createEmptyDoc 字段与 defaultState() 对齐（逐键）
 *   B upgradeDoc v1→v2：补 textMatOn/textShadow/lightAnim、svgSha256、未知字段
 *   C fill.color 归一（6 类输入）
 *   D 图案原文缺失 / 超 20 项 / 文本层 >50 的降级
 *   E save→upgrade→JSON 往返逐字节相等（无渲染替代验收，见 spec-00 §6.2）
 *   F summarize / collectAssets / docHash
 *   G 静态契约：captureProjectDoc / restoreProjectDoc 不再有 matches 快速路径、
 *     renderer.captureThumbnailAs、index.html 脚本顺序、ui.buildSnapshotRows 读 p.patterns[i].aiMeta
 *
 * 运行：node --no-warnings test-snapshot-doc.cjs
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
const deep = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m);

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

/* ---------- 浏览器桩装载 snapshot-doc.js ---------- */
function loadBrowser(files) {
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout, clearTimeout,
    Uint8Array, ArrayBuffer, DataView, Math, JSON, Date, Number, String, Array, Object, Error,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.Badge = {};
  const ctx = vm.createContext(sandbox);
  for (const f of files) vm.runInContext(read(f), ctx, { filename: f, displayErrors: true });
  return sandbox.Badge;
}

const Badge = loadBrowser(['js/sha256.js', 'js/snapshot-doc.js']);
const SD = Badge.snapshotDoc;
ok(!!SD && typeof SD.upgradeDoc === 'function', 'A0 NS.snapshotDoc 可用');
ok(!!SD && typeof SD.createEmptyDoc === 'function', 'A0 NS.snapshotDoc.createEmptyDoc 可用');
const sha = s => Badge.sha256.hex(s);

/* ================================================================
 * A. createEmptyDoc 逐字段（与 main.js defaultState() 的对齐由这里锁定）
 * ================================================================ */
const empty = SD.createEmptyDoc();
eq(empty.docVersion, 2, 'A1 docVersion=2');
deep(Object.keys(empty).sort(), [
  'activePatternId', 'assets', 'base', 'baseDebug', 'baseTransform', 'baseVisible', 'camera', 'clipMode',
  'docVersion', 'layerMode', 'layers', 'light', 'lightAnim', 'lineArt', 'mat', 'patternGroupTransform',
  'patterns', 'renderMode', 'textLayers', 'textMatOn', 'textShadow', 'textVisible', 'tex', 'unlit',
].sort(), 'A2 顶层字段集合精确');
deep(empty.mat, { key: 'gold', specular: 0.65, metallic: 0.92, roughness: 0.18, shininess: 42 }, 'A3 mat 默认 = PRESETS.gold + key');
deep(empty.tex, { type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 }, 'A4 tex 7 字段默认');
deep(empty.layers, {
  chamferWidth: 24, chamferHeight: 22, chamferFalloff: 0.35,
  reliefHeight: 14, reliefSoft: 55, baseHeight: 8, depthScale: 1.2,
}, 'A5 layers 7 字段默认');
deep(empty.light, { px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 }, 'A6 light 默认');
deep(empty.base, { enabled: false, shape: 'circle', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] }, 'A7 base 默认');
eq(empty.activePatternId, null, 'A8 activePatternId=null');
deep(empty.patternGroupTransform, { x: 0, y: 0, scale: 1, rotation: 0 }, 'A9 patternGroupTransform 默认');
deep(empty.baseTransform, { x: 0, y: 0, scale: 1.2, rotation: 0 }, 'A10 baseTransform 默认（scale 1.2）');
eq(empty.layerMode, 'pattern', 'A11 layerMode 默认');
eq(empty.baseVisible, true, 'A12 baseVisible 默认');
eq(empty.unlit, false, 'A13 unlit 默认');
eq(empty.baseDebug, 0, 'A14 baseDebug 默认 0');
eq(empty.clipMode, 'solid', 'A15 clipMode 默认');
deep(empty.lineArt, { enabled: true, boost: 1, relief: 0.35 }, 'A16 lineArt 默认');
eq(empty.renderMode, 'auto', 'A17 renderMode 默认');
deep(empty.textLayers, [], 'A18 textLayers 默认 []');
eq(empty.textVisible, true, 'A19 textVisible 默认');
/* S1：现状抓不到的三项 —— 必须存在且默认值正确 */
eq(empty.textMatOn, true, 'A20 textMatOn 默认 true（S1 新增）');
deep(empty.textShadow, {
  on: true, maxDist: 48, alpha: 0.55, color: [0.45, 0.45, 0.45], offsetX: 0, offsetY: 0,
}, 'A21 textShadow 默认（S1 新增）');
deep(empty.lightAnim, { on: false, speedDegPerSec: 36, seconds: 3, fps: 24, elevation: 0 }, 'A22 lightAnim 默认（S1 新增）');
deep(empty.assets, [], 'A23 assets 默认 []');
eq(empty.camera, null, 'A24 camera 默认 null');

/* ================================================================
 * B. upgradeDoc：v1 → v2
 * ================================================================ */
const svgA = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2048 2048"><path d="M0 0L9 9Z" fill="#111"/></svg>';
const svgB = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2048 2048"><circle cx="9" cy="9" r="8" fill="#222"/></svg>';
const v1 = {
  mat: { key: 'gold', specular: 0.7, metallic: 0.9, roughness: 0.2, shininess: 40 },
  tex: { type: 2, scope: 1, density: 8, depth: 3, blur: 0.4, angle: 45, falloff: 0.6 },
  layers: { chamferWidth: 20, chamferHeight: 18, chamferFalloff: 0.3, reliefHeight: 10, reliefSoft: 50, baseHeight: 6, depthScale: 1.1 },
  light: { px: -0.2, py: -0.3, intensity: 1.1, color: [1, 0.9, 0.8], ambient: 0.3, fill: 0.4 },
  base: { enabled: true, shape: 'hexagon', borderWidth: 40, borderMaterial: 'silver', fillColor: [0.1, 0.2, 0.3] },
  patternItems: [
    {
      id: 'pat-a', name: 'A.svg', source: 'local-upload', svgText: svgA, svgSig: 'deadbeef',
      renderMode: 'solid', transform: { x: 1, y: 2, scale: 1.3, rotation: 15 }, visible: true,
      material: 'silver', materialOverride: { metallic: 0.5 }, tex: null, matPriorityOverride: true,
      fill: { color: { mode: 'solid', color: '#ABCDEF' }, fills: { 1: { rgb: [0.1, 0.2, 0.3] } }, auto: { sig: 'x' } },
      regions: [{ id: 1, name: 'r1', colorOverride: '#112233' }],
      aiMeta: {
        assetId: 'ast_1', generationId: 'gen_1', prompt: '书本', promptUsed: '【主体】书本',
        variantLabel: '基准版', provider: 'mock', model: 'mock-1', size: '1024x1024', detail: 'simple',
        generatedAt: '2026-12-08T10:00:00.000Z', vectorize: { threshold: 140, auto: false, invert: true, preset: 'bold' },
      },
    },
    { id: 'pat-b', name: 'B.svg', source: 'local-upload', svgText: svgB },
  ],
  activePatternId: 'pat-b',
  patternGroupTransform: { x: 3, y: 4, scale: 0.9, rotation: 5 },
  baseTransform: { x: 0, y: 0, scale: 1.4, rotation: 10 },
  layerMode: 'base', baseVisible: false, unlit: true, baseDebug: 2, clipMode: 'inner',
  lineArt: { enabled: false, boost: 2, relief: 0.5 }, renderMode: 'stroke',
  textLayers: [{ id: 'tl-1', name: '文本', boxes: [{ id: 'b1', content: '徽章 <img data-asset="ast_9">' }] }],
  textVisible: false,
  /* 三项漏采字段缺失 → 应补默认 */
};

const up1 = SD.upgradeDoc(v1);
const d1 = up1.doc;
eq(d1.docVersion, 2, 'B1 v1 无 docVersion → 升为 2');
eq(d1.textMatOn, true, 'B2 v1 缺 textMatOn → 默认 true');
deep(d1.textShadow, empty.textShadow, 'B3 v1 缺 textShadow → 默认值');
deep(d1.lightAnim, empty.lightAnim, 'B4 v1 缺 lightAnim → 默认值');
eq(d1.patterns.length, 2, 'B5 legacy patternItems 别名升级为 patterns');
eq(d1.patterns[0].svgSha256, sha(svgA), 'B6 svgSha256 = sha256(svgText)');
eq((d1.patterns[1].svgSha256 || '').length, 64, 'B7 64 位小写 hex');
ok(/^[0-9a-f]{64}$/.test(d1.patterns[1].svgSha256), 'B8 svgSha256 格式 64 hex');
eq(d1.patterns[0].fill.color, '#abcdef', 'B9 fill.color 状态对象 → 小写 hex');
eq(d1.patterns[0].fill.fills['1'], '#1a334d', 'B10 fill.fills 逐值归一');
eq(d1.patterns[0].material, 'silver', 'B11 material 合法保留');
eq(d1.patterns[0].matPriorityOverride, true, 'B12 matPriorityOverride 保留');
eq(d1.patterns[1].matPriorityOverride, false, 'B13 缺失 matPriorityOverride → false（旧值 undefined 不再进 doc）');
eq(d1.patterns[0].regions.length, 1, 'B14 regions 原样保留');
eq(d1.patterns[0].aiMeta.assetId, 'ast_1', 'B15 aiMeta 白名单保留');
eq(d1.patterns[0].aiMeta.vectorize.threshold, 140, 'B16 aiMeta.vectorize 保留');
eq(d1.activePatternId, 'pat-b', 'B17 activePatternId 合法保留');
eq(d1.clipMode, 'inner', 'B18 枚举合法值保留');
eq(d1.textVisible, false, 'B19 textVisible 保留');
eq(d1.base.shape, 'hexagon', 'B20 base.shape 保留');
eq(d1.base.borderMaterial, 'silver', 'B21 borderMaterial 保留');
deep(d1.assets, [
  { assetId: 'ast_1', role: 'pattern-source' },
  { assetId: 'ast_9', role: 'text-image' },
], 'B22 assets 从 aiMeta + data-asset 汇总');

/* 未知字段 / 非法值 */
const up2 = SD.upgradeDoc({
  docVersion: 2, mat: { key: 'unobtanium' }, clipMode: 'nope', layerMode: 'nope',
  renderMode: 'nope', baseDebug: 9, patterns: [], textLayers: 'bad', mystery: 1,
});
ok(up2.warnings.some(w => /材质 key/.test(w)), 'B23 非法材质 key → warning');
eq(up2.doc.mat.key, 'gold', 'B24 非法材质 key → 回落 gold');
eq(up2.doc.clipMode, 'solid', 'B25 非法 clipMode → solid');
eq(up2.doc.layerMode, 'pattern', 'B26 非法 layerMode → pattern');
eq(up2.doc.baseDebug, 0, 'B27 非法 baseDebug → 0');
ok(up2.dropped.indexOf('mystery') >= 0, 'B28 未知顶层字段 → dropped');
ok(up2.warnings.some(w => /textLayers/.test(w)), 'B29 非数组 textLayers → warning');
deep(up2.doc.textLayers, [], 'B30 非数组 textLayers → []');

/* 缺原文的图案丢弃 */
const up3 = SD.upgradeDoc({ patterns: [{ id: 'pat-x', name: 'x' }, { id: 'pat-y', svgText: svgA }] });
eq(up3.doc.patterns.length, 1, 'B31 无 svgText 的图案被丢弃');
ok(up3.dropped.some(d => /^patterns\[0\]/.test(d)), 'B32 丢弃位置进 dropped');
ok(up3.warnings.some(w => /缺原文/.test(w)), 'B33 缺原文 → warning');

/* 图案 21 项：不静默丢，warn */
const many = { patterns: [] };
for (let i = 0; i < 21; i++) many.patterns.push({ id: 'p' + i, svgText: svgA + '<!--' + i + '-->' });
const up4 = SD.upgradeDoc(many);
eq(up4.doc.patterns.length, 21, 'B34 upgradeDoc 不擅自丢超限图案（由保存方拒绝）');
ok(up4.warnings.some(w => /超过上限 20/.test(w)), 'B35 图案 >20 → warning');

/* 文本层 51 层截断 */
const lots = [];
for (let i = 0; i < 51; i++) lots.push({ id: 'l' + i });
const up5 = SD.upgradeDoc({ textLayers: lots });
eq(up5.doc.textLayers.length, 50, 'B36 textLayers 51 → 截断为 50');
ok(up5.warnings.some(w => /文本层超过 50/.test(w)), 'B37 截断 → warning');

/* docVersion > 2 拒绝 */
let verErr = null;
try { SD.upgradeDoc({ docVersion: 3 }); } catch (e) { verErr = e; }
ok(!!verErr && verErr.code === 10008, 'B38 docVersion=3 → 抛 code 10008');
ok(!!verErr && /升级客户端/.test(verErr.message), 'B39 错误文案提示升级客户端');

/* ---------- B40–B45：不再静默丢字段（评审 Minor） ---------- */
{
  const up6 = SD.upgradeDoc({
    patterns: [{
      id: 'pat-warn', svgText: svgA,
      fill: { color: null, fills: { r1: 'not-a-color', r2: '#112233' } },
      regions: 'nope',
    }],
    textLayers: [{ id: 'tl-ok' }, 'bad-layer', 42],
  });
  ok(up6.warnings.some(w => /fill\.fills\.r1/.test(w)), 'B40 取不到颜色的 fill.fills 项 → warning（不再静默丢）');
  eq(up6.doc.patterns[0].fill.fills.r2, '#112233', 'B40 合法 fill.fills 项照常保留');
  ok(!('r1' in up6.doc.patterns[0].fill.fills), 'B40 非法 fill.fills 项不写进 doc');
  ok(up6.warnings.some(w => /regions 不是数组/.test(w)), 'B41 非数组 regions → warning');
  eq(up6.doc.patterns[0].regions, null, 'B41 非数组 regions → null');
  ok(up6.warnings.some(w => /文本层第 2 项不是对象/.test(w)), 'B42 非对象 textLayers 项 → warning');
  ok(up6.warnings.some(w => /文本层第 3 项不是对象/.test(w)), 'B42 每一项都留痕（第 3 项）');
  eq(up6.doc.textLayers.length, 1, 'B42 非对象 textLayers 项被丢弃，只有合法项');
  ok(up6.dropped.indexOf('textLayers[1]') >= 0, 'B43 丢弃位置进 dropped');
}
{
  const up7 = SD.upgradeDoc({ renderMode: 'nope' });
  ok(up7.warnings.some(w => /renderMode 非法/.test(w)), 'B44 顶层 renderMode 非法 → warning（不再照单全收）');
  eq(up7.doc.renderMode, 'auto', 'B45 非法 renderMode → 回落 auto');
  const up8 = SD.upgradeDoc({ renderMode: 'stroke' });
  eq(up8.doc.renderMode, 'stroke', 'B45 合法 renderMode 保留');
  ok(!up8.warnings.some(w => /renderMode 非法/.test(w)), 'B45 合法值不产生 warning');
}

/* ---------- B46：regions 的丢弃不许冒充「图案缺原文」 ----------
 * main.js 保存前预校验用 /^patterns\[/ 判定「有图案缺原文 → 拒绝保存」。
 * regions 被丢弃（非数组 / 项不是对象）只是静默降级，文档本来就能存；
 * 若它也被写成 patterns[i]… 前缀，导入旧文档时会被误判成缺原文而拒存（I3-M2）。
 * 守护：把 regions 的丢弃改成 'patterns[i]…' 形式（或把主判断改回宽松前缀），下面立刻红。 */
{
  const up9 = SD.upgradeDoc({
    patterns: [{ id: 'pat-reg', svgText: svgA, regions: [null, 42, { id: 'r-ok' }] }],
  });
  ok(up9.warnings.some(w => /regions\[0\] 不是对象/.test(w)), 'B46 regions 非法项仍留痕 warning');
  eq(up9.doc.patterns[0].regions.length, 1, 'B46 regions 只保留合法项');
  const droppedRegions = up9.dropped.filter(d => /regions/.test(String(d)));
  ok(droppedRegions.length >= 1, 'B46 regions 丢弃位置仍进 dropped（警告可读）');
  ok(droppedRegions.every(d => /^patterns\[\d+\]\.regions(\[\d+\])?$/.test(String(d))),
    'B46 regions 的 dropped 位置写成 patterns[i].regions… 形态');
  ok(droppedRegions.every(d => !/^patterns\[\d+\]$/.test(String(d)) && !/缺原文/.test(String(d))),
    'B46 regions 的 dropped 不带「缺原文」标记（不会被当成缺原文）');
  /* 真缺原文的丢弃位置必须保留可识别形态（靠它拒存） */
  const up10 = SD.upgradeDoc({ patterns: [{ id: 'pat-nosrc', name: 'x.svg' }] });
  ok(up10.dropped.indexOf('patterns[0]') >= 0, 'B46 真缺原文仍在 dropped 里留下 patterns[0]（拒存依据）');
  ok(!up10.dropped.some(d => /regions/.test(String(d))), 'B46 真缺原文不产生 regions 丢弃项');
  /* 带 hash 但 regions 全坏 → 文档照样升级成功、图案还在 */
  const up11 = SD.upgradeDoc({ patterns: [{ id: 'pat-reg2', svgText: svgA, regions: 'nope' }] });
  eq(up11.doc.patterns.length, 1, 'B46 regions 坏掉不影响图案入档');
  eq(up11.doc.patterns[0].svgSha256, sha(svgA), 'B46 regions 坏掉时原文摘要照常写入');
}

/* ================================================================
 * C. normalizeFillColor：spec-02 §2.3 的 6 类输入
 * ================================================================ */
const N = SD.normalizeFillColor;
eq(N('#A1B2C3'), '#a1b2c3', 'C1 字符串 hex → 小写');
eq(N('  #0a0B0c '), '#0a0b0c', 'C2 前后空白 + 大小写归一');
eq(N('none'), 'none', 'C3 none 字符串');
eq(N({ color: '#112233' }), '#112233', 'C4 状态对象取 .color');
eq(N({ color: { color: '#010203' } }), '#010203', 'C5 递归取嵌套 color');
eq(N({ mode: 'none' }), 'none', 'C6 状态对象 mode=none');
eq(N({ rgb: [1, 0.5, 0] }), '#ff8000', 'C7 rgb 数组 → hex（Math.round）');
eq(N([0.2, 0.4, 0.6]), null, 'C8 纯数组不是对象 → null');
eq(N(null), null, 'C9 null → null（跟随自动配色）');
eq(N(12345), null, 'C10 数字 → null');
eq(N({ foo: 'bar' }), null, 'C11 无颜色对象 → null');
const selfRef = { color: null };
selfRef.color = selfRef;
eq(N(selfRef), null, 'C12 自引用对象不爆栈，返回 null');
eq(N('garbage'), null, 'C13 非法字符串 → null');
eq(SD.normalizeFillColor('#ffffff'), '#ffffff', 'C14 纯白保留');
eq(SD.normalizeFillColor('#000000'), '#000000', 'C15 纯黑保留');

/* ================================================================
 * E. 往返：upgradeDoc(upgradeDoc(x)) 与 upgradeDoc(x) 逐字节相等
 * ================================================================ */
const once = SD.upgradeDoc(v1).doc;
const s1 = JSON.stringify(once);
const twice = SD.upgradeDoc(JSON.parse(s1)).doc;
const s2 = JSON.stringify(twice);
ok(s1 === s2, 'E1 doc → JSON → upgradeDoc → 逐字节相等（无渲染替代验收）');
deep(twice, once, 'E2 深比较相等');
/* 再走一遍：不改字段 */
const s3 = JSON.stringify(SD.upgradeDoc(twice).doc);
ok(s3 === s1, 'E3 第三次升级仍逐字节相等（幂等）');
/* 关键字段都在 JSON 里 */
ok(s1.indexOf('"textMatOn":true') >= 0, 'E4 往返 JSON 含 textMatOn');
ok(s1.indexOf('"textShadow"') >= 0 && s1.indexOf('"lightAnim"') >= 0, 'E5 往返 JSON 含 textShadow/lightAnim');
ok(s1.indexOf('"svgSha256":"' + sha(svgA)) >= 0, 'E6 往返 JSON 含 patterns[].svgSha256');

/* ================================================================
 * F. summarize / collectAssets / docHash
 * ================================================================ */
const sumDoc = SD.upgradeDoc(v1).doc;
const sum1 = SD.summarize(sumDoc);
eq(sum1.materialKey, 'gold', 'F1 summarize.materialKey');
eq(sum1.baseShape, 'hexagon', 'F2 summarize.baseShape（启用）');
eq(sum1.clipMode, 'inner', 'F3 summarize.clipMode');
eq(sum1.patternCount, 2, 'F4 summarize.patternCount');
eq(sum1.textCount, 1, 'F5 summarize.textCount');
eq(sum1.boxCount, 1, 'F6 summarize.boxCount');
eq(sum1.sizeBytes, Buffer.byteLength(JSON.stringify(sumDoc), 'utf8'), 'F7 sizeBytes = UTF-8 字节数');
const sumOff = SD.summarize({ base: { enabled: false, shape: 'hexagon' } });
eq(sumOff.baseShape, 'off', 'F8 base 关闭 → baseShape=off');
deep(SD.summarize({}), {
  materialKey: '', baseShape: 'off', clipMode: 'none', patternCount: 0, textCount: 0, boxCount: 0,
  sizeBytes: Buffer.byteLength('{}', 'utf8'),
}, 'F9 summarize 空对象不炸');

eq(SD.collectAssets(sumDoc).length, 2, 'F10 collectAssets 去重后 2 条');
eq(SD.collectAssets({ patterns: [{ aiMeta: { assetId: 'bad id!' } }] }).length, 0, 'F11 非法 assetId 不收');

const h1 = SD.docHash('{"a":1}');
eq(h1.length, 64, 'F12 docHash 64 hex');
ok(/^[0-9a-f]{64}$/.test(h1), 'F13 docHash 小写');
eq(SD.docHash('{"a":1}'), h1, 'F14 docHash 确定性');
ok(SD.docHash('{"a":2}') !== h1, 'F15 不同输入不同 hash');
eq(h1, sha('{"a":1}'), 'F16 docHash 与 sha256 同值');
let dhErr = null;
try { SD.docHash(123); } catch (e) { dhErr = e; }
ok(!!dhErr, 'F17 docHash 非字符串抛错');

/* ================================================================
 * G. 静态契约（本卡必须改到的源码位置）
 * ================================================================ */
const mainSrc = read('js/main.js');
const rendererSrc = read('js/renderer.js');
const uiSrc = read('js/ui.js');
const html = read('index.html');

function bodyOf(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return '';
  let depth = 0;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(i, k + 1); }
  }
  return src.slice(i);
}

const captureBody = bodyOf(mainSrc, 'captureProjectDoc');
ok(captureBody.length > 200, 'G1 main.js 有 captureProjectDoc()');
['textMatOn', 'textShadow', 'lightAnim', 'svgSha256', 'normalizeFillColor'].forEach((k, i) => {
  ok(captureBody.indexOf(k) >= 0, 'G' + (2 + i) + ' captureProjectDoc 采集 ' + k);
});
ok(/createEmptyDoc/.test(captureBody), 'G7 captureProjectDoc 从 createEmptyDoc() 起步');

const restoreBody = bodyOf(mainSrc, 'restoreProjectDoc');
ok(restoreBody.length > 400, 'G8 main.js 有 restoreProjectDoc()');
ok(!/const\s+matches\s*=/.test(restoreBody), 'G9 restoreProjectDoc 已删除 matches 快速路径（spec-02 §3.3）');
ok(/buildPatternItem\(/.test(restoreBody), 'G10 restoreProjectDoc 逐图案 buildPatternItem 重建');
ok(/history\.clear\(\)/.test(restoreBody), 'G11 restoreProjectDoc 末尾 history.clear()（原子替换）');
ok(/patternsRestored/.test(restoreBody) && /patternsExpected/.test(restoreBody), 'G12 返回图案数量核对字段');
ok(/upgradeDoc\(/.test(restoreBody), 'G13 restoreProjectDoc 走 upgradeDoc 严格默认值');

/* addPattern / removePattern 入撤销栈 */
const addBody = bodyOf(mainSrc, 'addPattern');
ok(/withHistory\('导入图案'/.test(addBody), 'G14 addPattern 包 withHistory(导入图案)');
const remBody = bodyOf(mainSrc, 'removePattern');
ok(/withHistory\('删除图案'/.test(remBody), 'G15 removePattern 包 withHistory(删除图案)');

/* 快照库不再写 localStorage */
ok(!/localStorage\.setItem\(\s*SNAPSHOT_KEY/.test(mainSrc), 'G16 main.js 不再写 localStorage badge.snapshots');
ok(!/const SNAPSHOT_KEY/.test(mainSrc), 'G17 main.js 删除 SNAPSHOT_KEY 常量（迁移在 history-store）');

/* handlers 走 dbClient/history-store */
const handlersSrc = mainSrc.slice(mainSrc.indexOf('onSaveSnapshot('), mainSrc.indexOf('onRunSelfCheck('));
['onSaveSnapshot', 'onApplySnapshot', 'onDeleteSnapshot', 'onClearSnapshots', 'onExportSnapshots', 'onImportSnapshots']
  .forEach((n, i) => ok(handlersSrc.indexOf(n) >= 0, 'G' + (18 + i) + ' handlers 含 ' + n));
ok(/historyStore|NS\.dbClient/.test(handlersSrc), 'G24 快照 handlers 走 historyStore/NS.dbClient');

/* renderer 缩略图 API */
ok(/function captureThumbnailAs\(mime, quality, maxSize\)/.test(rendererSrc), 'G25 renderer 有 captureThumbnailAs(mime, quality, maxSize)');
ok(/captureThumbnailAs\(mime, quality, maxSize\)[\s\S]{0,900}image\/jpeg/.test(rendererSrc), 'G26 默认 mime=image/jpeg');
ok(/0\.82/.test(rendererSrc), 'G27 默认 quality=0.82');
ok(/256/.test(rendererSrc), 'G28 默认 maxSize=256');
ok(/captureThumbnail,/.test(rendererSrc) || /captureThumbnailAs,/.test(rendererSrc), 'G29 NS.renderer 导出含 captureThumbnailAs');
const capBody = bodyOf(rendererSrc, 'captureThumbnail');
ok(/captureThumbnailAs\(/.test(capBody), 'G30 captureThumbnail 是 captureThumbnailAs 的包装');

/* detail 面板 AI 行读取位置 */
const rowsBody = bodyOf(uiSrc, 'buildSnapshotRows');
ok(/\.patterns/.test(rowsBody), 'G31 buildSnapshotRows 读 doc.patterns');
ok(/\.aiMeta/.test(rowsBody), 'G32 buildSnapshotRows 读图案项的 aiMeta');
ok(!/\bp\.aiMeta\b/.test(rowsBody), 'G33 buildSnapshotRows 不再直接读（不存在的）p.aiMeta');

/* index.html 脚本顺序 */
const idxHistory = html.indexOf('js/history-store.js');
const idxMain = html.indexOf('js/main.js');
ok(idxHistory > 0, 'G34 index.html 引入 js/history-store.js');
ok(idxHistory < idxMain, 'G35 history-store.js 在 main.js 之前');

/* 断言下限哨兵：本测试不得“静默绿色退出” */
const MIN = 40;
process.on('exit', code => {
  if (pass + fail < MIN) {
    console.error('\n[snapshot-doc] 测试未跑完：仅 ' + (pass + fail) + ' 项断言（下限 ' + MIN + '）');
    process.exitCode = 1;
  } else if (fail) {
    process.exitCode = code || 1;
  }
});

console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
process.exit(fail ? 1 : 0);
