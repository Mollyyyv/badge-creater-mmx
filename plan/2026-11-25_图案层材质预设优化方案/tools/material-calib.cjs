/*!
 * material-calib.cjs — 设计期标定工具（不参与运行时，不被页面加载）
 *
 * 作用：把 index.html 片元的 shade() + envLobe() 逐行转写成 JS，对「平坦 / 迎光斜面 /
 * 背光斜面 / 外缘倒角」四个代表法线求颜色，再算 CIELAB 与 CIEDE2000。
 * `01-material-model.md` 第 1 / 4 / 5 章的全部数字由本脚本产出，参数改了可直接重算，不必开浏览器。
 *
 * 漂移声明：本脚本是片元的**镜像**，不是真源。若片元改动后结果不一致，以片元为准，
 *           并同步更新本脚本或直接弃用。
 * 用法：node plan/2026-11-25_图案层材质预设优化方案/tools/material-calib.cjs
 */
'use strict';

/* ---------- 固定环境：与 main.js:20 的默认光源一致 ---------- */
const U = {
  ambientLight: 0.4, lightIntensity: 1.4, fillIntensity: 0.5,
  L: [-0.496, -0.496, 0.712], F: [0.6407, 0.6407, 0.4226],
};

/* ---------- v1.0 六材质（现状基线） ---------- */
const V1 = {
  gold: { baseColor: [255, 215, 0], ambient: .22, diffuse: .5, specular: .65, shininess: 42, metallic: .92, roughness: .18, ior: 1.0 },
  silver: { baseColor: [225, 228, 232], ambient: .2, diffuse: .45, specular: .75, shininess: 60, metallic: .95, roughness: .14, ior: 1.0 },
  copper: { baseColor: [184, 115, 51], ambient: .25, diffuse: .6, specular: .35, shininess: 24, metallic: .82, roughness: .32, ior: 1.0 },
  platinum: { baseColor: [212, 218, 222], ambient: .2, diffuse: .42, specular: .82, shininess: 90, metallic: .97, roughness: .08, ior: 1.0 },
  diamond: { baseColor: [245, 250, 255], ambient: .1, diffuse: .15, specular: .95, shininess: 180, metallic: 0, roughness: .01, ior: 2.42 },
  hologram: { baseColor: [255, 255, 255], ambient: .15, diffuse: .2, specular: .85, shininess: 120, metallic: .3, roughness: .05, ior: 1.0 },
};

/* ---------- v1.1 变更后的三材质（另三个保持 V1 原值） ---------- */
const V11 = {
  copper: { baseColor: [226, 146, 76], ambient: .30, diffuse: .45, specular: .65, shininess: 36, metallic: .95, roughness: .26, ior: 1.0, envStrength: 0.45 },
  platinum: { baseColor: [190, 193, 199], ambient: .16, diffuse: .30, specular: .88, shininess: 150, metallic: 1.0, roughness: .05, ior: 1.0, envStrength: 0.60 },
  diamond: { baseColor: [246, 250, 255], ambient: .10, diffuse: .10, specular: .95, shininess: 200, metallic: 0, roughness: .02, ior: 2.42, envStrength: 0.55 },
};

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/* ---------- 原 shade() 的逐行转写（含线稿模式的两处形变） ---------- */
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

/* ---------- 追加项：环境反射（与 01 分册 3.1 完全一致） ---------- */
const ENV = { BASE: 0.03, SKY: 0.16, BOX: 0.55, BACK: 0.10, EDGE: 0.55 };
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

/* ---------- sRGB → CIELAB（D65）与 CIEDE2000 ---------- */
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

/* ---------- 四个代表法线 ---------- */
const N = {
  flat: [0, 0, 1],
  lit: norm([-0.42, -0.30, 0.86]),
  dark: norm([0.42, 0.28, 0.86]),
  bevel: norm([0.78, 0.52, 0.35]),
};
const NORMS = Object.keys(N);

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
function report(label, rows) {
  console.log(label.padEnd(20) + ' | ' + NORMS.map(k => `${k} ${rows[k].rgb.join(',')} L*${rows[k].l.toFixed(0)}`).join(' | '));
}

/* ---------- 输出 ---------- */
for (const lm of [0, 1]) {
  console.log(`\n===== 现状 v1.0（lineMode=${lm}${lm ? ' = 线稿自动触发' : ' = 实心图案'}） =====`);
  const cur = {};
  for (const key of Object.keys(V1)) { cur[key] = sample(V1[key], lm); report(key, cur[key]); }
  if (lm === 0) {
    console.log('  -- 两两 ΔE00（平坦区） --');
    const ks = Object.keys(V1);
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
      const d = ciede2000(cur[ks[i]].flat.lab, cur[ks[j]].flat.lab);
      if (d < 12) console.log(`     ${ks[i]} vs ${ks[j]}: ${d.toFixed(2)}`);
    }
  }
}

console.log('\n===== 变更后 v1.1（lineMode=1） =====');
const now = {};
for (const key of Object.keys(V1)) now[key] = sample(V11[key] || V1[key], 1);
for (const key of Object.keys(now)) report(key, now[key]);

console.log('\n===== 验收对照（lineMode=1） =====');
const silver = sample(V1.silver, 1);
const gold = sample(V1.gold, 1);
const rows = [
  ['A1 铜平坦区 L*', '≥ 34', now.copper.flat.l.toFixed(1)],
  ['A2 铜 vs 金 ΔE00(flat)', '≥ 10', ciede2000(now.copper.flat.lab, gold.flat.lab).toFixed(1)],
  ['A3 铂 vs 银 ΔE00(flat)', '≥ 6', ciede2000(now.platinum.flat.lab, silver.flat.lab).toFixed(1)],
  ['A4 铂 vs 银 ΔE00(lit)', '≥ 8', ciede2000(now.platinum.lit.lab, silver.lit.lab).toFixed(1)],
  ['A5 铂 lit L*', '≤ 72', now.platinum.lit.l.toFixed(1)],
  ['-- 现状 银 vs 铂 ΔE00(flat)', '—', ciede2000(sample(V1.platinum, 1).flat.lab, silver.flat.lab).toFixed(2)],
  ['-- 现状 银 vs 铂 ΔE00(lit)', '—', ciede2000(sample(V1.platinum, 1).lit.lab, silver.lit.lab).toFixed(2)],
];
for (const [name, target, val] of rows) console.log(`  ${name.padEnd(30)} 目标 ${String(target).padEnd(6)} 实测 ${val}`);

console.log('\n===== envStrength 对铂金的影响（暗部被抬、跨度变小） =====');
for (const s of [0, 0.3, 0.6, 0.9]) {
  const m = Object.assign({}, V11.platinum, { envStrength: s });
  const r = sample(m, 1);
  const span = Math.max(...NORMS.map(k => r[k].l)) - Math.min(...NORMS.map(k => r[k].l));
  console.log(`  env=${s.toFixed(1)}: flat ${r.flat.l.toFixed(0)} lit ${r.lit.l.toFixed(0)} dark ${r.dark.l.toFixed(0)} 跨度 ${span.toFixed(0)}`);
}
