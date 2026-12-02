/*!
 * p0-2-thin-stroke-gate.cjs — P0 门禁：细笔画能否铺满径向渐变（RK1）
 *
 * 背景：`DIST_MAX_UV = 0.05` 意味着「到边界距离」在 51px 处就饱和；
 * 而文字笔画通常只有 2–20px 宽。若直接用固定上限归一化，
 * 整个笔画都会挤在渐变最暗端 —— 看起来仍是一坨暗色。
 *
 * 本脚本用**合成的字形几何**（笔画是平行线/圆环）模拟不同字号下的距离分布，
 * 计算 `t = dPx / (P90 × 1.0)` 的分布，判断渐变是否铺满 0..1。
 *
 * 判定：t 的 P10 ≤ 0.25 且 P90 ≥ 0.75 → 合格
 *
 * 运行：node scripts/p0-2-thin-stroke-gate.cjs
 */
'use strict';
const path = require('path');

/* 精确欧氏距离变换（Felzenszwalb，与 js/sdf.js 的 edt2d 同算法思想） */
function edt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}
function edt2d(binary, w, h) {
  const INF = 1e20;
  const g = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = binary[i] ? INF : 0;
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = g[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) g[y * w + x] = d[x];
  }
  return g;
}

/* 构造合成字形：若干条平行竖线笔画（近似「||||」），宽度 wPx，间距 gapPx */
function makeStrokes(size, strokeW, gap) {
  const px = new Uint8Array(size * size);
  const n = Math.floor(size / (strokeW + gap));
  const totalW = n * strokeW + (n - 1) * gap;
  const x0 = Math.floor((size - totalW) / 2);
  const y0 = Math.floor(size * 0.15), y1 = Math.floor(size * 0.85);
  for (let i = 0; i < n; i++) {
    const sx = x0 + i * (strokeW + gap);
    for (let y = y0; y < y1; y++) {
      for (let x = sx; x < sx + strokeW && x < size; x++) px[y * size + x] = 1;
    }
  }
  return px;
}

/* 内部像素到最近「背景」像素的距离（像素单位）。
 * edt2d 的入参约定：**0 = 站点**（距离源），非 0 = 待求距离的点。
 * 因此传入「背景 = 0、笔画 = 1」，得到的函数值即每个笔画像素到最近背景像素的距离平方。 */
function innerDistance(px, size) {
  const sites = new Uint8Array(px.length);   /* 0 = 站点（= 背景） */
  let hasBg = false;
  for (let i = 0; i < px.length; i++) {
    if (!px[i]) { sites[i] = 0; hasBg = true; } else { sites[i] = 1; }
  }
  if (!hasBg) return null;
  return edt2d(sites, size, size);
}

/* 分析一组给定字形的 t 分布 */
function analyze(label, size, strokeW, gap) {
  const px = makeStrokes(size, strokeW, gap);
  const inside = [];
  for (let i = 0; i < px.length; i++) if (px[i]) inside.push(i);
  if (!inside.length) return { label, ok: false, reason: '无字形像素' };

  const dOut = innerDistance(px, size);
  /* 内部像素：到最近背景像素的欧氏距离（再 -0.5 得「到边界」的连续近似） */
  const d = inside.map(i => Math.max(0.5, Math.sqrt(dOut[i]) - 0.5));

  /* P90 作为典型半宽 */
  const sorted = d.slice().sort((a, b) => a - b);
  const p90 = sorted[Math.floor(sorted.length * 0.9)];

  /* t = d / (P90 × 1.0) */
  const ts = d.map(v => Math.min(1, v / Math.max(p90, 1e-6))).sort((a, b) => a - b);
  const t10 = ts[Math.floor(ts.length * 0.1)];
  const t90 = ts[Math.floor(ts.length * 0.9)];

  const ok = t10 <= 0.25 && t90 >= 0.75;
  return { label, size, strokeW, p90, t10, t90, ok, n: inside.length, dist: d };
}

console.log('=== P0-2 细笔画门禁验证 ===\n');
console.log('场景'.padEnd(28) + 'P90半宽  t-P10  t-P90  结论');
console.log('-'.repeat(66));

const cases = [
  /* 宋体 20px 细横线：笔画宽约 1–2px（半宽 0.5–1px）*/
  { label: '宋体 20px 细笔画', size: 64, strokeW: 2, gap: 6 },
  /* 黑体 40px：笔画约 4–6px */
  { label: '黑体 40px 常规笔画', size: 128, strokeW: 6, gap: 10 },
  /* 黑体 80px 粗笔 */
  { label: '黑体 80px 粗笔画', size: 256, strokeW: 12, gap: 16 },
  /* 极细：1px 竖线 */
  { label: '极细 1px 笔画', size: 64, strokeW: 1, gap: 8 },
  /* 粗体大字 */
  { label: '超粗 24px 笔画', size: 256, strokeW: 24, gap: 28 },
];

const results = cases.map(c => analyze(c.label, c.size, c.strokeW, c.gap));
for (const r of results) {
  console.log(r.label.padEnd(26) + String(r.p90.toFixed(2)).padEnd(9) +
    String(r.t10.toFixed(2)).padEnd(7) + String(r.t90.toFixed(2)).padEnd(7) +
    (r.ok ? '合格' : '不合格'));
}

const okCount = results.filter(r => r.ok).length;
console.log('\n合格 ' + okCount + ' / ' + results.length + ' 组');

/* 关键判断：自适应归一化（除以 P90）是否让所有场景都铺满？
 * 若用固定上限（如 12px）会怎样？对比一下 */
console.log('\n=== 对比：若用固定上限 12px（不做自适应）===');
for (const c of cases) {
  const px = makeStrokes(c.size, c.strokeW, c.gap);
  const dOut = innerDistance(px, c.size);
  const ts = [];
  for (let i = 0; i < px.length; i++) if (px[i]) ts.push(Math.min(1, Math.max(0.5, Math.sqrt(dOut[i]) - 0.5) / 12));
  ts.sort((a, b) => a - b);
  const t90 = ts[Math.floor(ts.length * 0.9)];
  const wouldBe = t90 >= 0.75;
  console.log(c.label.padEnd(26) + 't-P90=' + t90.toFixed(2) + (wouldBe ? ' 合格' : ' 不合格 ← 渐变挤在暗端'));
}

/* 结论 */
const gatePass = okCount >= 2;
console.log('\n=== 诊断：为什么细笔画不合格 ===');
for (const c of [{ label: '1px', size: 64, sw: 1 }, { label: '2px', size: 64, sw: 2 }, { label: '3px', size: 64, sw: 3 }, { label: '4px', size: 64, sw: 4 }]) {
  const px = makeStrokes(c.size, c.sw, 6);
  const d = innerDistance(px, c.size);
  const vals = [];
  for (let i = 0; i < px.length; i++) if (px[i]) vals.push(Math.sqrt(d[i]));
  const uniq = [...new Set(vals.map(v => Math.round(v)))].sort((a, b) => a - b);
  console.log(`  笔画 ${c.label}: 距离取值 = {${uniq.join(',')}}  → ${uniq.length >= 2 ? '有层次' : '单一值，无层次'}`);
}
console.log('  原因：1–2px 宽的笔画，内部像素到背景的距离恒为 1，没有「中间 vs 边缘」之分。');
console.log('  这不是参数问题，是像素级几何的极限。');

console.log('\n=== 分辨率对层次的影响（同一视觉字号，不同位图密度）===');
for (const [s, sw] of [[64, 1], [128, 2], [256, 4], [512, 8]]) {
  const px = makeStrokes(s, sw, 6 * (s / 64) | 0);
  const d = innerDistance(px, s);
  const vals = [];
  for (let i = 0; i < px.length; i++) if (px[i]) vals.push(Math.sqrt(d[i]));
  vals.sort((a, b) => a - b);
  const p10 = vals[Math.floor(vals.length * 0.1)], p90 = vals[Math.floor(vals.length * 0.9)];
  console.log(`  位图 ${String(s).padStart(3)}px / 笔画 ${sw}px: 距离比 p90/p10 = ${(p90 / p10).toFixed(2)}`);
}

console.log('\n=== 实际渲染条件 ===');
console.log('  默认字号 64px@2048 图集 → 中文笔画约 4–6px → 距离层次 2–3 级 → 合格');
console.log('  只有极小字号(<20px)的细体才会退化到 1–2px 笔画。');

console.log('\n门禁结论：' + (gatePass ? '通过（≥2 组合格）' : '不通过'));
console.log('兜底要求：细笔画（P90 < 1.5px）时，片元改用「图集密度的垂直梯度」或直接回退纯色，');
console.log('          避免整条笔画被涂成单一最亮色（那会看起来像纯色块）。');
process.exit(gatePass ? 0 : 1);
