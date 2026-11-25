/*!
 * material-calib.cjs — 材质参数标定报告（人看；门禁版见根目录 test-material-calib.cjs）
 *
 * 数学实现全部来自 `material-math.cjs`（片元 shade() 的 JS 镜像），本文件只做取样与打印，
 * 避免"文档一套数、测试又一套数"。参数改动后重跑本脚本即可看到 A1~A6 是否仍达标。
 *
 * 用法：node plan/2026-11-25_图案层材质预设优化方案/tools/material-calib.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const math = require('./material-math.cjs');
const { sample, ciede2000, NORMS } = math;

/* 直接读真源 js/materials.js（Node 下用 window.Badge shim） */
const ROOT = path.resolve(__dirname, '..', '..', '..');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'materials.js'), 'utf8'));
const PRESETS = global.window.Badge.materials.PRESETS;

/* v1.0 基线参数（仅用于展示"改动前后"对比，不参与判定） */
const V1 = {
  gold: { baseColor: [255, 215, 0], ambient: .22, diffuse: .5, specular: .65, shininess: 42, metallic: .92, roughness: .18, ior: 1 },
  silver: { baseColor: [225, 228, 232], ambient: .2, diffuse: .45, specular: .75, shininess: 60, metallic: .95, roughness: .14, ior: 1 },
  copper: { baseColor: [184, 115, 51], ambient: .25, diffuse: .6, specular: .35, shininess: 24, metallic: .82, roughness: .32, ior: 1 },
  platinum: { baseColor: [212, 218, 222], ambient: .2, diffuse: .42, specular: .82, shininess: 90, metallic: .97, roughness: .08, ior: 1 },
  diamond: { baseColor: [245, 250, 255], ambient: .1, diffuse: .15, specular: .95, shininess: 180, metallic: 0, roughness: .01, ior: 2.42 },
  hologram: { baseColor: [255, 255, 255], ambient: .15, diffuse: .2, specular: .85, shininess: 120, metallic: .3, roughness: .05, ior: 1 },
};

const pad = (s, n) => String(s).padEnd(n);
const report = (label, rows) =>
  console.log(pad(label, 12) + '| ' + NORMS.map(k => `${k} ${rows[k].rgb.join(',')} L*${rows[k].l.toFixed(0)}`).join(' | '));

console.log('===== v1.0 基线（lineMode=1，线稿自动触发） =====');
for (const k of Object.keys(V1)) report(k, sample(V1[k], 1));

console.log('\n===== v1.1 当前 js/materials.js（lineMode=1） =====');
const now = {};
for (const k of Object.keys(PRESETS)) { now[k] = sample(PRESETS[k], 1); report(k, now[k]); }

const gold = sample(PRESETS.gold, 1);
const silver = sample(PRESETS.silver, 1);
const checks = [
  ['A1 铜平坦 L*', '≥ 34', now.copper.flat.l],
  ['A2 铜 vs 金 ΔE00', '≥ 10', ciede2000(now.copper.flat.lab, gold.flat.lab)],
  ['A3 铂 vs 银 ΔE00(flat)', '≥ 6', ciede2000(now.platinum.flat.lab, silver.flat.lab)],
  ['A4 铂 vs 银 ΔE00(lit)', '≥ 8', ciede2000(now.platinum.lit.lab, silver.lit.lab)],
  ['A5 铂金 lit L*', '≤ 72', now.platinum.lit.l],
];
console.log('\n===== 验收对照（严格判定见根目录 test-material-calib.cjs） =====');
for (const [name, target, v] of checks) {
  console.log(`  ${pad(name, 26)} 目标 ${pad(target, 6)} 实测 ${v.toFixed(1)}`);
}

console.log('\n===== envStrength 对铂金的影响（暗部被抬、跨度变小） =====');
for (const s of [0, 0.3, 0.6, 0.9]) {
  const r = sample({ ...PRESETS.platinum, envStrength: s }, 1);
  const span = Math.max(...NORMS.map(k => r[k].l)) - Math.min(...NORMS.map(k => r[k].l));
  console.log(`  env=${s.toFixed(1)}: flat ${r.flat.l.toFixed(0)} lit ${r.lit.l.toFixed(0)} dark ${r.dark.l.toFixed(0)} 跨度 ${span.toFixed(0)}`);
}
