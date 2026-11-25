/*!
 * material-math.cjs — 材质标定的纯数学镜像（不参与运行时）
 *
 * 把 index.html 片元的 `shade()` + `envLobe()` 逐行转写成 JS，供：
 *   1) `material-calib.cjs`（人看的报告）
 *   2) `test-material-calib.cjs`（CI 门禁：A1~A6 阈值）
 * 共用同一份实现，避免"文档一套数、测试一套数"。
 *
 * 漂移声明：本模块是片元的**镜像**，不是真源。片元改动后若结果不一致，以片元为准，
 *           并同步更新本模块；`test-shader-syntax.cjs` 负责片元自身的结构正确性。
 */
'use strict';

/* 固定环境：与 main.js:20 的默认光源一致 */
const U = {
  ambientLight: 0.4, lightIntensity: 1.4, fillIntensity: 0.5,
  L: [-0.496, -0.496, 0.712], F: [0.6407, 0.6407, 0.4226],
};

/* 环境反射常量：与 index.html 片元的 ENV_* 逐值一致 */
const ENV = { BASE: 0.03, SKY: 0.16, BOX: 0.55, BACK: 0.10, EDGE: 0.55 };

/* 角色散（碎面/火彩）不参与本模块：它们不改变平坦区统计量的口径 */

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/* 原 shade() 的逐行转写（含线稿模式的两处形变：高光指数 ×0.22、斜面金属补光 0.28） */
function shade(N, m, lineMode) {
  const base = m.baseColor.map(v => v / 255);
  const shin = mix(m.shininess, Math.max(5, m.shininess * 0.22), lineMode);
  const metalFill = 0.28 * lineMode;
  const NdotV = Math.max(N[2], 0);

  let col = base.map(v => v * m.ambient * U.ambientLight);
  const kd = m.diffuse * (1 - m.metallic);
  const ndl = Math.max(dot(N, U.L), 0);
  const ndf = Math.max(dot(N, U.F), 0);
  const diff = kd * (ndl * U.lightIntensity + ndf * U.fillIntensity * 0.75);
  col = col.map((v, i) => v + base[i] * diff);

  const H = norm([U.L[0], U.L[1], U.L[2] + 1]);
  const ndh = Math.max(dot(N, H), 0);
  const ks = m.specular * (1 - m.roughness * 0.65);
  const lum = dot(base, [0.2126, 0.7152, 0.0722]);
  let F0 = mix(0.04, lum, m.metallic);
  if (m.ior > 1.0) { const t = (m.ior - 1) / (m.ior + 1); F0 = t * t; }
  const fres = F0 + (1 - F0) * Math.pow(1 - NdotV, 5);
  const specCol = mix3([1, 1, 1], base.map(v => Math.min(1, v * 1.6)), m.metallic);
  const spec = ks * fres * Math.pow(ndh, shin) * U.lightIntensity;
  col = col.map((v, i) => v + specCol[i] * spec);

  const mf = 1 - Math.max(N[2], 0);
  col = col.map((v, i) => v + base[i] * mf * metalFill);
  return col;
}

/* 环境反射追加项（与 01 分册 3.1 一致） */
function envLobe(R, rough) {
  const r = Math.min(1, Math.max(0.02, rough));
  const sky = smooth(ENV.EDGE, -ENV.EDGE, R[1]);
  const shin = mix(60.0, 1.0, r);
  const box = Math.pow(Math.max(dot(R, norm(U.L)), 0), shin) * mix(1.0, 0.25, r);
  const back = Math.pow(Math.max(dot(R, norm([-U.L[0], -U.L[1], -0.5])), 0), mix(3.0, 1.0, r));
  return ENV.BASE + ENV.SKY * sky + ENV.BOX * box + ENV.BACK * back;
}

function addEnv(col, N, m) {
  const s = m.envStrength || 0;
  if (s < 0.001) return col;
  const base = m.baseColor.map(v => v / 255);
  let F0 = mix3([0.04, 0.04, 0.04], base, m.metallic);
  if (m.ior > 1) { const t = (m.ior - 1) / (m.ior + 1); F0 = [t * t, t * t, t * t]; }
  const NdV = Math.max(N[2], 0);
  const fr = Math.pow(1 - NdV, 5);
  const R = [-2 * N[2] * N[0], -2 * N[2] * N[1], -(1 - 2 * N[2] * N[2])];
  const e = envLobe(R, m.roughness);
  return col.map((v, i) => v + (F0[i] * e + e * 0.18 * fr) * s);
}

/* sRGB → CIELAB（D65） */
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

/* CIEDE2000 */
function ciede2000(lab1, lab2) {
  const [L1, a1, b1] = lab1, [L2, a2, b2] = lab2;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cb = (C1 + C2) / 2;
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
  const l = dLp / Sl, c = dCp / Sc, h = dHp / Sh;
  return Math.sqrt(l * l + c * c + h * h + Rt * c * h);
}

/* 四个代表法线：平坦 / 迎光斜面 / 背光斜面 / 外缘倒角 */
const N = {
  flat: [0, 0, 1],
  lit: norm([-0.42, -0.30, 0.86]),
  dark: norm([0.42, 0.28, 0.86]),
  bevel: norm([0.78, 0.52, 0.35]),
};
const NORMS = Object.keys(N);

/** 对四个代表法线取样，返回 { flat:{rgb,lab,l}, lit, dark, bevel } */
function sample(m, lineMode) {
  const rows = {};
  for (const k of NORMS) {
    const c = addEnv(shade(N[k], m, lineMode), N[k], m).map(v => Math.min(1, Math.max(0, v)));
    const rgb = c.map(v => Math.round(v * 255));
    const lab = srgbToLab(rgb);
    rows[k] = { rgb, lab, l: lab[0] };
  }
  return rows;
}

/** 汇总：flat/lit 明度、跨度、四法线平均色 */
function stats(rows) {
  const Ls = NORMS.map(k => rows[k].l);
  const meanRGB = [0, 1, 2].map(i => NORMS.reduce((s, k) => s + rows[k].rgb[i], 0) / NORMS.length);
  return {
    flat: rows.flat.l, lit: rows.lit.l, dark: rows.dark.l, bevel: rows.bevel.l,
    span: Math.max(...Ls) - Math.min(...Ls),
    meanLab: srgbToLab(meanRGB),
  };
}

module.exports = {
  U, ENV, N, NORMS,
  dot, norm, mix, mix3, smooth,
  shade, envLobe, addEnv,
  srgbToLab, ciede2000, sample, stats,
};
