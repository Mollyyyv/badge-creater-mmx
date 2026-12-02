/*!
 * test-layer-thumb.cjs — 缩略图签名 / 缓存键契约（js/layer-stack.js 的纯逻辑部分）无浏览器自测
 *
 * 为什么单测这个：现状缺陷的多数「不同步」都是**签名漏字段**造成的（改了不刷新），
 * 而漏字段不会抛错、不会白屏，只会让用户看见旧图。这里逐字段断言"改一个字段签名必变"。
 * 运行：node test-layer-thumb.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');

/* ---- 极简 DOM stub：layer-stack.js 只在函数体里碰 DOM，可安全加载 ---- */
const noopEl = () => ({
  className: '', id: '', dataset: {}, style: {}, children: [], hidden: false, textContent: '',
  classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
  addEventListener() {}, removeEventListener() {}, appendChild(c) { this.children.push(c); return c; },
  insertBefore(c) { this.children.unshift(c); return c; }, replaceChild() {}, remove() {},
  querySelector: () => null, querySelectorAll: () => [], setAttribute() {}, getAttribute: () => null,
  replaceWith() {}, focus() {}, select() {}, set innerHTML(v) { this.children.length = 0; }, get innerHTML() { return ''; },
});
global.window = { Badge: {} };
global.document = {
  getElementById: () => null,
  createElement: () => noopEl(),
  querySelector: () => null,
  querySelectorAll: () => [],
  body: { appendChild() {} },
  addEventListener() {},
  activeElement: null,
};
global.requestAnimationFrame = fn => { fn(); return 1; };
global.setTimeout = (fn) => 1;
global.clearTimeout = () => {};

(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'layer-stack.js'), 'utf8'));
const NS = global.window.Badge;
const LS = NS && NS.layerStack;
const D = LS && LS.debug;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

if (!D || !D.thumbSig) { console.error('FAIL: NS.layerStack.debug.thumbSig 未导出'); process.exit(1); }

/* ---------------- 基准状态 ---------------- */
const mkBox = over => Object.assign({
  id: 'b1', z: 0, visible: true, locked: false,
  rect: { x: 0.4, y: 0.44, w: 0.2, h: 0.12 }, rotation: 0,
  content: '徽章', font: 'sans-serif', weight: 'bold', fontSize: 96,
  letterSpacing: 0, lineHeight: 1.2, align: 'center', valign: 'middle', overflow: 'wrap',
  fit: 'text', autoShrink: { on: true, minFontSize: 20 },
  layout: { kind: 'straight', flowAngle: 0, glyphSkew: 0 },
  fill: { type: 'solid', color: '#ffcc66' }, stroke: { width: 0, color: '#000000' },
  outline: { on: false, width: 6, color: '#000000' }, shadow: { blur: 0, dx: 0, dy: 0 },
  material: 0, heightOffset: 0.2, stretchX: 1, stretchY: 1,
}, over || {});

const mkState = over => Object.assign({
  layerMode: 'text',
  patternEditTarget: 'group',
  activePatternId: 'p1',
  patternItems: [{ id: 'p1', visible: true, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, sdf: { res: 1024, badgeRadiusPx: 420 } }],
  textLayers: [{ id: 't1', visible: true, opacity: 1, z: 10, locked: false, boxes: [mkBox()] }],
  base: { enabled: true },
  baseVisible: true,
  baseTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
  baseSdf: { res: 1024, badgeRadiusPx: 420 },
  baseDebug: 0,
  mat: { key: 'gold' },
  textAtlasRes: 2048,
  textMatOn: true,
  boxBaked: { 't1:b1': { version: 1, coverage: 100, w: 32, h: 32 } },
  boxVersion: { 't1:b1': 1 },
}, over || {});

const textItem = { kind: 'text', id: 't1' };
const sigText = st => D.thumbSig(textItem, st, st.textLayers[0]);

/* 浅克隆改一个字段的工具 */
const patch = (obj, k, v) => { const c = JSON.parse(JSON.stringify(obj)); c[k] = v; return c; };
const patchBox = (st, k, v) => { const c = JSON.parse(JSON.stringify(st)); c.textLayers[0].boxes[0][k] = v; return c; };

/* ---------------- U-1：文本层逐字段进入签名 ---------------- */
{
  const base = mkState();
  const s0 = sigText(base);
  ok(typeof s0 === 'string' && s0.length > 20, 'U-1 基准签名可计算');
  ok(sigText(mkState()) === s0, 'U-1 同样的状态 → 同样的签名（无随机项）');

  /* 层字段 */
  const layerCases = [
    ['layer.visible', sigText(patch(base, 'textLayers', [{ ...base.textLayers[0], visible: false }]))],
    ['layer.opacity', sigText(patch(base, 'textLayers', [{ ...base.textLayers[0], opacity: 0.5 }]))],
    ['layer.z', sigText(patch(base, 'textLayers', [{ ...base.textLayers[0], z: 11 }]))],
    ['layer.locked', sigText(patch(base, 'textLayers', [{ ...base.textLayers[0], locked: true }]))],
    ['st.mat.key', sigText(patch(base, 'mat', { key: 'silver' }))],
    ['st.textAtlasRes', sigText(patch(base, 'textAtlasRes', 1024))],
    ['st.textMatOn', sigText(patch(base, 'textMatOn', false))],
  ];
  for (const [name, s] of layerCases) ok(s !== s0, 'U-1 改 ' + name + ' → 签名变化');

  /* 框字段：逐项 */
  const boxCases = [
    ['id', mkBox({ id: 'b2' })], ['z', mkBox({ z: 5 })], ['visible', mkBox({ visible: false })],
    ['locked', mkBox({ locked: true })], ['rect', mkBox({ rect: { x: 0.3, y: 0.4, w: 0.2, h: 0.12 } })],
    ['rotation', mkBox({ rotation: 15 })], ['content', mkBox({ content: '徽章二' })],
    ['font', mkBox({ font: 'serif' })], ['weight', mkBox({ weight: 'normal' })],
    ['fontSize', mkBox({ fontSize: 80 })], ['letterSpacing', mkBox({ letterSpacing: 4 })],
    ['lineHeight', mkBox({ lineHeight: 1.5 })], ['align', mkBox({ align: 'left' })],
    ['valign', mkBox({ valign: 'top' })], ['overflow', mkBox({ overflow: 'clip' })],
    ['fit', mkBox({ fit: 'fixed' })], ['autoShrink', mkBox({ autoShrink: { on: false, minFontSize: 20 } })],
    ['layout', mkBox({ layout: { kind: 'ring', radius: 0.35 } })],
    ['fill', mkBox({ fill: { type: 'solid', color: '#ff0000' } })],
    ['stroke', mkBox({ stroke: { width: 4, color: '#000000' } })],
    ['outline', mkBox({ outline: { on: true, width: 6, color: '#000000' } })],
    ['shadow', mkBox({ shadow: { blur: 8, dx: 0, dy: 0 } })],
    ['material', mkBox({ material: 3 })], ['materialFx', mkBox({ materialFx: 'flat' })],
    ['heightOffset', mkBox({ heightOffset: 0.4 })],
    ['stretchX', mkBox({ stretchX: 1.5 })], ['stretchY', mkBox({ stretchY: 1.5 })],
  ];
  for (const [name, b] of boxCases) {
    ok(sigText(patchBox(base, name === 'id' ? 'id' : name, b[name])) !== s0, 'U-1 改 box.' + name + ' → 签名变化');
  }

  /* 烘焙版本：位图换了但 box 没变 → 也必须失效 */
  const v2 = JSON.parse(JSON.stringify(base));
  v2.boxVersion['t1:b1'] = 2;
  ok(sigText(v2) !== s0, 'U-1 改 boxVersion → 签名变化');
  const c2 = JSON.parse(JSON.stringify(base));
  c2.boxBaked['t1:b1'].version = 2;
  ok(sigText(c2) !== s0, 'U-1 改 boxBaked.version → 签名变化');
}

/* ---------------- U-2：无关字段不引发重算 ---------------- */
{
  const base = mkState();
  const s0 = sigText(base);
  ok(sigText(patch(base, 'layerMode', 'pattern')) === s0, 'U-2 改 layerMode 不影响文本层签名');
  ok(sigText(patch(base, 'textDraft', { content: '草稿' })) === s0, 'U-2 编辑器草稿不影响签名');
  ok(sigText(patch(base, 'zoom', 2)) === s0, 'U-2 相机缩放不影响签名');
}

/* ---------------- U-3：浮点归一 ---------------- */
{
  const a = mkState();
  const b = mkState();
  b.textLayers[0].boxes[0].rect.x = 0.1 + 0.2;
  a.textLayers[0].boxes[0].rect.x = 0.3;
  ok(sigText(a) === sigText(b), 'U-3 0.1+0.2 与 0.3 视为同签名');
  const c = mkState();
  c.textLayers[0].boxes[0].rotation = 1e-9;
  ok(sigText(c) === sigText(mkState()), 'U-3 极小浮点尾差视为同签名');
}

/* ---------------- U-4：undefined 归一 ---------------- */
{
  const a = mkState();
  const b = mkState();
  a.textLayers[0].opacity = undefined;
  b.textLayers[0].opacity = undefined;
  ok(sigText(a) === sigText(b), 'U-4 undefined 归一同签名');
  const c = mkState();
  c.textLayers[0].boxes[0].materialFx = undefined;
  ok(sigText(c) === sigText(mkState()), 'U-4 多余 undefined 字段不改变签名');
}

/* ---------------- U-5：materialColor 行为不变 ---------------- */
{
  global.document.createElement = () => ({ getContext: () => ({}) });
  (0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'layer-thumb.js'), 'utf8'));
  const LT = NS.layerThumb;
  global.document.createElement = () => noopEl();
  /* layer-thumb 依赖 materials；这里用最小桩验证三条分支 */
  NS.materials = {
    KEYS: ['gold', 'silver'],
    PRESETS: {
      gold: { name: '金', baseColor: [255, 204, 102] },
      silver: { name: '银', baseColor: [200, 200, 210] },
    },
  };
  ok(LT.materialColor({ material: 1 }, {}) === '#ffcc66', 'U-5 槽 1 → 预设基色');
  ok(LT.materialColor({ material: 0 }, { matKey: 'silver' }) === '#c8c8d2', 'U-5 槽 0 → 跟随全局 matKey');
  ok(LT.materialColor({ material: 7, fill: { type: 'solid', color: '#123456' } }, {}) === '#123456', 'U-5 槽 7 → 填充色');
  ok(LT.materialColor({ material: 7, fill: { type: 'gradient', from: '#abcdef', to: '#000000' } }, {}) === '#abcdef', 'U-5 渐变 → 起始色');
}

/* ---------------- U-6：cardIds 顺序 ---------------- */
{
  const st = mkState({ layerMode: 'text' });
  const ids = D.cardIds(st);
  ok(ids[0] === 'group', 'U-6 cardIds 首项是 group');
  ok(ids[ids.length - 1] === 'base', 'U-6 cardIds 末项是 base');
  ok(ids.indexOf('pattern') < ids.indexOf('base'), 'U-6 pattern 在 base 之前');
  ok(ids.indexOf('t1') >= 0, 'U-6 文本层 id 在集合中');
  const patSt = mkState({ layerMode: 'pattern' });
  ok(D.cardIds(patSt).indexOf('p1') >= 0, 'U-6 图案层模式含图案项 id');
  ok(D.cardIds(mkState({ layerMode: 'text' })).indexOf('p1') < 0, 'U-6 非图案层模式不含图案项 id');
}

/* ---------------- U-7：图案 / 底板 / 整体签名覆盖 ---------------- */
{
  const st = mkState();
  const g0 = D.thumbSig({ kind: 'group', id: 'group' }, st, null);
  const p0 = D.thumbSig({ kind: 'pattern', id: 'pattern' }, st, null);
  const b0 = D.thumbSig({ kind: 'base', id: 'base' }, st, null);
  ok(g0 !== p0 && p0 !== b0, 'U-7 三种层签名互不相同');

  const s1 = JSON.parse(JSON.stringify(st));
  s1.baseTransform.scale = 1.4;
  ok(D.thumbSig({ kind: 'base', id: 'base' }, s1, null) !== b0, 'U-7 改底板变换 → 底板签名变化');
  ok(D.thumbSig({ kind: 'group', id: 'group' }, s1, null) !== g0, 'U-7 改底板变换 → 整体签名变化');
  ok(D.thumbSig({ kind: 'pattern', id: 'pattern' }, s1, null) === p0, 'U-7 改底板变换不影响图案层签名');

  const s2 = JSON.parse(JSON.stringify(st));
  s2.patternItems[0].transform.rotation = 30;
  ok(D.thumbSig({ kind: 'pattern', id: 'pattern' }, s2, null) !== p0, 'U-7 改图案变换 → 图案签名变化');

  const s3 = JSON.parse(JSON.stringify(st));
  s3.baseDebug = 3;
  ok(D.thumbSig({ kind: 'base', id: 'base' }, s3, null) !== b0, 'U-7 改 baseDebug（调试视图）→ 底板签名变化');
}

/* ---------------- U-8：全局指纹 ---------------- */
{
  const st = mkState();
  const a = D.computeStSig(st);
  ok(a === D.computeStSig(mkState()), 'U-8 同状态 → 同指纹');
  ok(a !== D.computeStSig(patchBox(st, 'fontSize', 80)), 'U-8 任一字段变化 → 指纹变化');
  ok(/^[0-9a-f]{1,8}$/.test(a), 'U-8 指纹是紧凑的十六进制串');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
