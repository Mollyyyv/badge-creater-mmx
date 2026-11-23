/*!
 * test-text-cache.cjs — 两级缓存 + 叠放顺序 + JSON 往返（端到端，无浏览器）
 * 复刻 main.js 的文本层引擎调用序列（addTextLayer / setTextParam → refreshTextLayer），
 * 用 Canvas2D 桩驱动真实的 text-layout / text-layers / text-bake / shader.syncTextLayers。
 * 覆盖验收 2（改 A 层时 B/C 像素不变 → bake 计数不变）与验收 5（JSON 1:1）。
 * 运行：node test-text-cache.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');

/* ---------- Canvas2D 桩 ---------- */
let glyphDraws = 0;
function makeCtx(res) {
  const st = { x: 0, y: 0, ops: [] };
  Object.assign(st, {
    save() {}, restore() {}, translate(x, y) { st.x = x; st.y = y; }, rotate() {},
    clearRect() {},
    /* 忠实的字宽模型：宽度 ∝ 当前字号（与浏览器同量纲），能暴露 UV/像素混用 */
    measureText(s) {
      const m = /([\d.]+)\s*px/.exec(st.font || '');
      const px = m ? parseFloat(m[1]) : 1;
      return { width: Array.from(s).length * px * 0.6 };
    },
    strokeText() {}, fillText(ch) { glyphDraws++; st.ops.push([ch, st.x, st.y]); },
    createLinearGradient() { return { addColorStop() {} }; },
    getImageData() {
      const d = new Uint8ClampedArray(res * res * 4);
      for (const [, x, y] of st.ops) {
        const px = Math.round(x), py = Math.round(y);
        if (px >= 0 && py >= 0 && px < res && py < res) d[(py * res + px) * 4 + 3] = 255;
      }
      return { data: d };
    },
  });
  return st;
}
global.window = { Badge: {} };
global.document = { createElement() { const c = { width: 0, height: 0 }; c.getContext = () => makeCtx(c.width || 256); return c; } };

for (const f of ['text-layout', 'text-layers', 'text-bake', 'shader']) {
  (0, eval)(fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8'));
}
const NS = global.window.Badge;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 复刻 main.js 的文本层引擎 ---------- */
const RES = 256;
const state = { textLayers: [], textBaked: {}, textPrevLayer: {}, bakeCount: {} };
function refresh(id, force) {
  const l = state.textLayers.find(x => x.id === id);
  const prevOut = state.textBaked[id] || null;
  const prevLayer = state.textPrevLayer[id] || null;
  const r = force
    ? { out: NS.textBake.bake(l, RES), rasterized: true }
    : NS.textBake.apply(prevLayer, l, prevOut, RES);
  state.textBaked[id] = r.out;
  state.textPrevLayer[id] = JSON.parse(JSON.stringify(l));
  if (r.rasterized) state.bakeCount[id] = (state.bakeCount[id] || 0) + 1;
  return r.rasterized;
}
function addTextLayer(preset, id) {
  const layer = Object.assign(NS.textLayers.deserialize([preset])[0], { id });
  layer.z = 10 + state.textLayers.length;
  state.textLayers.push(layer);
  refresh(id, true);
  return layer;
}
function setTextParam(id, key, val) {
  const l = state.textLayers.find(x => x.id === id);
  if (['fill', 'stroke', 'shadow', 'anchor', 'autoShrink', 'path'].indexOf(key) >= 0) {
    l[key] = Object.assign({}, l[key], val);
  } else if (key !== 'visible' && key !== 'material' && key !== 'z' && key !== 'name') {
    l[key] = val;
  } else {
    l[key] = val;
    return false;   // 纯 uniform / 排序：不碰像素
  }
  return refresh(id, false);
}

const presets = NS.textLayers.createPresets();
addTextLayer(presets[0], 't1');
addTextLayer(presets[1], 't2');
addTextLayer(presets[2], 't3');
ok(JSON.stringify(state.bakeCount) === JSON.stringify({ t1: 1, t2: 1, t3: 1 }), '建立三层各烘焙 1 次');

/* 验收 2：改 A 层的布局级参数 → 只有 A 的布局重算，B/C 像素与计数不变 */
const beforeLayout = JSON.stringify(state.bakeCount);
const rLayout = setTextParam('t1', 'letterSpacing', 0);
ok(JSON.stringify(state.bakeCount) === beforeLayout, 'A 层布局级参数变化 → 零重光栅化（B/C 不动）');

const rContent = setTextParam('t1', 'content', 'NEW TITLE');
ok(rContent === true && state.bakeCount.t1 === 2, 'A 层内容变化 → A 重烘 1 次');
ok(state.bakeCount.t2 === 1 && state.bakeCount.t3 === 1, 'A 层内容变化 → B/C 重烘次数不变（像素不变）');

const rSize = setTextParam('t1', 'fontSize', 120);
ok(rSize === true && state.bakeCount.t1 === 3, 'A 层字号变化 → A 重烘');
ok(state.bakeCount.t2 === 1 && state.bakeCount.t3 === 1, 'A 层字号变化 → B/C 不动');

const rOrient = setTextParam('t1', 'orientation', 'tangent');
ok(rOrient === true && state.bakeCount.t1 === 4, 'A 层朝向变化（字形位置变）→ A 重烘');
ok(state.bakeCount.t2 === 1 && state.bakeCount.t3 === 1, 'A 层朝向变化 → B/C 不动');

/* 可见性 / 素材槽 / 排序：纯 uniform，不重烘 */
const beforeMeta = JSON.stringify(state.bakeCount);
setTextParam('t1', 'visible', false);
setTextParam('t2', 'material', 3);
ok(JSON.stringify(state.bakeCount) === beforeMeta, '显隐 / 材质槽变化 → 不重烘');
setTextParam('t1', 'visible', true);

/* 验收 5：JSON 1:1 往返 */
const json = JSON.stringify(NS.textLayers.serialize(state.textLayers));
const back = NS.textLayers.deserialize(json);
ok(JSON.stringify(back) === JSON.stringify(state.textLayers), 'JSON 往返 1:1（含未知字段保留）');

/* 叠放顺序：参与层按 z 升序；隐藏层不参与；uTextOn 反映「是否有文本」 */
const uu = { uTextOn: 0 };
const baked = {};
for (const l of state.textLayers) baked[l.id] = state.textBaked[l.id];
const slots = NS.shader.syncTextLayers(uu, state.textLayers, baked);
ok(JSON.stringify(slots.map(l => l.id)) === JSON.stringify(['t1', 't2', 't3']), '参与层按 z 升序');
ok(uu.uTextOn === 1, 'uTextOn = 1（有可见文本）');
setTextParam('t1', 'visible', false);
const slots2 = NS.shader.syncTextLayers(uu, state.textLayers, baked);
ok(JSON.stringify(slots2.map(l => l.id)) === JSON.stringify(['t2', 't3']), '隐藏层不参与合成');
const none = NS.shader.syncTextLayers(uu, [{ id: 'zz', visible: false }], { zz: { pixels: new Uint8ClampedArray(4) } });
ok(none.length === 0 && uu.uTextOn === 0, '无可见层 → uTextOn = 0（Pass 不绘制）');

/* ---------- 合成图：单张 RGBA 承载遮罩 + 材质槽 + 高度 ---------- */
const A = state.textLayers.find(l => l.id === 't1');
A.visible = true;
A.material = 3;
A.heightOffset = 0.5;   // v2：归一化 0..1
const atlas = NS.textBake.composite(state.textLayers, state.textBaked, RES);
ok(atlas.res === RES && atlas.pixels.length === RES * RES * 4, '合成图尺寸 = res²×4');
ok(atlas.count === 3, '三个可见层都参与合成');
ok(atlas.alphaCount > 0, `合成图有可见像素（alphaCount=${atlas.alphaCount}）`);
/* 找任意一个被绘制的像素，检查 G = 材质槽、B = 高度编码、R = 遮罩 */
let probe = -1;
for (let i = 0; i < RES * RES; i++) {
  if (atlas.pixels[i * 4] > 0) { probe = i; break; }
}
ok(probe >= 0, '合成图存在字面像素');
const px = probe * 4;
ok(atlas.pixels[px] > 0 && atlas.pixels[px + 3] === 255, 'R = 遮罩 > 0，A = 255（有文本）');
/* 该像素可能来自更上层（t2/t3），其高度与材质覆盖 t1；用「最上层贡献」的层校验 */
let topLayer = null;
for (const l of state.textLayers.slice().sort((a, b) => (a.z || 0) - (b.z || 0))) {
  if (l.visible === false) continue;
  const b = state.textBaked[l.id];
  if (b && b.pixels[probe * 4 + 3] > 0) topLayer = l;
}
ok(!!topLayer, '定位到该像素的最上层贡献者');
ok(atlas.pixels[px + 1] === (topLayer.material || 0), `G = 最上层材质槽（${atlas.pixels[px + 1]} vs ${topLayer.material}）`);
ok(Math.abs(atlas.pixels[px + 2] - Math.round((topLayer.heightOffset || 0) * 255)) <= 1,
  `B = 最上层归一化高度×255（${atlas.pixels[px + 2]}）`);
/* 材质槽变化 → 合成签名变化（但仍可用同一份像素重建） */
const sigA = atlas.sig;
A.material = 4;
const atlas2 = NS.textBake.composite(state.textLayers, state.textBaked, RES);
ok(atlas2.sig !== sigA, '材质槽变化 → 合成签名变化');
/* 空图层集 → 空合成图 */
const emptyAtlas = NS.textBake.composite([], {}, RES);
ok(emptyAtlas.count === 0, '空图层集合成 0 层');
let anyAlpha = false;
for (let i = 0; i < RES * RES; i++) if (emptyAtlas.pixels[i * 4] > 0) { anyAlpha = true; break; }
ok(!anyAlpha, '空合成图全透明');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
