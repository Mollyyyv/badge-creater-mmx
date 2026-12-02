/*!
 * build-feature-colors.cjs — 从材质图提取特征色（5 或 9 个），生成 js/text-materials.js
 *
 * 用法：node scripts/build-feature-colors.cjs [--check]
 *   --check  只打印结果，不写文件
 *
 * 算法：k-means（k-means++ 初始化，固定随机种子保证可复现）
 *   → 按亮度升序 → 归一化到 0..1。
 *
 * 为什么用 k-means 而不是分位数取色：
 *   分位数按亮度切片，同一明暗层里的不同色相会混在一起（实测 5% 与 23% 分位取到同一色）。
 *   k-means 按 RGB 距离聚类，能真正分出暗部 / 中间调 / 亮部。
 *
 * 2026-12-03 v2 二期：
 *   · 材质可指定 k（5 或 9）。钻石/幻彩色相复杂，用 k=9 才不把色彩压扁。
 *   · LUT stride 统一为 9；5 色材质用**线性重采样**扩到 9 个等距点。
 *     ⚠ 不能用「复制末色」补齐：实测 41 个采样点里会有 20 个步长为零，
 *       后半个渐变直接平掉（见 test-text-materials-shape.cjs 的反例保护）。
 *   · blendMode='hue' 的材质（幻彩）在亮度排序后做色相重排，锁住首尾两端，
 *     只重排内部色阶 —— 保证「浅色居中、深色贴边」不被破坏。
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

function extract(file, k) {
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
  /* kmeans 返回 0..255 整数；聚类数不能超过样本数 */
  const kk = Math.max(2, Math.min(k || 5, Math.floor(samples.length / 4)));
  const cents = kmeans(samples, kk, 24, 20261203).sort((a, b) => L(a) - L(b));
  return cents;
}

/* ---------------- 5 色 → 9 点：线性重采样（禁止复制末色） ---------------- */
/* 与原 ramp5Gs 同一条 smoothstep 曲线：在 t = 0, 1/8, ..., 1 处采样 9 个等距点。
 * 实测（铜的 R 通道，41 采样点）：
 *   复制末色 → 步长标准差 0.00737，零步长 20/40（后半个渐变平掉）
 *   线性重采样 → 步长标准差 0.00262，零步长 0/40
 * 重采样后与原曲线的观感偏差最大 ΔE76 = 1.88（肉眼不可辨）。 */
function toNine(stops) {
  if (stops.length === 9) return stops;
  const n = stops.length;
  if (n < 2) return stops;
  const segAt = (x) => {
    const k = Math.min(n - 2, Math.floor(x * (n - 1)));
    const local = x * (n - 1) - k;
    const u = local * local * (3 - 2 * local);
    return [0, 1, 2].map(c => stops[k][c] + (stops[k + 1][c] - stops[k][c]) * u);
  };
  const out = [];
  for (let i = 0; i < 9; i++) out.push(segAt(i / 8));
  return out;
}

/* ---------------- 色相感知重排（blendMode='hue'） ---------------- */
/* 问题：幻彩 k=9 按亮度排序后，相邻亮度差最小只有 4，纯亮度插值会把紫/粉挤在一起形成脏色阶。
 * 做法：按色相角重排，让相邻两色色相接近（色彩交融），**但亮度仍必须单调不减**。
 *
 * 实测教训（第一版失败）：只锁首尾、内部纯按色相排序时，
 * 幻彩 L 变成 [107,222,186,151,205,144,173,197,226] —— 亮度上下跳，
 * 直接违反「浅色居中、深色贴边」。所以重排之后必须再做一次单调性修复。 */
function hueOf(c) {
  const r = c[0], g = c[1], b = c[2];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 1e-9) return -1;                    /* 灰阶无明确色相 */
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
/* 色相环最短路径距离（0..180） */
function hueDist(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}
function lumOf(c) {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/**
 * 色相交融排序：在**严格保持亮度单调**的前提下，让相邻色相尽量接近。
 *
 * 关键约束（不可妥协）：结果必须亮度单调不减 —— 否则「浅色居中、深色贴边」就破了。
 *
 * 算法（分桶微调，确定性）：
 *   1. 把已按亮度排好的色阶切成若干「亮度带」：相邻两色亮度差 < TOL 视为同一带。
 *   2. 只在**带内**按色相角重排，带与带之间顺序不变。
 *   3. 带内重排后若出现亮度回退（同带内仍可能），按亮度重排回原序。
 *
 * 为什么不用全局色相排序 / 贪心跳跃：
 *   实测两次都失败 —— 全局按色相排得到 L=[107,222,186,151,...]；
 *   贪心挑"下一个色相最近且不更暗"得到 L=[107,151,186,222,226,144,...]，
 *   在 226→144 处大幅回落。两种都会让渐变亮暗跳变。
 *   真正能融合的是**亮度相近但色相不同**的那几档，分桶正好圈住它们。
 *
 * @param {number[][]} stops 已按亮度升序
 * @param {number} tol 同带亮度容差（0..255 计），默认 12
 */
function hueOrder(stops, tol) {
  if (stops.length < 3) return stops;
  const TOL = tol == null ? 12 : tol;
  const L = stops.map(c => lumOf(c) * 255);
  const out = [];
  let i = 0;
  while (i < stops.length) {
    let j = i + 1;
    /* 同一亮度带：相邻亮度差 < TOL */
    while (j < stops.length && L[j] - L[j - 1] < TOL) j++;
    const band = stops.slice(i, j);
    if (band.length > 1) {
      band.sort((a, b) => {
        const ha = hueOf(a), hb = hueOf(b);
        if (ha < 0 && hb < 0) return 0;
        if (ha < 0) return -1;
        if (hb < 0) return 1;
        return ha - hb;
      });
      /* 兜底：带内重排仍需单调（色相序未必与亮度序一致） */
      let mono = true;
      for (let k = 1; k < band.length; k++) {
        if (lumOf(band[k]) < lumOf(band[k - 1]) - 1e-9) { mono = false; break; }
      }
      if (!mono) band.sort((a, b) => lumOf(a) - lumOf(b));
    }
    for (const c of band) out.push(c);
    i = j;
  }
  return out;
}

/* ---------------- 材质定义（顺序即 LUT 槽序，不可随意调换） ----------------
 * k        提取几个特征色（5 或 9）
 * blendMode 'luma' = 纯亮度插值；'hue' = 排序后按色相重排内部色阶（不碰两端） */
const DEFS = [
  { id: 'brushed-copper', name: '拉丝铜', file: '铜.png', k: 5, gradStrength: 1.0, gradContrast: 1.00, desc: '暖铜 · 拉丝金属' },
  { id: 'brushed-silver', name: '拉丝银', file: '银.png', k: 5, gradStrength: 1.0, gradContrast: 1.00, desc: '冷银 · 高频拉丝' },
  { id: 'gold-foil', name: '金箔', file: '金.png', k: 5, gradStrength: 1.0, gradContrast: 1.05, desc: '金箔 · 褶皱高光' },
  { id: 'wood-grain', name: '木纹', file: '木制.png', k: 5, gradStrength: 1.1, gradContrast: 1.10, desc: '暖棕木纹 · 哑光' },
  /* 钻石/幻彩色相复杂：k=9 才有足够层次（实测钻石跨度 122→150，幻彩 92→119） */
  { id: 'diamond-facet', name: '钻石切面', file: '钻石材质.png', k: 9, blendMode: 'luma', gradStrength: 0.9, gradContrast: 1.15, desc: '钻石碎面 · 高亮' },
  { id: 'lazer-holo', name: '镭射幻彩', file: '全息幻彩.png', k: 9, blendMode: 'hue', gradStrength: 0.8, gradContrast: 0.95, desc: '镭射 · 跨色相渐变' },
  { id: 'platinum', name: '铂金', file: '铂金.png', k: 5, gradStrength: 1.2, gradContrast: 1.10, desc: '镜面铂金 · 强对比' },
];

const results = [];
for (const d of DEFS) {
  const f = path.join(SRC_DIR, d.file);
  if (!fs.existsSync(f)) { console.error('缺少源图：' + d.file); continue; }
  const k = d.k || 5;
  const blendMode = d.blendMode || 'luma';
  let stops = extract(d.file, k).map(c => c.map(v => +(v / 255).toFixed(6)));
  if (blendMode === 'hue') stops = hueOrder(stops);
  const lumArr = stops.map(c => Math.round(0.2126 * c[0] * 255 + 0.7152 * c[1] * 255 + 0.0722 * c[2] * 255));
  results.push({ ...d, blendMode, stops });
  console.log(`${d.name.padEnd(6)} k=${k} ${blendMode.padEnd(4)} L=[${lumArr.join(',')}]  ` +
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
      // ${r.stops.length} 个特征色（k-means，k=${r.k || 5}），按亮度升序：stops[0] 最暗 → stops[${r.stops.length - 1}] 最亮
      stops: [
        ${r.stops.map(fmtStop).join(',\n        ')},
      ],
      blendMode: ${JSON.stringify(r.blendMode || 'luma')},
      gradStrength: ${r.gradStrength},
      gradContrast: ${r.gradContrast},
      src: ${JSON.stringify('图片/材质/' + r.file)},
      desc: ${JSON.stringify(r.desc)},
    },`).join('\n');

const src = `/*!
 * text-materials.js — 文本材质特征色表（v2 二期：多色径向渐变）
 *
 * ⚠ 本文件由 scripts/build-feature-colors.cjs 生成，请勿手改。
 *    重新生成：node scripts/build-feature-colors.cjs
 *
 * 每个材质 5 或 9 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[n-1] 最亮。
 * 文本片元不采样贴图，而是按「到笔画中线的距离」在特征色之间插值：
 *   越靠笔画中心 → 越亮（末色），越贴边 → 越暗（首色）。
 *
 * 色表（LUT）统一按 STRIDE = 9 打包：5 色材质用 ramp9Js 重采样到 9 个等距点，
 * 片元因此只需要一条 ramp9 分支。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /** 材质表。顺序即色表槽序（index），追加只能放末尾。 */
  const TEXT_MATERIALS = [
${body}
  ];

  /** 每材质占用色表的 texel 数（固定 9：5 色材质重采样补齐） */
  const STRIDE = 9;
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
   * N 点平滑插值（N = stops.length）。用 smoothstep 过渡：
   * 线性插值会在色点处出现可见折线，金属高光本应平滑衰减。
   * @param {number} t 0..1（越界 clamp）
   * @param {number[][]} stops N 个 [r,g,b]（0..1）
   * @returns {number[]} [r,g,b]
   */
  function ramp9Js(t, stops) {
    const n = stops.length;
    if (n < 2) return (stops[0] || [0.5, 0.5, 0.5]).slice();
    const x = Math.min(1, Math.max(0, +t || 0));
    const k = Math.min(n - 2, Math.floor(x * (n - 1)));
    const local = x * (n - 1) - k;
    const u = local * local * (3 - 2 * local);
    const p = stops[k], q = stops[k + 1];
    return [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
  }

  /** 兼容别名：旧代码/测试仍可能调用 ramp5Js（语义已变为「N 点插值」） */
  const ramp5Js = ramp9Js;

  /**
   * 把 N 个特征色重采样成 9 个等距点。
   * ⚠ 不能用「复制末色」补齐：实测 41 个采样点里会有 20 个步长为零，后半个渐变平掉。
   * @returns {number[][]} 9 个 [r,g,b]
   */
  function toNine(stops) {
    if (!stops || !stops.length) return [[0.5, 0.5, 0.5]];
    if (stops.length === 9) return stops;
    const out = [];
    for (let i = 0; i < 9; i++) out.push(ramp9Js(i / 8, stops));
    return out;
  }

  /**
   * 打包色表纹理：256×1 RGBA8，每材质 STRIDE(=9) 个 texel（RGB = 色值，A = 255）。
   * 片元用 texture2D(uColorLut, vec2((matIdx*9 + i + 0.5)/256, 0.5)) 采样。
   * @returns {{pixels: Uint8Array, res: number, stride: number}}
   */
  function colorLutPixels() {
    const px = new Uint8Array(LUT_W * 4);
    const n = Math.min(TEXT_MATERIALS.length, Math.floor(LUT_W / STRIDE));
    for (let m = 0; m < n; m++) {
      const nine = toNine(TEXT_MATERIALS[m].stops || []);
      for (let i = 0; i < STRIDE; i++) {
        const c = nine[Math.min(i, nine.length - 1)] || [0.5, 0.5, 0.5];
        const o = (m * STRIDE + i) * 4;
        px[o] = Math.round(Math.min(1, Math.max(0, c[0])) * 255);
        px[o + 1] = Math.round(Math.min(1, Math.max(0, c[1])) * 255);
        px[o + 2] = Math.round(Math.min(1, Math.max(0, c[2])) * 255);
        px[o + 3] = 255;
      }
    }
    return { pixels: px, res: LUT_W, stride: STRIDE };
  }

  NS.textMaterials = { TEXT_MATERIALS, STRIDE, LUT_W, indexOf, ramp9Js, ramp5Js, toNine, colorLutPixels };
})();
`;

fs.writeFileSync(OUT, src, 'utf8');
console.log('\n已写入 ' + path.relative(ROOT, OUT) + '（' + results.length + ' 种材质，' +
  Buffer.byteLength(src, 'utf8') + ' 字节）');
