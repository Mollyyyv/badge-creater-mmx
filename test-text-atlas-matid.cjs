#!/usr/bin/env node
'use strict';
/*
 * test-text-atlas-matid.cjs — atlas 必须同时产出「每像素材质索引图」和「笔画半宽」
 *
 * 2026-12-03 v2 契约（见 plan/…/02-feature-color-gradient.md）：
 *   片元里 t = dPx / uStrokeHalfPx，单位是**像素**，而距离是沿 atlas 存的。
 *   所以每个框烘焙时必须算出自己的笔画半宽（px@atlas），否则 t 的量纲是错的
 *   ——半宽取错，整片文字要么全亮（白色）要么全暗，正是用户报的两个症状。
 *
 *   材质按**框**指定（box.matId），而 uTextTex 是整张合成图，
 *   所以必须另有像素级的材质索引图，片元才知道每个像素该查哪个材质的 5 个特征色。
 *   不能用 A 通道的 4 位槽位：那只够 16 个，且 A 已被「有内容」标志与槽位共用。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

/* ---------- 静态：源码里必须真的算这两样 ---------- */
const bakeSrc = fs.readFileSync(path.join(ROOT, 'js/text-bake.js'), 'utf8');
const compAtlas = bakeSrc.slice(bakeSrc.indexOf('function compositeAtlas'), bakeSrc.indexOf('function bmVer'));
ok(/matId/.test(compAtlas), 'compositeAtlas 产出 matId（每像素材质索引图）');
ok(/halfWidthPx/.test(bakeSrc), '烘焙侧计算 halfWidthPx（笔画半宽）');

/* ---------- 动态：真跑 text-bake ---------- */
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {} },
  document: { createElement() { return { style: {}, getContext() { return null; } }; }, addEventListener() {} },
  navigator: { userAgent: 'node' }, devicePixelRatio: 1,
  setTimeout, clearTimeout, performance: { now: () => 0 },
  addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
};
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
['js/sdf.js', 'js/text-extent.js', 'js/text-materials.js', 'js/text-bake.js'].forEach(f => {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) return;
  vm.runInContext(fs.readFileSync(p, 'utf8'), sandbox, { filename: f });
});
const NS = sandbox.Badge || sandbox.NS;
ok(!!(NS && NS.textBake), 'text-bake 在沙箱里加载成功');
ok(!!(NS && NS.sdf && NS.sdf.edt2d), 'sdf.js 提供 edt2d（strokeHalfWidth 的依赖）');

/* 造一张 64×64 的「笔画」位图：中间一条 12px 宽的竖条（有明显内部，应能量出半宽）。
 * R = 距离（0 边缘 → 255 中心），A = 覆盖度。与真实 bake 的通道语义一致。 */
function makeStrokeBitmap(size, halfPx) {
  const px = new Uint8ClampedArray(size * size * 4);
  const col = new Uint8ClampedArray(size * size * 4);
  const cx = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = halfPx - Math.abs(x + 0.5 - cx);
      const o = (y * size + x) * 4;
      if (d <= 0) { px[o] = 0; px[o + 1] = 0; px[o + 2] = 0; px[o + 3] = 0; continue; }
      px[o] = Math.min(255, Math.round(255 * d / Math.max(1, halfPx)));  /* R = 距离 */
      px[o + 1] = 255; px[o + 2] = 0; px[o + 3] = 255;                    /* A = 覆盖度 */
      col[o] = 200; col[o + 1] = 150; col[o + 2] = 80; col[o + 3] = 255;
    }
  }
  return { pixels: px, w: size, h: size, color: { pixels: col, w: size, h: size } };
}

const SIZE = 64, HALF = 5;
const bm = makeStrokeBitmap(SIZE, HALF);
const layers = [{
  id: 'L1', z: 0, visible: true, boxes: [{
    id: 'B1', z: 0, visible: true, rect: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
    rotation: 0, matId: 'gold-foil',
  }],
}];
const boxBaked = { 'L1:B1': bm };

let out = null, err = null;
try {
  out = NS.textBake.compositeAtlas(layers, boxBaked, 256, {});
} catch (e) { err = e; }
ok(!err, 'compositeAtlas 不抛异常（' + (err && err.message) + '）');

if (out) {
  /* ---- 1. 材质索引图 ---- */
  ok(!!out.matId, 'atlas 返回 matId 字段');
  if (out.matId) {
    ok(!!out.matId.pixels, 'matId.pixels 存在');
    ok(out.matId.res === out.res, 'matId.res 与 atlas res 一致（' + out.matId.res + ' vs ' + out.res + '）');
    const mp = out.matId.pixels;
    const res = out.res;
    /* 命中 gold-foil 的索引（片元用 floor(r*255+0.5) 还原，故写入值 ×255 取整） */
    const goldIdx = NS.textMaterials.indexOf('gold-foil');
    ok(goldIdx > 0, 'gold-foil 的索引存在（' + goldIdx + '）');
    const enc = Math.round(goldIdx / 255 * 255);
    /* 扫全图：所有「有字像素」的材质索引都必须等于 goldIdx。
     * 注意判空条件 —— 只认 A 标志（bit7）为 0；竖条只占框内中间一条，
     * 中心行可能整行都是空白，不能拿单行当判据。 */
    let lit = 0, good = 0, sawSentinel = 0, blank = 0, blankWrong = 0;
    for (let i = 0; i < res * res; i++) {
      const o = i * 4;
      const v = mp[o];   /* R 通道承载索引 */
      if (out.pixels[o + 3] === 0) {
        blank++;
        if (v !== 255) blankWrong++;
        continue;
      }
      lit++;
      if (v === enc) good++;
      if (v === 255) sawSentinel++;   /* 255 = 「无材质」，不应出现在有字像素上 */
    }
    ok(lit > 0, '存在文字像素（' + lit + ' 个）');
    ok(good === lit, '文字像素的材质索引全部为 gold-foil（' + good + '/' + lit + '）');
    ok(sawSentinel === 0, '有字像素不出现 255（无材质哨兵）');
    /* 空白处必须是 255：片元靠 matIdx<250 判断「有材质」 */
    ok(blank > 0 && blankWrong === 0, '空白像素材质索引是 255（' + blankWrong + '/' + blank + ' 个例外）');
  }
}

/* ---- 2. 笔画半宽：直接测烘焙侧的算法本身 ----
 * bakeBox 依赖 Canvas2D（Node 里没有），所以半宽由 text-bake 导出的纯函数算，
 * 这里按它的入参形态（距离场 + alpha 掩膜）喂一张合成笔画，验证量出来的半宽对。
 */
ok(typeof NS.textBake.strokeHalfWidth === 'function', 'text-bake 导出 strokeHalfWidth（纯函数，可单测）');
if (typeof NS.textBake.strokeHalfWidth === 'function') {
  /* 64×64 里一条宽 12px 的竖条 ⇒ 真实半宽 6px（中心到左右边界各 6px） */
  const W = 64, REAL_HALF = 6;
  const mask = new Uint8ClampedArray(W * W * 4);
  const cx = W / 2;
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      if (Math.abs(x + 0.5 - cx) < REAL_HALF) mask[(y * W + x) * 4 + 3] = 255;
    }
  }
  const hw = NS.textBake.strokeHalfWidth(mask, W, W);
  ok(hw > 0, 'strokeHalfWidth 返回正数（' + hw + '）');
  ok(Math.abs(hw - REAL_HALF) / REAL_HALF < 0.25,
    'strokeHalfWidth 接近真实半宽（实际 ' + (hw || 0).toFixed(2) + '，真实 ' + REAL_HALF + '）');
  /* 细笔画（3px 宽 ⇒ 半宽 1.5）不能崩，且返回值有意义 */
  const thin = new Uint8ClampedArray(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    if (Math.abs(x + 0.5 - cx) < 1.5) thin[(y * W + x) * 4 + 3] = 255;
  }
  const hwThin = NS.textBake.strokeHalfWidth(thin, W, W);
  ok(hwThin > 0 && hwThin <= 3, '细笔画（半宽 1.5px）量值不虚高（' + (hwThin || 0).toFixed(2) + '）');
  /* 全空：必须返回 0 而不是 NaN/Infinity */
  const empty = new Uint8ClampedArray(W * W * 4);
  const hwEmpty = NS.textBake.strokeHalfWidth(empty, W, W);
  ok(hwEmpty === 0, '空掩膜返回 0（' + hwEmpty + '）');
}

/* ---- 3. 无 matId 的框：索引图必须是 255（不能误判成 0 号材质） ---- */
const layersNone = [{ id: 'L2', z: 0, visible: true, boxes: [Object.assign({}, layers[0].boxes[0], { id: 'B2', matId: null })] }];
const bm2 = makeStrokeBitmap(SIZE, HALF);
let out2 = null, err2 = null;
try { out2 = NS.textBake.compositeAtlas(layersNone, { 'L2:B2': bm2 }, 256, {}); } catch (e) { err2 = e; }
ok(!err2, '无材质框的 compositeAtlas 不抛异常');
ok(!!(out2 && out2.matId), '无材质的框也产出索引图（全 255），片元才能统一采样');
if (out2 && out2.matId) {
  const res = out2.res;
  let lit = 0, bad = 0;
  for (let i = 0; i < res * res; i++) {
    const o = i * 4;
    if (out2.pixels[o + 3] === 0) continue;
    lit++;
    if (out2.matId.pixels[o] !== 255) bad++;
  }
  ok(lit > 0 && bad === 0, '无材质的框：文字像素索引全为 255（' + bad + ' 个例外）');
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
