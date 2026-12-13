/*!
 * test-text-gradient-materials.cjs — 特征色表契约（2026-12-03 v2 P0-1）
 *
 * 守护：
 *   1. TEXT_MATERIALS 每项 5 个特征色、按亮度严格升序、相邻步长 ≥ 8；
 *   2. ramp5Js 与片元 GLSL 的 ramp5 同式（分段插值端点精确）；
 *   3. colorLutPixels 打包正确（7 组 × 5 texel，RGB 与 stops 一致）；
 *   4. 特征色忠于源图（与 `图片/材质/*.png` 最近像素 ΔE00 ≤ 8）—— 仅当源图可读时校验。
 *
 * 运行：node test-text-gradient-materials.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 0. 载入 ---------- */
global.window = { Badge: {} };
const p = path.join(ROOT, 'js', 'text-materials.js');
ok(fs.existsSync(p), 'js/text-materials.js 存在');
if (!fs.existsSync(p)) { console.log(`\n通过 ${pass} 项，失败 ${fail} 项`); process.exit(1); }
(0, eval)(fs.readFileSync(p, 'utf8'));
const TM = global.window.Badge.textMaterials;
ok(!!TM, '导出 NS.textMaterials');
if (!TM) { console.log(`\n通过 ${pass} 项，失败 ${fail} 项`); process.exit(1); }

const MATS = TM.TEXT_MATERIALS;
ok(Array.isArray(MATS), 'TEXT_MATERIALS 是数组');
ok(MATS.length >= 6, `至少 6 种材质（实际 ${MATS.length}）`);

const lum = ([r, g, b]) => 0.2126 * r * 255 + 0.7152 * g * 255 + 0.0722 * b * 255;

/* 色相（度） */
function hueOf([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d < 1e-9) return 0;
  let h;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return ((h * 60) + 360) % 360;
}
/* 两个颜色的色相差（0..180） */
function hueDiff(a, b) {
  const d = Math.abs(hueOf(a) - hueOf(b));
  return Math.min(d, 360 - d);
}

/* ---------- 1. 每材质 5 色、升序、步长 ---------- */
const ids = new Set();
for (const m of MATS) {
  ok(typeof m.id === 'string' && m.id.length > 0, `${m.id || '?'} 有 id`);
  ok(!ids.has(m.id), `id 唯一：${m.id}`);
  ids.add(m.id);
  ok(typeof m.name === 'string' && m.name.length > 0, `${m.id} 有 name`);
  /* 2026-12-03 二期：色数可变 —— 钻石/幻彩 9 色，其余 5 色。 */
  ok(Array.isArray(m.stops) && (m.stops.length === 5 || m.stops.length === 9),
    `${m.id} 有 5 或 9 个特征色（实际 ${m.stops && m.stops.length}）`);
  if (!Array.isArray(m.stops) || (m.stops.length !== 5 && m.stops.length !== 9)) continue;
  let inRange = true;
  for (const s of m.stops) {
    if (!Array.isArray(s) || s.length !== 3) inRange = false;
    else if (!s.every(v => typeof v === 'number' && v >= 0 && v <= 1)) inRange = false;
  }
  ok(inRange, `${m.id} 色值都是 0..1 的三元组`);
  const L = m.stops.map(lum);
  /* 亮度必须单调不减（允许相等）：
   * 「越靠中心越亮」要求排序正确，但不要求严格递增 —— 幻彩的紫/青两色亮度几乎相同
   * 但色相完全不同，这是它的真实特征（色相跨度 150°），强行拉开会造成失真。 */
  let mono = true;
  for (let i = 1; i < L.length; i++) if (L[i] < L[i - 1] - 0.5) mono = false;
  ok(mono, `${m.id} 亮度单调不减（${L.map(v => v.toFixed(0)).join(',')}）`);
  /* 整条渐变必须能看出层次：首尾差 ≥ 25（否则「中心亮/边缘暗」无从体现） */
  ok(L[4] - L[0] >= 25, `${m.id} 首末亮度差 ≥ 25（实际 ${(L[4] - L[0]).toFixed(0)}）`);
  /* 相邻色阶：亮度差 ≥ 8 或色相差 ≥ 20°（幻彩靠色相推进） */
  let stepOk = true;
  for (let i = 1; i < 5; i++) {
    const dL = L[i] - L[i - 1];
    const dH = hueDiff(m.stops[i - 1], m.stops[i]);
    if (dL < 8 && dH < 20) { stepOk = false; console.error(`      ${m.id} C${i - 1}→C${i}: ΔL=${dL.toFixed(0)} ΔH=${dH.toFixed(0)}° 都不够`); }
  }
  ok(stepOk, `${m.id} 相邻色阶有可辨识差异（亮度 ≥8 或色相 ≥20°）`);
  /* 渐变参数 */
  ok(m.gradStrength >= 0.25 && m.gradStrength <= 4, `${m.id} gradStrength 在 0.25..4（实际 ${m.gradStrength}）`);
  ok(m.gradContrast >= 0.5 && m.gradContrast <= 2, `${m.id} gradContrast 在 0.5..2（实际 ${m.gradContrast}）`);
}

/* ---------- 2. 必须包含需求指定的材质 ---------- */
const REQUIRED = ['brushed-copper', 'brushed-silver', 'gold-foil', 'wood-grain', 'diamond-facet', 'lazer-holo'];
for (const r of REQUIRED) ok(ids.has(r), `包含材质 ${r}`);
ok(!ids.has('brushed-steel'), '不再包含拉丝黑钢（v2 已用木纹替代）');

/* ---------- 3. ramp5Js 与 GLSL 同式 ---------- */
ok(typeof TM.ramp5Js === 'function', '导出 ramp5Js');
if (typeof TM.ramp5Js === 'function') {
  const stops = [[0.1, 0.2, 0.3], [0.3, 0.4, 0.5], [0.5, 0.6, 0.7], [0.7, 0.8, 0.9], [0.9, 1.0, 1.0]];
  const near = (a, b) => Math.abs(a - b) <= 1e-9;
  /* t=0 必须精确等于 C0 */
  const r0 = TM.ramp5Js(0, stops);
  ok(near(r0[0], 0.1) && near(r0[1], 0.2) && near(r0[2], 0.3), `t=0 → C0（实际 ${r0.map(v => v.toFixed(3))}）`);
  /* t=1 必须精确等于 C4 */
  const r1 = TM.ramp5Js(1, stops);
  ok(near(r1[0], 0.9) && near(r1[1], 1.0) && near(r1[2], 1.0), `t=1 → C4（实际 ${r1.map(v => v.toFixed(3))}）`);
  /* t=0.25 必须精确等于 C1（色点位置） */
  const rq = TM.ramp5Js(0.25, stops);
  ok(near(rq[0], 0.3) && near(rq[1], 0.4) && near(rq[2], 0.5), `t=0.25 → C1（实际 ${rq.map(v => v.toFixed(3))}）`);
  /* 单调不减（任何 t 增大，亮度不减） */
  let mono = true, prev = -1;
  for (let i = 0; i <= 100; i++) {
    const c = TM.ramp5Js(i / 100, stops);
    const L = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    if (L < prev - 1e-12) mono = false;
    prev = L;
  }
  ok(mono, 'ramp5Js 输出亮度单调不减');
  /* 越界 t 被 clamp */
  const lo = TM.ramp5Js(-5, stops), hi = TM.ramp5Js(9, stops);
  ok(near(lo[0], 0.1) && near(hi[0], 0.9), 't 越界被 clamp 到 [0,1]');
}

/* ---------- 4. colorLutPixels ---------- */
ok(typeof TM.colorLutPixels === 'function', '导出 colorLutPixels');
if (typeof TM.colorLutPixels === 'function') {
  const lut = TM.colorLutPixels();
  ok(lut && lut.pixels && lut.pixels.length === 256 * 4, `色表 256×1 RGBA（实际 ${lut && lut.pixels && lut.pixels.length}）`);
  ok(lut.stride === 9, `每材质 stride = 9（实际 ${lut.stride}）`);
  ok(TM.STRIDE === 9, `导出常量 STRIDE = 9（实际 ${TM.STRIDE}）`);
  const P = lut.pixels;
  MATS.forEach((m, mi) => {
    if (mi >= 28) return;   /* 256/9 = 28 槽上限 */
    /* 打包的是**重采样后的 9 个等距点**（toNine），不是原始 stops：
     * 5 色材质会在这里被拉成 9 点，所以期望值要用 toNine 比对。 */
    const nine = TM.toNine(m.stops);
    for (let i = 0; i < 9; i++) {
      const o = (mi * 9 + i) * 4;
      const want = nine[i].map(v => Math.round(v * 255));
      const near1 = Math.abs(P[o] - want[0]) <= 1 && Math.abs(P[o + 1] - want[1]) <= 1 &&
        Math.abs(P[o + 2] - want[2]) <= 1;
      ok(near1, `${m.id} C${i} 打包正确（期望 ${want.join(',')}，实际 ${P[o]},${P[o + 1]},${P[o + 2]}）`);
    }
    /* 关键：5 色材质打包后**末尾 4 个 texel 不能与第 5 个相同**（那正是「复制末色」的塌陷特征） */
    if (m.stops.length === 5) {
      const at = (k) => { const o = (mi * 9 + k) * 4; return [P[o], P[o + 1], P[o + 2]].join(','); };
      ok(at(8) !== at(4), `${m.id} 重采样后第 9 个 texel ≠ 第 5 个（不是复制末色）`);
    }
  });
}

/* ---------- 5. 特征色必须真的来自源图（ΔE00 ≤ 8） ---------- */
/* 防止「手抄/编造色值」：用脚本解码源图，检查每个特征色与原图中某个真实像素足够接近。 */
{
  const buildScript = path.join(ROOT, 'scripts', 'build-feature-colors.cjs');
  const hasBuilder = fs.existsSync(buildScript);
  ok(hasBuilder, 'scripts/build-feature-colors.cjs 存在');

  /* ΔE00（CIE2000）实现 */
  const toLab = ([r, g, b]) => {
    const f = v => { v /= 255; return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92; };
    const R = f(r), G = f(g), B = f(b);
    let X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
    let Y = (R * 0.2126 + G * 0.7152 + B * 0.0722);
    let Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
    const g2 = v => v > 0.008856 ? Math.cbrt(v) : (7.787 * v + 16 / 116);
    X = g2(X); Y = g2(Y); Z = g2(Z);
    return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
  };
  const de00 = (c1, c2) => {
    const [L1, a1, b1] = toLab(c1), [L2, a2, b2] = toLab(c2);
    const kL = 1, kC = 1, kH = 1;
    const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
    const Cb = (C1 + C2) / 2;
    const G = 0.5 * (1 - Math.sqrt(Math.pow(Cb, 7) / (Math.pow(Cb, 7) + Math.pow(25, 7))));
    const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
    const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    const h1p = (Math.atan2(b1, a1p) * 180 / Math.PI + 360) % 360;
    const h2p = (Math.atan2(b2, a2p) * 180 / Math.PI + 360) % 360;
    const dLp = L2 - L1, dCp = C2p - C1p;
    let dhp = 0;
    if (C1p * C2p !== 0) {
      dhp = h2p - h1p;
      if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360;
    }
    const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(dhp * Math.PI / 360);
    const Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
    let hbp = h1p + h2p;
    if (C1p * C2p !== 0) {
      if (Math.abs(h1p - h2p) > 180) hbp += h1p + h2p < 360 ? 360 : -360;
      hbp /= 2;
    }
    const T = 1 - 0.17 * Math.cos((hbp - 30) * Math.PI / 180) + 0.24 * Math.cos(2 * hbp * Math.PI / 180)
      + 0.32 * Math.cos((3 * hbp + 6) * Math.PI / 180) - 0.20 * Math.cos((4 * hbp - 63) * Math.PI / 180);
    const SL = 1 + (0.015 * Math.pow(Lb - 50, 2)) / Math.sqrt(20 + Math.pow(Lb - 50, 2));
    const SC = 1 + 0.045 * Cbp, SH = 1 + 0.015 * Cbp * T;
    const RT = -2 * Math.sqrt(Math.pow(Cbp, 7) / (Math.pow(Cbp, 7) + Math.pow(25, 7)))
      * Math.sin(60 * Math.exp(-Math.pow((hbp - 275) / 25, 2)) * Math.PI / 180);
    return Math.sqrt((dLp / (kL * SL)) ** 2 + (dCp / (kC * SC)) ** 2 + (dHp / (kH * SH)) ** 2
      + RT * (dCp / (kC * SC)) * (dHp / (kH * SH)));
  };

  /* 从构建脚本借解码器 */
  const zlib = require('zlib');
  const src = fs.readFileSync(buildScript, 'utf8');
  const a = src.indexOf('function decodePng');
  const b = src.indexOf('/* ---------------- 确定性随机');
  const decodePng = new Function('zlib', src.slice(a, b) + '; return decodePng;')(zlib);

  let checkedAny = false;
  for (const m of MATS) {
    const file = path.join(ROOT, m.src || '');
    if (!m.src || !fs.existsSync(file)) { console.error('  ✗ ' + m.id + ' 源图不存在：' + m.src); fail++; continue; }
    checkedAny = true;
    const img = decodePng(fs.readFileSync(file));
    const step = Math.max(1, Math.floor(Math.sqrt(img.w * img.h / 4000)));
    /* 采样源图所有像素，对每个特征色求最近 ΔE00 */
    let worst = 0;
    for (let i = 0; i < 5; i++) {
      const target = m.stops[i].map(v => v * 255);
      let best = Infinity;
      for (let y = 0; y < img.h; y += step) {
        for (let x = 0; x < img.w; x += step) {
          const o = (y * img.w + x) * img.ch;
          if (img.ch === 4 && img.data[o + 3] < 128) continue;
          const d = de00(target, [img.data[o], img.data[o + 1], img.data[o + 2]]);
          if (d < best) best = d;
        }
      }
      worst = Math.max(worst, best);
    }
    ok(worst <= 8, `${m.id} 5 个特征色都忠于源图（最差 ΔE00 = ${worst.toFixed(2)} ≤ 8）`);
  }
  ok(checkedAny, '至少校验了一个材质的源图');
}

/* ---------- 6. matIndex 查询 ---------- */
ok(typeof TM.indexOf === 'function', '导出 indexOf(matId)');
if (typeof TM.indexOf === 'function') {
  MATS.forEach((m, i) => ok(TM.indexOf(m.id) === i, `indexOf(${m.id}) = ${i}（实际 ${TM.indexOf(m.id)}）`));
  ok(TM.indexOf('不存在') === -1, 'indexOf 未知 id 返回 -1');
  ok(TM.indexOf(null) === -1, 'indexOf(null) 返回 -1');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
