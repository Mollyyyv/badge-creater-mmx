/*!
 * mat-stats.cjs — 材质样张的离线指标计算（纯 Node，不依赖浏览器）
 *
 * 用途：把「手动导出的 PNG」或「截图」变成方案里 M1/M2/M3/M6 需要的数字，
 *       因此在 CDP 不可用的环境里也能验收。所有口径与方案 00 总册第 1.3 节一致。
 *
 * 用法：
 *   node scripts/mat-stats.cjs .screenshots/mat/*.png
 *   node scripts/mat-stats.cjs --pair a.png b.png      # 只算两张的 ΔE00
 *
 * 输出（每张图）：
 *   pixels      图案区像素数（α>0.9；无 α 通道时取全图）
 *   meanRGB     图案区均值 RGB（0..255）
 *   lab         均值色 CIELAB
 *   lsd         相对亮度 Y 的标准差（0..1）  → M6 粗糙度可见度、A/ D3 碎面可见度
 *   hiRatio     Y>0.7 的像素占比              → M1b(iii) 亮部占比、D2 不过曝
 *   sparkDensity 3×3 邻域内 Y > 邻域均值+0.06 的像素数 / 1e6 px → M2 / D1 碎光密度
 *   cover       α>0.9 占比（画面/画布被图案覆盖的比例）
 */
'use strict';
const fs = require('fs');
const path = require('path');

let PNG;
for (const p of ['pngjs', '../server/node_modules/pngjs', path.join(__dirname, '..', 'server', 'node_modules', 'pngjs')]) {
  try { PNG = require(p).PNG; break; } catch (e) { /* try next */ }
}
if (!PNG) { console.error('找不到 pngjs（应在 server/node_modules/pngjs）'); process.exit(2); }

/* ---------- 色彩：sRGB → CIELAB，CIEDE2000 ---------- */
function srgbToLab(rgb) {
  const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const [r, g, b] = rgb.map(f);
  const X = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const Y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const Z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const g2 = t => t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16 / 116);
  const fx = g2(X), fy = g2(Y), fz = g2(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function ciede2000(lab1, lab2) {
  const [L1, a1, b1] = lab1, [L2, a2, b2] = lab2;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Math.pow(Cb, 7) / (Math.pow(Cb, 7) + Math.pow(25, 7))));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const h1p = (Math.atan2(b1, a1p) * 180 / Math.PI + 360) % 360;
  const h2p = (Math.atan2(b2, a2p) * 180 / Math.PI + 360) % 360;
  const dLp = L2 - L1, dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) { dhp = h2p - h1p; if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360; }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(dhp * Math.PI / 360);
  const Lbp = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
  let hbp;
  if (C1p * C2p === 0) hbp = h1p + h2p;
  else if (Math.abs(h1p - h2p) > 180) hbp = (h1p + h2p + 360) / 2;
  else hbp = (h1p + h2p) / 2;
  const T = 1 - 0.17 * Math.cos((hbp - 30) * Math.PI / 180) + 0.24 * Math.cos(2 * hbp * Math.PI / 180)
    + 0.32 * Math.cos((3 * hbp + 6) * Math.PI / 180) - 0.20 * Math.cos((4 * hbp - 63) * Math.PI / 180);
  const dTheta = 30 * Math.exp(-Math.pow((hbp - 275) / 25, 2));
  const Rc = 2 * Math.sqrt(Math.pow(Cbp, 7) / (Math.pow(Cbp, 7) + Math.pow(25, 7)));
  const Sl = 1 + 0.015 * Math.pow(Lbp - 50, 2) / Math.sqrt(20 + Math.pow(Lbp - 50, 2));
  const Sc = 1 + 0.045 * Cbp, Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(2 * dTheta * Math.PI / 180) * Rc;
  return Math.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh));
}

/* ---------- 单图统计 ---------- */
function analyze(file) {
  const png = PNG.sync.read(fs.readFileSync(file));
  const { width: w, height: h, data } = png;
  const n = w * h;
  const hasAlpha = png.alpha === true;
  const pick = i => !hasAlpha || data[i + 3] > 230;

  const luma = new Float32Array(n);
  let count = 0, sr = 0, sg = 0, sb = 0, hi = 0, sumY = 0, sumY2 = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (!pick(i)) { luma[p] = -1; continue; }
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const Y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    luma[p] = Y;
    count++; sr += r; sg += g; sb += b;
    sumY += Y; sumY2 += Y * Y;
    if (Y > 0.7) hi++;
  }
  if (!count) return { file, pixels: 0 };
  const mean = [sr / count, sg / count, sb / count];
  const lsd = Math.sqrt(Math.max(0, sumY2 / count - (sumY / count) ** 2));

  /* 碎光密度：3×3 邻域内 Y 比邻域均值高 6% 以上的像素 */
  let spark = 0, considered = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (luma[p] < 0) continue;
      considered++;
      let s = 0, ok = true;
      for (let dy = -1; dy <= 1 && ok; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const q = (y + dy) * w + (x + dx);
          if (luma[q] < 0) { ok = false; break; }
          s += luma[q];
        }
      }
      if (!ok) continue;
      if (luma[p] > s / 9 + 0.06) spark++;
    }
  }
  return {
    file: path.basename(file),
    w, h,
    pixels: count,
    meanRGB: mean.map(v => +v.toFixed(1)),
    lab: srgbToLab(mean).map(v => +v.toFixed(1)),
    lsd: +lsd.toFixed(4),
    hiRatio: +(hi / count).toFixed(4),
    sparkDensity: +(spark / Math.max(1, considered) * 1e6).toFixed(1),
    cover: +(count / n).toFixed(4),
  };
}

/* ---------- 入口 ---------- */
const argv = process.argv.slice(2).filter(a => a !== '--pair');
const pairMode = process.argv.includes('--pair');
if (!argv.length) {
  console.error('用法：node scripts/mat-stats.cjs <png...>   或   --pair a.png b.png');
  process.exit(2);
}
const rows = argv.map(f => {
  if (!fs.existsSync(f)) { console.error('找不到文件：' + f); process.exit(2); }
  return analyze(f);
});

if (pairMode) {
  if (rows.length !== 2) { console.error('--pair 需要恰好两张图'); process.exit(2); }
  const d = ciede2000(rows[0].lab, rows[1].lab);
  console.log(`ΔE00(${rows[0].file}, ${rows[1].file}) = ${d.toFixed(2)}`);
  console.log(`  L* ${rows[0].lab[0]} vs ${rows[1].lab[0]}   lsd ${rows[0].lsd} vs ${rows[1].lsd}` +
    `   hiRatio ${rows[0].hiRatio} vs ${rows[1].hiRatio}`);
  process.exit(0);
}

console.log('\n文件'.padEnd(30) + '像素'.padStart(9) + '均值RGB'.padStart(18) + 'L*'.padStart(7)
  + 'lsd'.padStart(8) + 'hiRatio'.padStart(9) + 'spark/1e6'.padStart(11) + 'cover'.padStart(8));
for (const r of rows) {
  if (!r.pixels) { console.log(`  ${r.file} — 无图案像素（α>0.9 为空）`); continue; }
  console.log('  ' + r.file.padEnd(28)
    + String(r.pixels).padStart(9)
    + `(${r.meanRGB.join(',')})`.padStart(18)
    + String(r.lab[0]).padStart(7)
    + String(r.lsd).padStart(8)
    + String(r.hiRatio).padStart(9)
    + String(r.sparkDensity).padStart(11)
    + String(r.cover).padStart(8));
}

if (rows.length > 1) {
  console.log('\n两两 ΔE00（均值色）：');
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (!rows[i].pixels || !rows[j].pixels) continue;
      console.log(`  ${rows[i].file} vs ${rows[j].file}: ${ciede2000(rows[i].lab, rows[j].lab).toFixed(2)}`);
    }
  }
}
