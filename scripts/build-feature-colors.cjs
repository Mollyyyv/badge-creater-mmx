/*!
 * build-feature-colors.cjs — 从材质图提取 5 个特征色，生成 js/text-materials.js
 *
 * 用法：node scripts/build-feature-colors.cjs [--check]
 *   --check  只打印结果，不写文件
 *
 * 算法：k-means（k=5，k-means++ 初始化，固定随机种子保证可复现）
 *   → 按亮度升序 → 归一化到 0..1。
 *
 * 为什么用 k-means 而不是分位数取色：
 *   分位数按亮度切片，同一明暗层里的不同色相会混在一起（实测 5% 与 23% 分位取到同一色）。
 *   k-means 按 RGB 距离聚类，能真正分出暗部 / 中间调 / 亮部。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, '图片', '材质');
const OUT = path.join(ROOT, 'js', 'text-materials.js');

/* ---------------- PNG 解码（8-bit RGB/RGBA，非隔行） ---------------- */
function decodePng(buf) {
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9];
      if (data[12] !== 0) throw new Error('interlaced PNG not supported');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8) throw new Error('bit depth ' + bitDepth + ' not supported');
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : -1;
  if (ch < 0) throw new Error('color type ' + colorType + ' not supported');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const ft = raw[p++];
    const line = raw.slice(p, p + stride); p += stride;
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const b = prev[x];
      const c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      }
      cur[x] = v & 0xff;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { w, h, ch, data: out };
}

/* ---------------- 确定性随机（LCG） ---------------- */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/* ---------------- k-means++ ---------------- */
function kmeans(samples, k, iters, seed) {
  const rng = makeRng(seed);
  const dist2 = (a, b) => (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2;
  const cents = [samples[Math.floor(rng() * samples.length)].slice()];
  while (cents.length < k) {
    let tot = 0;
    const d2 = samples.map(s => { let m = Infinity; for (const c of cents) m = Math.min(m, dist2(s, c)); tot += m; return m; });
    let r = rng() * tot, i = 0;
    while (i < d2.length - 1 && r > d2[i]) { r -= d2[i]; i++; }
    cents.push(samples[i].slice());
  }
  const assign = new Array(samples.length).fill(0);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < samples.length; i++) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < k; c++) { const d = dist2(samples[i], cents[c]); if (d < bd) { bd = d; best = c; } }
      assign[i] = best;
    }
    for (let c = 0; c < k; c++) {
      let n = 0, sr = 0, sg = 0, sb = 0;
      for (let i = 0; i < samples.length; i++) if (assign[i] === c) { n++; sr += samples[i][0]; sg += samples[i][1]; sb += samples[i][2]; }
      if (n) cents[c] = [sr / n, sg / n, sb / n];
    }
  }
  return cents.map(c => c.map(Math.round));
}

function extract(file) {
  const img = decodePng(fs.readFileSync(path.join(SRC_DIR, file)));
  const step = Math.max(1, Math.floor(Math.sqrt(img.w * img.h / 6000)));
  const samples = [];
  for (let y = 0; y < img.h; y += step) {
    for (let x = 0; x < img.w; x += step) {
      const o = (y * img.w + x) * img.ch;
      if (img.ch === 4 && img.data[o + 3] < 128) continue;
      samples.push([img.data[o], img.data[o + 1], img.data[o + 2]]);
    }
  }
  const L = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const cents = kmeans(samples, 5, 12, 20261203).sort((a, b) => L(a) - L(b));
  return cents;
}

/* ---------------- 材质定义（顺序即 LUT 槽序，不可随意调换） ---------------- */
const DEFS = [
  { id: 'brushed-copper', name: '拉丝铜', file: '铜.png', gradStrength: 1.0, gradContrast: 1.00, desc: '暖铜 · 拉丝金属' },
  { id: 'brushed-silver', name: '拉丝银', file: '银.png', gradStrength: 1.0, gradContrast: 1.00, desc: '冷银 · 高频拉丝' },
  { id: 'gold-foil', name: '金箔', file: '金.png', gradStrength: 1.0, gradContrast: 1.05, desc: '金箔 · 褶皱高光' },
  { id: 'wood-grain', name: '木纹', file: '木制.png', gradStrength: 1.1, gradContrast: 1.10, desc: '暖棕木纹 · 哑光' },
  { id: 'diamond-facet', name: '钻石切面', file: '钻石材质.png', gradStrength: 0.9, gradContrast: 1.15, desc: '钻石碎面 · 高亮' },
  { id: 'lazer-holo', name: '镭射幻彩', file: '全息幻彩.png', gradStrength: 0.8, gradContrast: 0.95, desc: '镭射 · 跨色相渐变' },
  { id: 'platinum', name: '铂金', file: '铂金.png', gradStrength: 1.2, gradContrast: 1.10, desc: '镜面铂金 · 强对比' },
];

const results = [];
for (const d of DEFS) {
  const f = path.join(SRC_DIR, d.file);
  if (!fs.existsSync(f)) { console.error('缺少源图：' + d.file); continue; }
  const stops = extract(d.file).map(c => c.map(v => +(v / 255).toFixed(6)));
  const lumArr = stops.map(c => Math.round(0.2126 * c[0] * 255 + 0.7152 * c[1] * 255 + 0.0722 * c[2] * 255));
  results.push({ ...d, stops });
  console.log(`${d.name.padEnd(6)} L=[${lumArr.join(',')}]  ` +
    stops.map(c => '#' + c.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')).join(' '));
}

if (process.argv.includes('--check')) {
  console.log('\n--check：未写入文件');
  process.exit(0);
}

/* ---------------- 生成 js/text-materials.js ---------------- */
const fmtStop = s => '[' + s.map(v => v.toFixed(6)).join(', ') + ']';
const body = results.map(r => `    {
      id: ${JSON.stringify(r.id)},
      name: ${JSON.stringify(r.name)},
      // 5 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        ${r.stops.map(fmtStop).join(',\n        ')},
      ],
      gradStrength: ${r.gradStrength},
      gradContrast: ${r.gradContrast},
      src: ${JSON.stringify('图片/材质/' + r.file)},
      desc: ${JSON.stringify(r.desc)},
    },`).join('\n');

const src = `/*!
 * text-materials.js — 文本材质特征色表（v2：特征色径向渐变）
 *
 * ⚠ 本文件由 scripts/build-feature-colors.cjs 生成，请勿手改。
 *    重新生成：node scripts/build-feature-colors.cjs
 *
 * 每个材质 5 个特征色（k-means，k=5），按亮度升序：stops[0] 最暗 → stops[4] 最亮。
 * 文本片元不采样贴图，而是按「到笔画边界的距离」在 5 色之间插值：
 *   越靠笔画中心 → 越亮（stops[4]），越贴边 → 越暗（stops[0]）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /** 材质表。顺序即色表槽序（index），追加只能放末尾。 */
  const TEXT_MATERIALS = [
${body}
  ];

  /** 每材质占用色表的 texel 数 */
  const STRIDE = 5;
  /** 色表纹理宽度 */
  const LUT_W = 256;

  /** 材质 id → 槽序；未知返回 -1（调用方回退纯色） */
  function indexOf(id) {
    if (typeof id !== 'string' || !id) return -1;
    for (let i = 0; i < TEXT_MATERIALS.length; i++) {
      if (TEXT_MATERIALS[i].id === id) return i;
    }
    return -1;
  }

  /**
   * 5 点分段线性插值（与片元 GLSL ramp5 逐式对应）。
   * 用 smoothstep 过渡：线性插值会在色点处出现可见折线，金属高光本应平滑衰减。
   * @param {number} t 0..1（越界 clamp）
   * @param {number[][]} stops 5 个 [r,g,b]（0..1）
   * @returns {number[]} [r,g,b]
   */
  function ramp5Js(t, stops) {
    const sstep = (a, b, x) => {
      const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return u * u * (3 - 2 * u);
    };
    const x = Math.min(1, Math.max(0, +t || 0));
    const mix = (p, q, u) => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
    const seg = (i) => mix(stops[i], stops[i + 1], sstep(0.25 * i, 0.25 * (i + 1), x));
    /* 与 GLSL 相同的「选中所在段」逻辑：只取 t 落入的那一段 */
    const k = Math.min(3, Math.floor(x / 0.25));
    return seg(x >= 1 ? 3 : k);
  }

  /**
   * 打包色表纹理：256×1 RGBA8，每材质 5 个 texel（RGB = 色值，A = 255）。
   * 片元用 texture2D(uColorLut, vec2((matIdx*5 + i + 0.5)/256, 0.5)) 采样。
   * @returns {{pixels: Uint8Array, res: number, stride: number}}
   */
  function colorLutPixels() {
    const px = new Uint8Array(LUT_W * 4);
    const n = Math.min(TEXT_MATERIALS.length, Math.floor(LUT_W / STRIDE));
    for (let m = 0; m < n; m++) {
      const stops = TEXT_MATERIALS[m].stops || [];
      for (let i = 0; i < STRIDE; i++) {
        const c = stops[Math.min(i, stops.length - 1)] || [0.5, 0.5, 0.5];
        const o = (m * STRIDE + i) * 4;
        px[o] = Math.round(Math.min(1, Math.max(0, c[0])) * 255);
        px[o + 1] = Math.round(Math.min(1, Math.max(0, c[1])) * 255);
        px[o + 2] = Math.round(Math.min(1, Math.max(0, c[2])) * 255);
        px[o + 3] = 255;
      }
    }
    return { pixels: px, res: LUT_W, stride: STRIDE };
  }

  NS.textMaterials = { TEXT_MATERIALS, STRIDE, LUT_W, indexOf, ramp5Js, colorLutPixels };
})();
`;

fs.writeFileSync(OUT, src, 'utf8');
console.log('\n已写入 ' + path.relative(ROOT, OUT) + '（' + results.length + ' 种材质，' +
  Buffer.byteLength(src, 'utf8') + ' 字节）');
