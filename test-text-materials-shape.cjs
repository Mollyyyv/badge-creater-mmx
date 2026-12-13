#!/usr/bin/env node
'use strict';
/*
 * test-text-materials-shape.cjs — 材质表形状与「重采样不能塌」的护栏
 *
 * 2026-12-03 二期：钻石/幻彩从 5 色升到 9 色，LUT stride 固定为 9。
 * 5 色材质必须用**线性重采样**扩到 9 个等距点。
 *
 * 本测试的核心是第 6 条**反例保护**：
 *   如果有人把 toNine 改成「复制末色」，41 个采样点里会出现 20 个步长为零，
 *   后半个渐变直接平掉 —— 用户看到的是「渐变塌了一半」。
 *   这条断言会在改动落地的第一时间变红。
 *
 * 运行：node test-text-materials-shape.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

const sandbox = { console, document: { createElement() { return { getContext() { return null; } }; } } };
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/text-materials.js'), 'utf8'), sandbox,
  { filename: 'text-materials.js' });
const TM = sandbox.window.Badge.textMaterials;
ok(!!TM, 'text-materials.js 加载成功');

const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/* ---------- 1. 色数分布：按 DEFS 顺序必须是 [5,5,5,5,9,9,5] ---------- */
{
  const want = [5, 5, 5, 5, 9, 9, 5];
  const got = TM.TEXT_MATERIALS.map(m => m.stops.length);
  ok(got.join(',') === want.join(','),
    `色数分布 = [${want}]（实际 [${got}]，材质：${TM.TEXT_MATERIALS.map(m => m.id).join('/')}）`);
}

/* ---------- 2. stride 与色表宽度 ---------- */
ok(TM.STRIDE === 9, `导出 STRIDE = 9（实际 ${TM.STRIDE}）`);
ok(TM.LUT_W === 256, `导出 LUT_W = 256（实际 ${TM.LUT_W}）`);
{
  const maxIdx = (TM.TEXT_MATERIALS.length - 1) * TM.STRIDE + (TM.STRIDE - 1);
  ok(maxIdx <= TM.LUT_W - 1, `最大 texel 索引 ${maxIdx} 不越界（< ${TM.LUT_W}）`);
}

/* ---------- 3. 每个材质的色值合法且亮度单调不减 ---------- */
for (const m of TM.TEXT_MATERIALS) {
  ok(Array.isArray(m.stops) && m.stops.length >= 5, `${m.id} 至少有 5 个特征色`);
  ok(m.stops.every(c => Array.isArray(c) && c.length === 3 && c.every(v => v >= 0 && v <= 1)),
    `${m.id} 色值是 0..1 三元组`);
  const L = m.stops.map(lum);
  let mono = true;
  for (let i = 1; i < L.length; i++) if (L[i] < L[i - 1] - 1e-9) mono = false;
  ok(mono, `${m.id} 亮度单调不减（${L.map(v => Math.round(v * 255)).join(',')}）`);
}

/* ---------- 4. blendMode 合法 ---------- */
for (const m of TM.TEXT_MATERIALS) {
  ok(m.blendMode === 'luma' || m.blendMode === 'hue',
    `${m.id} blendMode ∈ {luma,hue}（实际 ${m.blendMode}）`);
}
ok((TM.TEXT_MATERIALS.find(x => x.id === 'lazer-holo') || {}).blendMode === 'hue',
  '幻彩用 blendMode=hue（色相交融）');
ok((TM.TEXT_MATERIALS.find(x => x.id === 'diamond-facet') || {}).blendMode !== 'hue',
  '钻石不用 hue（灰阶材质无色相可融）');

/* ---------- 5. colorLutPixels 形状 ---------- */
{
  const lut = TM.colorLutPixels();
  ok(lut && lut.stride === TM.STRIDE, `LUT stride 与 STRIDE 一致（${lut && lut.stride}）`);
  ok(lut && lut.res === TM.LUT_W, `LUT 宽 ${TM.LUT_W}`);
  ok(lut && lut.pixels.length === TM.LUT_W * 4, 'LUT 像素数 = W*4');
}

/* ---------- 6. 反例保护：重采样不能产生零步长 ---------- */
/* 这是本测试最重要的一条。用 41 个采样点沿渐变扫一遍：
 *   · 重采样（toNine） → 零步长必须为 0
 *   · 复制末色（错误做法）→ 零步长会出现约 20 个
 * 如果哪天有人把 toNine 改回复制末色，这里立刻变红。 */
function stepsOf(nine) {
  const pts = [];
  const n = nine.length;
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const x = Math.min(1, Math.max(0, t));
    const k = Math.min(n - 2, Math.floor(x * (n - 1)));
    const local = x * (n - 1) - k;
    const u = local * local * (3 - 2 * local);
    pts.push(lum(nine[k].map((v, c) => v + (nine[k + 1][c] - v) * u)));
  }
  return pts.slice(1).map((v, i) => v - pts[i]);
}
function copyPad(stops) {
  const a = stops.slice();
  while (a.length < 9) a.push(a[a.length - 1]);
  return a;
}

for (const m of TM.TEXT_MATERIALS) {
  if (m.stops.length !== 5) continue;      /* 只检查需要补齐的 5 色材质 */
  const nine = TM.toNine(m.stops);
  ok(nine.length === 9, `${m.id} toNine 输出 9 个色`);
  const zeros = stepsOf(nine).filter(s => Math.abs(s) < 1e-9).length;
  ok(zeros === 0, `${m.id} 重采样后无零步长（实际 ${zeros}/40）`);
  /* 首末必须与原 stops 的首末一致（不许改变端点） */
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  ok(near(nine[0][0], m.stops[0][0]) && near(nine[8][0], m.stops[4][0]),
    `${m.id} 重采样保持首末端点不变`);
  /* 对照：错误做法一定产生零步长（证明本断言真的有鉴别力） */
  const badZeros = stepsOf(copyPad(m.stops)).filter(s => Math.abs(s) < 1e-9).length;
  ok(badZeros > 0, `${m.id} 对照：复制末色会产生零步长（${badZeros}/40，证明断言有效）`);
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
